<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Models\McpAccessToken;
use App\Models\McpToolCall;
use App\Models\User;
use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Arr;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Route;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

/**
 * Central enforcement point for every `tools/call` (D-139, contract §4.5).
 *
 * The token row is re-read from the database (no cache). Existence, token
 * opt-in, live role, brand binding and argument shape are checked before any
 * handler runs. Handlers are dispatched to the portal's *existing* routes
 * with the token owner pinned on `auth:api`: the same FormRequests, role gates
 * and brand-scoped queries as a portal request decide the outcome. Nothing is
 * re-implemented here, and no token secret is ever forwarded to a handler.
 */
final class McpToolDispatcher
{
    /** Keys that may appear in an audit entry. Values are never logged. */
    private const AUDIT_ARGUMENT_KEYS = [
        'id', 'slug', 'photoId', 'version_id', 'year', 'month', 'limit', 'rating',
    ];

    public function __construct(
        private readonly McpAccessTokenService $tokens,
        private readonly McpToolRegistry $registry,
        private readonly AuthorizationService $authorization,
        private readonly McpDocumentRenderService $documents,
        private readonly McpExecutionContext $execution,
        private readonly McpFileTransferService $files,
    ) {}

    /**
     * @param  array<string, mixed>  $arguments
     * @return array<string, mixed>
     */
    public function call(McpAccessToken $token, string $tool, array $arguments): array
    {
        $fresh = McpAccessToken::query()->findOrFail($token->getKey());
        $user = User::query()->findOrFail($fresh->user_id);

        try {
            $this->tokens->assertUsable($fresh, $user);
        } catch (McpTokenException) {
            $this->audit($fresh, $tool, null, 'denied', $arguments);
            throw new McpToolNotAllowedException('Zugang nicht mehr gültig.');
        }

        $definition = $this->registry->resolve($tool);
        if ($definition === null) {
            $this->audit($fresh, $tool, null, 'denied', $arguments);
            throw new McpToolNotAllowedException('Unbekanntes Tool.');
        }

        $permission = (string) $definition['permission'];
        try {
            // `assertAllowed` recomputes the role ceiling through
            // AuthorizationService; it is deliberately not read from the request.
            $this->registry->assertAllowed($permission, $user, $fresh);
            if (! $this->authorization->isPersistedRegisteredUser($user)
                || $this->authorization->isReservedNullBrandActor($user)
                || ! $this->registry->capabilityAllows((string) $definition['capability'], $user)) {
                throw new McpToolNotAllowedException('Tool ist für diesen Zugang nicht freigegeben.');
            }
        } catch (McpToolNotAllowedException $exception) {
            $this->audit($fresh, $tool, $permission, 'denied', $arguments);
            throw $exception;
        }

        try {
            $this->validateArguments($definition, $arguments);
            if ($this->isBinary($definition) && isset($definition['schema']['items'])) {
                $this->documents->validateItems($arguments['items']);
            }

            $files = [];
            $tempPath = null;
            if ($this->isUpload($definition)) {
                $prepared = $this->prepareUpload($fresh, $tool, $definition, $arguments);
                if (isset($prepared['deferred'])) {
                    $this->audit($fresh, $tool, $permission, 'ok', $arguments);

                    return $this->result($tool, $prepared['deferred']);
                }
                $files = $prepared['files'];
                $tempPath = $prepared['temp'] ?? null;
                $arguments = $prepared['arguments'];
            }

            try {
                $payload = $this->invokeHandler($fresh, $user, $definition, $arguments, $files);
            } finally {
                if (is_string($tempPath) && is_file($tempPath)) {
                    @unlink($tempPath);
                }
            }
        } catch (McpInvalidParamsException $exception) {
            $this->audit($fresh, $tool, $permission, 'invalid', $arguments);
            throw $exception;
        } catch (OutboundSendBlockedException $exception) {
            // D-140: the runtime gate refused a notification. Report the real
            // reason as a tool error; neither a success nor an HTTP 500.
            try {
                $this->audit($fresh, $tool, $permission, 'error', $arguments);
            } catch (Throwable) {
                // The structured tool error must survive a broken audit write.
            }

            return $this->result($tool, [
                'tool' => $tool,
                'status' => 'error',
                'error' => $exception->getMessage(),
            ], true);
        } catch (Throwable $exception) {
            // A tool failure is a structured result, not a 500. The audit write
            // is attempted after the failure and may itself be unavailable (for
            // example when a DB error already aborted an outer transaction), so
            // it must never escalate the failure into an internal error.
            Log::warning('mcp.tool_failed', [
                'tool' => $tool,
                'exception' => $exception::class,
            ]);
            try {
                $this->audit($fresh, $tool, $permission, 'error', $arguments);
            } catch (Throwable) {
                // Already reported above; the client still gets the tool error.
            }

            return $this->result($tool, [
                'tool' => $tool,
                'status' => 'error',
                'error' => 'Die Operation konnte nicht ausgeführt werden.',
            ], true);
        }

        // An oversized PDF is a tool error (not a JSON-RPC error): the call
        // itself was valid, only the produced document cannot be returned.
        if (isset($payload['tool_error']) && is_string($payload['tool_error'])) {
            $this->audit($fresh, $tool, $permission, 'error', $arguments);

            return $this->result($tool, [
                'tool' => $tool,
                'status' => 'error',
                'error' => $payload['tool_error'],
            ], true);
        }

        // A binary result above the inline limit is not buffered. The tool call
        // returns a short-lived, one-time signed URL that streams the same
        // route for the same token owner (wave 5).
        if (($payload['oversized'] ?? false) === true) {
            if ((string) ($definition['handler']['transport'] ?? '') !== 'file') {
                $this->audit($fresh, $tool, $permission, 'error', $arguments);

                return $this->result($tool, [
                    'tool' => $tool,
                    'status' => 'error',
                    'error' => 'Das Dokument überschreitet die maximale Größe von '.$this->files->maxBase64Bytes().' Bytes.',
                ], true);
            }

            $this->audit($fresh, $tool, $permission, 'ok', $arguments);

            return $this->result($tool, [
                'tool' => $tool,
                'status' => 'ok',
                'transport' => 'url',
                'file_url' => $this->files->downloadUrl($fresh, $tool, $arguments),
                'expires_at' => now()->addSeconds($this->files->ttlSeconds())->toIso8601String(),
            ]);
        }

        $this->audit($fresh, $tool, $permission, 'ok', $arguments);

        if ($this->isBinary($definition)) {
            return $this->binaryResult($tool, $payload);
        }

        return $this->result($tool, ['tool' => $tool, 'status' => 'ok', 'result' => $payload]);
    }

