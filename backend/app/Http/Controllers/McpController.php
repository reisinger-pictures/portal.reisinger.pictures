<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Models\McpAccessToken;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpInvalidParamsException;
use App\Services\Mcp\McpTokenException;
use App\Services\Mcp\McpToolDispatcher;
use App\Services\Mcp\McpToolNotAllowedException;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * One POST-only JSON-RPC endpoint for both MCP protocol eras (D-139, §2).
 *
 * Authentication is `auth:mcp` only: the browser cookie chain is explicitly
 * excluded, so a cookie can never become an MCP credential.
 */
final class McpController extends Controller
{
    private const LEGACY_VERSION = '2025-11-25';

    private const DISCOVER_VERSION = '2026-07-28';

    private const CACHE_TTL_MS = 60_000;

    private const INSTRUCTIONS = 'Nur freigegebene Portal-Operationen ausführen. Schreibende Tools vor der Ausführung bestätigen und keine Kundendaten an Drittanbieter weitergeben.';

    public function __construct(
        private readonly McpToolRegistry $registry,
        private readonly McpToolDispatcher $dispatcher,
        private readonly McpAccessTokenService $tokens,
    ) {}

    public function handle(Request $request): JsonResponse|Response
    {
        $payload = $request->json()->all();
        $method = $payload['method'] ?? null;
        $id = $payload['id'] ?? null;

        if (! is_string($method)) {
            return $this->error($id, -32600, 'Invalid Request');
        }

        if ($method === 'notifications/initialized') {
            return response('', Response::HTTP_ACCEPTED);
        }

        $user = $request->user('mcp');
        $token = $request->attributes->get('mcp_token');
        if (! $user instanceof User || ! $token instanceof McpAccessToken) {
            return $this->error($id, -32001, 'Ungültiger Zugang');
        }

        return match ($method) {
            'initialize' => $this->initialize($request, $id),
            'tools/list' => $this->toolsList($request, $token, $user, $id),
            'tools/call' => $this->toolsCall($request, $token, $payload, $id),
            'server/discover' => $this->discover($request, $token, $user, $id),
            default => $this->error($id, -32601, 'Method not found'),
        };
    }

    private function initialize(Request $request, mixed $id): JsonResponse
    {
        return $this->ok($id, $this->withProtocolMeta([
            'protocolVersion' => self::LEGACY_VERSION,
            'capabilities' => ['tools' => ['listChanged' => false]],
            'serverInfo' => ['name' => 'portal-reisinger-pictures', 'version' => '1.0.0'],
            'instructions' => self::INSTRUCTIONS,
        ], $request, true));
    }

    private function discover(Request $request, McpAccessToken $token, User $user, mixed $id): JsonResponse
    {
        return $this->ok($id, [
            '_meta' => ['io.modelcontextprotocol/protocolVersion' => self::DISCOVER_VERSION],
            'protocolVersion' => self::DISCOVER_VERSION,
            'capabilities' => ['tools' => ['listChanged' => false]],
            'serverInfo' => ['name' => 'portal-reisinger-pictures', 'version' => '1.0.0'],
            'instructions' => self::INSTRUCTIONS,
            'tools' => $this->toolDescriptions($user, $token),
            'resultType' => 'complete',
            'ttlMs' => self::CACHE_TTL_MS,
            'cacheScope' => 'token',
        ]);
    }

    private function toolsList(Request $request, McpAccessToken $token, User $user, mixed $id): JsonResponse
    {
        return $this->ok($id, $this->withProtocolMeta([
            'tools' => $this->toolDescriptions($user, $token),
        ], $request, true));
    }

