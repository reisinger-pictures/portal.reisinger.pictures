<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Models\McpAccessToken;
use App\Models\User;
use App\Services\AuthorizationService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Str;

/**
 * Short-lived, one-time file links for binary MCP results (wave 5).
 *
 * A result up to `mcp.file_base64_max_bytes` is embedded as a resource blob by
 * the dispatcher. A larger result is not buffered: the tool call returns a
 * signed URL that re-runs the same portal route for the same token owner when
 * the client fetches it. The signature protects the payload (token, tool,
 * arguments, host); the cache entry makes the link single-use. The raw MCP
 * secret is never part of the link.
 */
final class McpFileTransferService
{
    private const CACHE_PREFIX = 'mcp:file-transfer:';

    public function __construct(
        private readonly McpAccessTokenService $tokens,
        private readonly McpToolRegistry $registry,
        private readonly AuthorizationService $authorization,
    ) {}

    /**
     * @param  array<string, mixed>  $arguments
     */
    public function downloadUrl(McpAccessToken $token, string $tool, array $arguments): string
    {
        return $this->signedUrl('api.mcp.files.download', $token, $tool, $arguments, []);
    }

    /**
     * @param  array<string, mixed>  $arguments
     */
    public function uploadUrl(
        McpAccessToken $token,
        string $tool,
        array $arguments,
        string $filename,
        string $mimeType,
        string $field,
    ): string {
        return $this->signedUrl('api.mcp.files.upload', $token, $tool, $arguments, [
            'filename' => $filename,
            'mime_type' => $mimeType,
            'field' => $field,
        ]);
    }

    /**
     * @param  array<string, mixed>  $arguments
     * @param  array<string, string>  $meta
     */
    private function signedUrl(
        string $route,
        McpAccessToken $token,
        string $tool,
        array $arguments,
        array $meta,
    ): string {
        $ttl = $this->ttlSeconds();
        $expiresAt = now()->addSeconds($ttl);

        $payload = [
            'j' => Str::random(40),
            't' => (string) $token->getKey(),
            'n' => $tool,
            'a' => base64_encode(json_encode($arguments, JSON_THROW_ON_ERROR)),
            'h' => request()->getHost(),
            'f' => (string) request()->header('referer', ''),
            'x' => $expiresAt->getTimestamp(),
        ] + $meta;

        return URL::temporarySignedRoute($route, $expiresAt, $payload);
    }

    /**
     * Resolve and consume one signed transfer. The signature has already been
     * validated by the `signed` middleware; this method makes it single-use and
     * re-checks the token, the live role and the brand context.
     *
     * @return array{
     *     token: McpAccessToken,
     *     user: User,
     *     tool: string,
     *     arguments: array<string, mixed>,
     *     field: string,
     *     filename: string,
     *     mime_type: string
     * }
     */
    public function consume(Request $request, bool $upload): array
    {
        $jti = (string) $request->query('j', '');
        if ($jti === '' || strlen($jti) > 128) {
            throw new McpTokenException('Der Dateilink ist ungültig.');
        }

        $key = self::CACHE_PREFIX.$jti;
        if (! Cache::add($key, 1, now()->addSeconds($this->ttlSeconds()))) {
            throw new McpTokenException('Der Dateilink wurde bereits verwendet.');
        }

        $token = McpAccessToken::query()->find((string) $request->query('t', ''));
        if (! $token instanceof McpAccessToken) {
            throw new McpTokenException('Der Dateilink ist nicht mehr gültig.');
        }

        $user = User::query()->find($token->user_id);
        if (! $user instanceof User) {
            throw new McpTokenException('Der Dateilink ist nicht mehr gültig.');
        }

        $this->tokens->assertUsable($token, $user);

        $tool = (string) $request->query('n', '');
        $definition = $this->registry->resolve($tool);
        if ($definition === null) {
            throw new McpTokenException('Der Dateilink ist nicht mehr gültig.');
        }

        $this->registry->assertAllowed((string) $definition['permission'], $user, $token);
        if (! $this->authorization->isPersistedRegisteredUser($user)
            || $this->authorization->isReservedNullBrandActor($user)
            || ! $this->registry->capabilityAllows((string) $definition['capability'], $user)) {
            throw new McpToolNotAllowedException('Tool ist für diesen Zugang nicht freigegeben.');
        }

        $encoded = (string) $request->query('a', '');
        $decoded = base64_decode($encoded, true);
        $arguments = is_string($decoded) ? json_decode($decoded, true) : null;
        if (! is_array($arguments)) {
            throw new McpTokenException('Der Dateilink ist ungültig.');
        }

        $mode = (string) ($definition['handler']['transport'] ?? '');
        if ($mode !== 'file' && ! ($upload && $mode === 'upload')) {
            throw new McpTokenException('Der Dateilink ist nicht mehr gültig.');
        }

        return [
            'token' => $token,
            'user' => $user,
            'tool' => $tool,
            'arguments' => $arguments,
            'field' => (string) $request->query('field', 'file'),
            'filename' => (string) $request->query('filename', 'datei'),
            'mime_type' => (string) $request->query('mime_type', 'application/octet-stream'),
        ];
    }

    public function ttlSeconds(): int
    {
        return max(30, (int) config('mcp.file_url_ttl_seconds', 600));
    }

    public function maxBase64Bytes(): int
    {
        return max(1, (int) config('mcp.file_base64_max_bytes', 10 * 1024 * 1024));
    }

    public function maxUploadBytes(): int
    {
        return max(1, (int) config('mcp.file_upload_max_bytes', 50 * 1024 * 1024));
    }

    /**
     * Central per-tool endpoint ceiling (#399/R12, fail-fast option), or null
     * when the tool has no mirrored portal-endpoint limit in
     * `mcp.endpoint_upload_max_bytes` and stays transport-only.
     */
    public function endpointMaxBytes(string $tool): ?int
    {
        $limits = config('mcp.endpoint_upload_max_bytes', []);
        if (! is_array($limits) || ! array_key_exists($tool, $limits)) {
            return null;
        }

        $limit = (int) $limits[$tool];

        return $limit > 0 ? $limit : null;
    }

    /**
     * German rejection naming the actual size and the effective limit
     * (#399/R12) instead of a bare "too large".
     */
    public function tooLargeMessage(int $actualBytes, int $limitBytes): string
    {
        return 'Die Datei ist mit '.self::formatBytes($actualBytes)
            .' größer als das Limit von '.self::formatBytes($limitBytes).' pro Upload.';
    }

    /**
     * German rejection for a file above the MCP transport limit (#399/R12).
     * The advertised 50 MiB transport contract is unchanged — a portal
     * endpoint below it still validates on its own afterwards.
     */
    public function uploadTooLargeMessage(int $actualBytes): string
    {
        return $this->tooLargeMessage($actualBytes, $this->maxUploadBytes());
    }

    /** German byte formatting, mirroring `FtpInboxImporter::formatBytes()`. */
    public static function formatBytes(int $bytes): string
    {
        if ($bytes >= 1024 * 1024) {
            return number_format($bytes / (1024 * 1024), 2, ',', '.').' MiB';
        }

        if ($bytes >= 1024) {
            return number_format($bytes / 1024, 1, ',', '.').' KiB';
        }

        return $bytes.' Byte';
    }
}