    /** @param  array<string, mixed>  $definition */
    private function isBinary(array $definition): bool
    {
        return ($definition['handler']['mode'] ?? '') === 'binary';
    }

    /** @param  array<string, mixed>  $definition */
    private function isUpload(array $definition): bool
    {
        return ($definition['handler']['transport'] ?? '') === 'upload';
    }

    /**
     * Turn a wave-5 upload tool call into either an inline file (base64) or a
     * deferred one-time upload URL for a large file. Transport arguments are
     * removed before the portal route sees them.
     *
     * @param  array<string, mixed>  $definition
     * @param  array<string, mixed>  $arguments
     * @return array{files?: array<string, UploadedFile>, arguments?: array<string, mixed>, temp?: string, deferred?: array<string, mixed>}
     */
    private function prepareUpload(McpAccessToken $token, string $tool, array $definition, array $arguments): array
    {
        $field = (string) ($definition['handler']['file_field'] ?? 'file');
        $filename = (string) (($arguments['filename'] ?? '') ?: 'datei');
        $declaredMime = (string) ($arguments['mime_type'] ?? '');
        $size = array_key_exists('size_bytes', $arguments) && is_int($arguments['size_bytes']) ? $arguments['size_bytes'] : null;
        $content = $arguments['content_base64'] ?? null;

        unset($arguments['content_base64'], $arguments['size_bytes'], $arguments['filename'], $arguments['mime_type']);

        if (is_string($content) && $content !== '') {
            $bytes = base64_decode($content, true);
            if (! is_string($bytes) || $bytes === '') {
                throw new McpInvalidParamsException('Ungültiger Inhalt: content_base64.');
            }
            // #399/R12: the mirrored endpoint ceiling is the effective limit
            // for this tool (e.g. CSV import 2 MiB below the 10 MiB inline
            // transport) — name it here instead of letting the portal 422
            // be swallowed into a generic tool error by the handler call.
            $length = strlen($bytes);
            $endpointMax = $this->files->endpointMaxBytes($tool);
            if ($endpointMax !== null && $length > $endpointMax) {
                throw new McpInvalidParamsException($this->files->tooLargeMessage($length, $endpointMax));
            }
            if ($length > $this->files->maxBase64Bytes()) {
                throw new McpInvalidParamsException(
                    'Der Inline-Inhalt überschreitet die maximale Größe von '
                    .McpFileTransferService::formatBytes($this->files->maxBase64Bytes())
                    .'; nutzen Sie stattdessen die Upload-URL.'
                );
            }

            $path = tempnam(sys_get_temp_dir(), 'mcp_upload_');
            if ($path === false || file_put_contents($path, $bytes) === false) {
                if (is_string($path) && is_file($path)) {
                    @unlink($path);
                }
                throw new McpInvalidParamsException('Der Inline-Inhalt konnte nicht bereitgestellt werden.');
            }

            $mime = $declaredMime !== '' ? $declaredMime : ((new \finfo(FILEINFO_MIME_TYPE))->file($path) ?: 'application/octet-stream');

            return [
                'files' => [$field => new UploadedFile($path, $filename, $mime, null, true)],
                'arguments' => $arguments,
                'temp' => $path,
            ];
        }

        if ($size === null || $size <= 0) {
            throw new McpInvalidParamsException('Fehlendes Argument: content_base64 oder size_bytes.');
        }
        // #399/R12 fail-fast: reject a declared size above the tool's central
        // endpoint ceiling before minting a URL the portal endpoint would
        // reject anyway. Checked before the inline-size rule so e.g. a 3 MiB
        // CSV names its 2 MiB endpoint limit. The transport limit below
        // stays the outer bound (and the only bound for unmapped tools).
        $endpointMax = $this->files->endpointMaxBytes($tool);
        if ($endpointMax !== null && $size > $endpointMax) {
            throw new McpInvalidParamsException($this->files->tooLargeMessage($size, $endpointMax));
        }
        if ($size <= $this->files->maxBase64Bytes()) {
            throw new McpInvalidParamsException('Für kleine Dateien ist content_base64 erforderlich; ab der Grenze liefert der Aufruf eine Upload-URL.');
        }
        // #399/R12: fail before minting a URL the transfer limit would reject
        // anyway — the message names the effective MCP transport limit.
        if ($size > $this->files->maxUploadBytes()) {
            throw new McpInvalidParamsException($this->files->uploadTooLargeMessage($size));
        }
        if ($declaredMime === '') {
            throw new McpInvalidParamsException('Fehlendes Argument: mime_type.');
        }

        // Fail before minting a URL whose route placeholder cannot be filled.
        $this->assertRouteArguments($definition['handler'], $arguments);

        return [
            'deferred' => [
                'tool' => $tool,
                'status' => 'ok',
                'transport' => 'upload_url',
                'upload_url' => $this->files->uploadUrl($token, $tool, $arguments, $filename, $declaredMime, $field),
                'expires_at' => now()->addSeconds($this->files->ttlSeconds())->toIso8601String(),
                'field' => $field,
            ],
        ];
    }