    /** @return list<array<string, mixed>> */
    private function toolDescriptions(User $user, McpAccessToken $token): array
    {
        $descriptions = [];
        foreach ($this->registry->catalogFor($user) as $tool) {
            // Only role ceiling ∩ token scopes is visible. tools/call enforces
            // the same intersection independently at the dispatcher.
            if (! in_array($tool['permission'], $token->scopes ?? [], true)) {
                continue;
            }
            $properties = [];
            foreach ($tool['schema'] as $key => $type) {
                $properties[$key] = ['type' => $type === 'int' ? 'integer' : 'string'];
            }
            $inputSchema = [
                'type' => 'object',
                'properties' => $properties,
                'required' => $tool['required'],
                'additionalProperties' => false,
            ];
            // A renamed field stays callable under its old name; the published
            // schema states that alternative instead of advertising a tool
            // that looks like it takes no required argument at all.
            $alternativeRequirements = $tool['required_any'] ?? [];
            if ($alternativeRequirements !== []) {
                // One subschema per alternative: a single subschema listing all
                // fields would claim they are all required, while the dispatcher
                // accepts at least one of them.
                $inputSchema['anyOf'] = array_map(
                    static fn (string $key): array => ['required' => [$key]],
                    array_merge(...array_values($alternativeRequirements)),
                );
            }
            $descriptions[] = [
                'name' => $tool['name'],
                'description' => $tool['description'],
                'inputSchema' => $inputSchema,
                'annotations' => [
                    'readOnlyHint' => $tool['annotations']['readOnlyHint'],
                    'destructiveHint' => $tool['annotations']['destructiveHint'],
                    'openWorldHint' => $tool['annotations']['openWorldHint'],
                ],
            ];
        }

        return $descriptions;
    }

    /** @param  array<string, mixed>  $payload */
    private function toolsCall(Request $request, McpAccessToken $token, array $payload, mixed $id): JsonResponse
    {
        $params = $payload['params'] ?? null;
        $tool = is_array($params) ? ($params['name'] ?? null) : null;
        $arguments = is_array($params) && isset($params['arguments']) ? $params['arguments'] : [];

        if (! is_string($tool) || $tool === '' || ! is_array($arguments)) {
            return $this->error($id, -32602, 'Invalid params');
        }

        // Telemetry records the attempted tool even when the dispatcher denies
        // it; no arguments, secret or PII are copied onto the token row.
        $this->tokens->markTool($token, $tool);

        try {
            $result = $this->dispatcher->call($token, $tool, $arguments);
        } catch (McpToolNotAllowedException) {
            return $this->error($id, -32601, 'Method not found');
        } catch (McpInvalidParamsException $exception) {
            return $this->error($id, -32602, 'Invalid params', ['message' => $exception->getMessage()]);
        } catch (McpTokenException) {
            return $this->error($id, -32001, 'Ungültiger Zugang');
        }

        // tools/call is never cacheable, even on the 2026-07-28 protocol.
        return $this->ok($id, $this->withProtocolMeta($result, $request, false));
    }

    /** @param  array<string, mixed>  $result */
    private function withProtocolMeta(array $result, Request $request, bool $cacheable): array
    {
        $meta = $request->input('_meta');
        $version = is_array($meta) ? ($meta['io.modelcontextprotocol/protocolVersion'] ?? null) : null;
        $version ??= $request->header('MCP-Protocol-Version');

        if ($version !== self::DISCOVER_VERSION) {
            return $result;
        }

        $result['resultType'] = 'complete';
        $result['ttlMs'] = $cacheable ? self::CACHE_TTL_MS : 0;
        $result['cacheScope'] = $cacheable ? 'token' : 'none';

        return $result;
    }

    /** @param  array<string, mixed>|null  $data */
    private function error(mixed $id, int $code, string $message, ?array $data = null): JsonResponse
    {
        $error = ['code' => $code, 'message' => $message];
        if ($data !== null) {
            $error['data'] = $data;
        }

        return response()->json(['jsonrpc' => '2.0', 'id' => $id, 'error' => $error]);
    }

    /** @param  array<string, mixed>  $result */
    private function ok(mixed $id, array $result): JsonResponse
    {
        return response()->json(['jsonrpc' => '2.0', 'id' => $id, 'result' => $result]);
    }
}