    /**
     * @param  array<string, mixed>  $definition
     * @param  array<string, mixed>  $arguments
     */
    private function validateArguments(array $definition, array &$arguments): void
    {
        $schema = $definition['schema'];
        foreach ($arguments as $key => $value) {
            if (! is_string($key) || ! array_key_exists($key, $schema)) {
                throw new McpInvalidParamsException('Unbekanntes Argument: '.(is_string($key) ? $key : (string) $key));
            }
            $type = $schema[$key];

            if ($type === 'json') {
                if (is_string($value)) {
                    try {
                        $decoded = json_decode($value, true, 512, JSON_THROW_ON_ERROR);
                    } catch (\JsonException) {
                        throw new McpInvalidParamsException('Ungültiges JSON-Argument: '.$key);
                    }
                    $value = $decoded;
                }
                if (! is_array($value)) {
                    throw new McpInvalidParamsException('Ungültiger Argumenttyp: '.$key);
                }
                $arguments[$key] = $value;

                continue;
            }

            $isInt = $type === 'int';
            $isBool = $type === 'bool';
            if ($isInt && ! is_int($value) && ! (is_string($value) && ctype_digit($value))) {
                throw new McpInvalidParamsException('Ungültiger Argumenttyp: '.$key);
            }
            if ($isBool && ! is_bool($value) && ! in_array($value, ['true', 'false', 0, 1, '0', '1'], true)) {
                throw new McpInvalidParamsException('Ungültiger Argumenttyp: '.$key);
            }
            if (! $isInt && ! $isBool && ! is_string($value)) {
                throw new McpInvalidParamsException('Ungültiger Argumenttyp: '.$key);
            }
            if ($isInt && is_string($value)) {
                $arguments[$key] = (int) $value;
            }
            if ($isBool && ! is_bool($value)) {
                $arguments[$key] = filter_var($value, FILTER_VALIDATE_BOOLEAN);
            }
        }

        foreach ($definition['required'] as $key) {
            if (! array_key_exists($key, $arguments)) {
                throw new McpInvalidParamsException('Fehlendes Argument: '.$key);
            }
        }

        // Alias groups let a renamed field stay callable by its old name
        // (e.g. `client_name` for `name`) without requiring both.
        foreach ($definition['required_any'] ?? [] as $group) {
            if (array_intersect_key($arguments, array_flip($group)) === []) {
                throw new McpInvalidParamsException('Fehlendes Argument: '.implode(' oder ', $group));
            }
        }
    }

    /**
     * @param  array<string, mixed>  $definition
     * @param  array<string, mixed>  $arguments
     * @param  array<string, UploadedFile>  $files
     * @return array<string, mixed>
     */
    private function invokeHandler(McpAccessToken $token, User $user, array $definition, array $arguments, array $files = []): array
    {
        $handler = $definition['handler'];
        $response = $this->dispatchRequest($user, $this->prepareRequest($handler, $arguments, $files));

        $status = $response->getStatusCode();
        if ($status >= 400) {
            throw new McpToolNotAllowedException('Die angeforderte Ressource ist nicht verfügbar.');
        }

        if ($this->isBinary($definition)) {
            // The controller returns a StreamedResponse: `getContent()` would
            // discard its body. Capture the bytes, then return them as an
            // embedded MCP resource from `binaryResult()`. Only wave-5 file
            // downloads may exceed the document cap and fall back to a URL;
            // manual PDF tools keep `mcp.document_max_bytes`.
            $fileTransport = (string) ($handler['transport'] ?? '') === 'file';

            return $this->documents->capture(
                $response,
                $fileTransport,
                $fileTransport ? $this->files->maxBase64Bytes() : null,
            ) + [
                'document_type' => (string) ($handler['document_type'] ?? 'invoice'),
                'invoice_number' => (string) ($arguments['invoice_number'] ?? ''),
            ];
        }

        // A StreamedResponse has no retrievable body (`getContent()` returns
        // false); decoding it would throw a TypeError that the broad catch
        // misreports as a generic tool error. Fall back to the status instead.
        $content = $response->getContent();
        $decoded = is_string($content) && $content !== ''
            ? json_decode($content, true)
            : null;

        return is_array($decoded) ? $decoded : ['status' => $status];
    }

    /**
     * Re-run a tool's portal route for the signed one-time file link (wave 5).
     * The caller has already re-checked signature, one-time use, token, brand
     * and live capability; this method only builds and dispatches the request.
     *
     * @param  array<string, mixed>  $arguments
     * @param  array<string, UploadedFile>  $files
     */
    public function dispatchTransfer(User $user, string $tool, array $arguments, array $files = []): Response
    {
        $definition = $this->registry->resolve($tool);
        if ($definition === null) {
            throw new McpToolNotAllowedException('Unbekanntes Tool.');
        }

        return $this->dispatchRequest($user, $this->prepareRequest($definition['handler'], $arguments, $files));
    }

    /**
     * @param  array<string, mixed>  $handler
     * @param  array<string, mixed>  $arguments
     */
    private function assertRouteArguments(array $handler, array $arguments): void
    {
        foreach ($handler['route'] as $key) {
            $value = $arguments[$key] ?? null;
            if (! is_string($value) && ! is_int($value)) {
                throw new McpInvalidParamsException('Ungültiger Bezeichner: '.$key);
            }
            $value = (string) $value;
            if ($value === '' || preg_match('/[.\/\\\\?&#]/', $value) === 1) {
                throw new McpInvalidParamsException('Ungültiger Bezeichner: '.$key);
            }
        }
    }

    /**
     * @param  array<string, mixed>  $handler
     * @param  array<string, mixed>  $arguments
     * @param  array<string, UploadedFile>  $files
     */
    private function prepareRequest(array $handler, array $arguments, array $files = []): Request
    {
        $uri = (string) $handler['uri'];
        $this->assertRouteArguments($handler, $arguments);
        foreach ($handler['route'] as $key) {
            $uri = str_replace('{'.$key.'}', rawurlencode((string) $arguments[$key]), $uri);
        }

        $query = [];
        foreach ($handler['query'] as $key) {
            if (array_key_exists($key, $arguments)) {
                $query[$key] = $arguments[$key];
            }
        }
        // Server-owned query values (e.g. `type=template`) always win.
        foreach ($handler['fixed_query'] ?? [] as $key => $value) {
            $query[$key] = $value;
        }
        $body = [];
        foreach ($handler['body'] as $key) {
            if (! array_key_exists($key, $arguments)) {
                continue;
            }
            // Laravel resolves dotted input names as nested paths. A wire key
            // such as StoreBrandSettingsRequest's `features.orgs` must arrive
            // nested in the JSON body for `$request->input()` to retrieve it.
            if (str_contains($key, '.')) {
                Arr::set($body, $key, $arguments[$key]);
            } else {
                $body[$key] = $arguments[$key];
            }
        }
        // Server-owned values (e.g. `type=invoice`) always win over arguments.
        foreach ($handler['fixed'] ?? [] as $key => $value) {
            $body[$key] = $value;
        }

        // BrandContextMiddleware resolves the brand from the request host (and
        // in local mode from the referer). Carrying both over keeps the inner
        // call in the exact same brand context as the authenticated MCP call;
        // a bare `Request::create()` would silently fall back to localhost.
        $inbound = request();
        $multipart = $files !== [];
        $server = [
            'CONTENT_TYPE' => $multipart ? 'multipart/form-data' : 'application/json',
            'HTTP_ACCEPT' => 'application/json',
            'HTTP_HOST' => $inbound->getHost(),
            // D-50: `ip()` is the trusted-proxy-resolved client address of the
            // outer call. This becomes the inner peer so controller-owned audit
            // rows do not name loopback. Carry the original header as context,
            // but never let its client-supplied entries become `REMOTE_ADDR`.
            'REMOTE_ADDR' => (string) $inbound->ip(),
        ];
        $forwardedFor = $inbound->header('X-Forwarded-For');
        if (is_string($forwardedFor) && $forwardedFor !== '') {
            $server['HTTP_X_FORWARDED_FOR'] = $forwardedFor;
        }
        $referer = $inbound->header('referer');
        if (is_string($referer) && $referer !== '') {
            $server['HTTP_REFERER'] = $referer;
        }

        return Request::create(
            $uri,
            (string) $handler['verb'],
            // Multipart requests carry their fields as request parameters
            // (there is no JSON body), so merge the body keys in. JSON
            // requests keep them in the content payload below.
            $multipart ? array_merge($query, $body) : $query,
            [],
            $files,
            $server,
            $multipart || $body === [] ? null : json_encode($body, JSON_THROW_ON_ERROR),
        );
    }

    private function dispatchRequest(User $user, Request $request): Response
    {
        // Existing portal code reads `auth('api')`. Pinning the token owner is
        // the only identity bridge; all validation and brand checks stay live.
        // Forget every guard afterwards so this identity cannot leak into the
        // next request in a long-lived worker or the reused test application.
        // `Router::dispatch()` does not rebind the container's `request`.
        // Without this, an injected FormRequest validates the OUTER JSON-RPC
        // envelope instead of the tool arguments and every write tool 422s.
        $boundRequest = app()->bound('request') ? app('request') : null;
        app()->instance('request', $request);

        Auth::guard('api')->setUser($user);
        try {
            // The marker spans the whole inner request, so any send path a
            // controller or a service reaches is covered by the central gate.
            return $this->execution->run(fn () => Route::dispatch($request));
        } finally {
            Auth::forgetGuards();
            if ($boundRequest !== null) {
                app()->instance('request', $boundRequest);
            }
        }
    }

    /**
     * Embed a binary result as a base64 resource block next to a short text
     * block. No file bytes or customer fields are logged by this path.
     *
     * @param  array<string, mixed>  $document
     * @return array<string, mixed>
     */
    private function binaryResult(string $tool, array $document): array
    {
        $filename = (string) $document['filename'];
        $size = (int) $document['size_bytes'];
        $mimeType = (string) ($document['mime_type'] ?? 'application/pdf');
        $documentType = (string) ($document['document_type'] ?? 'invoice');
        $isPdf = $documentType === 'invoice' || $documentType === 'offer';
        $index = 1;

        return [
            'content' => [
                [
                    'type' => 'text',
                    'text' => $isPdf
                        ? sprintf('PDF erstellt: %s (%d Bytes).', $filename, $size)
                        : sprintf('Datei geliefert: %s (%d Bytes).', $filename, $size),
                ],
                [
                    'type' => 'resource',
                    'resource' => [
                        'uri' => 'mcp:'.($isPdf ? 'document' : 'file').'/'.rawurlencode($filename),
                        'mimeType' => $mimeType,
                        'blob' => base64_encode((string) $document['bytes']),
                    ],
                ],
            ],
            'structuredContent' => $isPdf ? [
                'tool' => $tool,
                'status' => 'ok',
                'document_type' => $documentType,
                'invoice_number' => (string) ($document['invoice_number'] ?? ''),
                'filename' => $filename,
                'mimeType' => $mimeType,
                'size_bytes' => $size,
                'pdf_content_index' => $index,
            ] : [
                'tool' => $tool,
                'status' => 'ok',
                'filename' => $filename,
                'mimeType' => $mimeType,
                'size_bytes' => $size,
                'file_content_index' => $index,
            ],
        ];
    }

    /**
     * @param  array<string, mixed>  $structured
     * @return array<string, mixed>
     */
    private function result(string $tool, array $structured, bool $isError = false): array
    {
        return [
            'content' => [[
                'type' => 'text',
                'text' => json_encode($structured, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR),
            ]],
            'structuredContent' => $structured + ['tool' => $tool],
            ...($isError ? ['isError' => true] : []),
        ];
    }

    /** @param  array<string, mixed>  $arguments */
    private function audit(McpAccessToken $token, string $tool, ?string $permission, string $status, array $arguments): void
    {
        $storedStatus = $status === 'ok' ? McpToolCall::STATUS_OK
            : ($status === 'error' ? McpToolCall::STATUS_ERROR : McpToolCall::STATUS_DENIED);

        McpToolCall::query()->create([
            'token_id' => $token->id,
            'user_id' => $token->user_id,
            'brand' => BrandRegistry::normalizeId($token->brand),
            'tool' => substr($tool, 0, 255),
            'permission' => $permission ?? 'unknown',
            'status' => $storedStatus,
            'ip_address' => substr((string) request()->ip(), 0, 45),
            'user_agent' => substr((string) request()->userAgent(), 0, 2048),
            'created_at' => now(),
        ]);

        // The log holds only PII-free keys, never values, the secret or a file
        // body. The durable row above is the auditable record.
        Log::info('mcp.tool_call', [
            'token_id' => $token->id,
            'tool' => $tool,
            'permission' => $permission,
            'status' => $status,
            'brand' => BrandRegistry::normalizeId($token->brand),
            'user_id' => $token->user_id,
            'argument_keys' => array_values(array_intersect(
                array_filter(array_keys($arguments), 'is_string'),
                self::AUDIT_ARGUMENT_KEYS,
            )),
            'created_at' => now()->toIso8601String(),
        ]);
    }
}
