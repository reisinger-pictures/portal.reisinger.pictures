<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Models\McpAccessToken;
use App\Models\McpTokenReveal;
use App\Models\McpToolCall;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpToolRegistry;
use App\Support\BrandRegistry;
use Carbon\CarbonInterface;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

/**
 * Self-service administration of MCP access tokens (D-139, §7).
 *
 * Every route is `auth:api`, every lookup is scoped to the current user, and
 * a foreign id is a 404 so token existence cannot be probed. The super-admin
 * usage endpoint is mounted separately behind management + super_admin.
 */
final class McpAccessController extends Controller
{
    public function __construct(
        private readonly McpAccessTokenService $tokens,
        private readonly McpToolRegistry $registry,
    ) {}

    /**
     * Frontend payload:
     * `{permissions: [{id, tools: [{name, description, annotations}]}], ttl_days_max}`.
     * A frontend can derive the role ceiling from `permissions` and only ever
     * send a subset of those IDs when creating or updating a token.
     */
    public function catalog(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        $permissions = [];
        foreach ($this->registry->groupedCatalogFor($user) as $id => $tools) {
            $permissions[] = [
                'id' => $id,
                'tools' => array_map(static fn (array $tool): array => [
                    'name' => $tool['name'],
                    'description' => $tool['description'],
                    'annotations' => $tool['annotations'],
                ], $tools),
            ];
        }

        return response()->json(['permissions' => $permissions, 'ttl_days_max' => 365]);
    }

    public function index(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        $tokens = $this->tokens->own($user)->get()->map(static fn (McpAccessToken $token): array => self::serialize($token))->all();

        return response()->json(['tokens' => $tokens]);
    }

    public function store(Request $request): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        $data = $request->validate([
            'name' => 'required|string|max:120',
            'ttl_days' => 'nullable|integer|min:1|max:365',
            'scopes' => 'required|array|min:1',
            'scopes.*' => 'string',
            'allowed_ip_ranges' => 'nullable|array',
            'allowed_ip_ranges.*' => 'string',
        ]);
        $this->validateIpRanges($data['allowed_ip_ranges'] ?? null);

        try {
            [$token, $secret] = $this->tokens->issue(
                $data['name'],
                isset($data['ttl_days']) ? (int) $data['ttl_days'] : null,
                $data['scopes'],
                $user,
                null,
                $data['allowed_ip_ranges'] ?? null,
            );
        } catch (InvalidArgumentException $exception) {
            throw ValidationException::withMessages(['scopes' => $exception->getMessage()]);
        }

        // Frontend payload: `{token, url, name, scopes, expires_at, allowed_ip_ranges}`.
        // The URL contains the secret; `token` is its id, never the hash. The
        // encrypted copy exists only for the owner's audited re-copy flow.
        return response()->json(self::serialize($token) + [
            'token' => $token->id,
            'url' => url('/api/mcp/'.$secret),
        ], 201)->header('Cache-Control', 'no-store');
    }

    /**
     * Re-copy an existing URL for its owner. Self-scoped via `own()`; a foreign
     * or unknown id, a revoked/expired token and a legacy row without a viable
     * ciphertext all answer 404 — token existence and state are not probeable.
     * Response: `{token, secret, url, revealed_at, reveal_count}`.
     */
    public function reveal(Request $request, string $id): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        $bucket = hash('sha256', 'mcp-reveal:'.$user->getKey().':'.$id);
        $max = max(1, (int) config('mcp.reveal_max_attempts', 10));
        $decay = max(1, (int) config('mcp.reveal_decay_seconds', 60));
        if (RateLimiter::tooManyAttempts($bucket, $max)) {
            return response()->json(['message' => 'Zu viele Aufrufe. Bitte später erneut versuchen.'], 429)
                ->header('Retry-After', (string) RateLimiter::availableIn($bucket));
        }
        RateLimiter::hit($bucket, $decay);

        $token = $this->tokens->own($user)->whereKey($id)->first();
        if (! $token instanceof McpAccessToken) {
            abort(404);
        }
        if ($token->revoked_at !== null || ($token->expires_at !== null && $token->expires_at->isPast())) {
            abort(404);
        }

        $secret = $token->revealableSecret();
        if ($secret === null) {
            abort(404);
        }

        $revealedAt = now();
        McpTokenReveal::query()->create([
            'token_id' => $token->id,
            'user_id' => $user->getKey(),
            'ip_address' => substr((string) $request->ip(), 0, 45),
            'created_at' => $revealedAt,
        ]);
        $count = McpTokenReveal::query()->where('token_id', $token->id)->count();

        // Never log the secret, the URL or its hash: only the audited ids and IP
        // above are persisted. `no-store` keeps proxies from caching the answer.
        return response()->json([
            'token' => $token->id,
            'secret' => $secret,
            'url' => url('/api/mcp/'.$secret),
            'revealed_at' => $revealedAt->toIso8601String(),
            'reveal_count' => (int) $count,
        ])->header('Cache-Control', 'no-store');
    }

    public function update(Request $request, string $id): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        $token = $this->tokens->own($user)->whereKey($id)->first();
        if (! $token instanceof McpAccessToken) {
            abort(404);
        }

        $data = $request->validate([
            'name' => 'sometimes|required|string|max:120',
            'ttl_days' => 'nullable|integer|min:1|max:365',
            'scopes' => 'required|array|min:1',
            'scopes.*' => 'string',
            'allowed_ip_ranges' => 'nullable|array',
            'allowed_ip_ranges.*' => 'string',
        ]);
        $this->validateIpRanges($data['allowed_ip_ranges'] ?? null);

        try {
            $this->tokens->updateToken($token, $data, $user);
        } catch (InvalidArgumentException $exception) {
            throw ValidationException::withMessages(['scopes' => $exception->getMessage()]);
        }

        // Same shape as POST without the one-time secret: `{token, name,
        // scopes, expires_at, allowed_ip_ranges, ...telemetry}`.
        return response()->json(self::serialize($token) + ['token' => $token->id]);
    }

    public function destroy(Request $request, string $id): JsonResponse
    {
        /** @var User $user */
        $user = $request->user();
        if (! $this->tokens->revoke($id, $user)) {
            abort(404);
        }

        return response()->json(['id' => $id, 'revoked' => true]);
    }

    /**
     * Super-admin usage evaluation over `mcp_tool_calls`, default 30 days.
     *
     * Every aggregate is brand-scoped: even a super admin never sees another
     * brand's calls. The optional `user_id` UUID filter narrows totals,
     * `per_token`, `per_tool`, `daily` and `rows` to that one user. `per_user`
     * deliberately stays the brand-wide overview so the frontend's user picker
     * keeps all choices while a filter is active; the response echoes `user_id`.
     *
     * Payload: `{days, user_id, totals:{calls, ok, denied, error, unique_users,
     * unique_tokens, unique_ips}, per_user, per_token, per_tool, daily, rows}`.
     * `rows` is the frontend-facing usage table grouped by user + token with
     * `{user_id, user_name, user_email, token_id, token_name, usage_count,
     * last_used_at, top_tool}`. No raw secret and no per-row IP: source
     * addresses appear only as a distinct count.
     *
     * @return array<string, mixed>
     */
    public function usage(Request $request): JsonResponse
    {
        $data = $request->validate([
            'days' => 'nullable|integer|min:1|max:'.(int) config('mcp.usage_days_max', 365),
            // Brand-scoped existence check: a foreign user id is rejected just
            // like an unknown one instead of becoming a cross-brand oracle.
            'user_id' => ['nullable', 'uuid', Rule::exists('users', 'id')
                ->where('brand', BrandRegistry::currentId())],
        ]);
        $days = (int) ($data['days'] ?? config('mcp.usage_days_default', 30));
        $userId = $data['user_id'] ?? null;
        $since = now()->subDays($days);
        $base = McpToolCall::query()
            ->forCurrentBrand()
            ->where('mcp_tool_calls.created_at', '>=', $since);
        $scoped = clone $base;
        if ($userId !== null) {
            $scoped->where('mcp_tool_calls.user_id', $userId);
        }

        $countSql = static fn (string $status): string => "SUM(CASE WHEN status = '$status' THEN 1 ELSE 0 END) as $status";

        $totals = (clone $scoped)->selectRaw(
            'COUNT(*) as calls, '
            ."SUM(CASE WHEN status = 'ok' THEN 1 ELSE 0 END) as ok, "
            ."SUM(CASE WHEN status = 'denied' THEN 1 ELSE 0 END) as denied, "
            ."SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) as error, "
            .'COUNT(DISTINCT user_id) as unique_users, '
            .'COUNT(DISTINCT token_id) as unique_tokens, '
            .'COUNT(DISTINCT ip_address) as unique_ips'
        )->firstOrFail();

        $perUser = (clone $base)
            ->leftJoin('users', 'mcp_tool_calls.user_id', '=', 'users.id')
            ->selectRaw('mcp_tool_calls.user_id, users.name as user_name, users.email as user_email, '
                .'COUNT(*) as calls, '.$countSql('ok').', '.$countSql('denied').', '.$countSql('error')
                .', MAX(mcp_tool_calls.created_at) as last_call_at')
            ->groupBy('mcp_tool_calls.user_id', 'users.name', 'users.email')
            ->orderByDesc('calls')->limit(100)->get()
            ->map(static fn ($row): array => [
                'user_id' => $row->user_id,
                'user_name' => $row->user_name,
                'user_email' => $row->user_email,
                'calls' => (int) $row->calls,
                'ok' => (int) $row->ok,
                'denied' => (int) $row->denied,
                'error' => (int) $row->error,
                'last_used_at' => self::iso($row->last_call_at),
            ])->all();

        $perToken = (clone $scoped)
            ->leftJoin('mcp_access_tokens', 'mcp_tool_calls.token_id', '=', 'mcp_access_tokens.id')
            ->selectRaw('mcp_tool_calls.token_id, mcp_access_tokens.name as token_name, COUNT(*) as calls, '
                .$countSql('ok').', '.$countSql('denied').', '.$countSql('error').', MAX(mcp_tool_calls.created_at) as last_call_at')
            ->groupBy('mcp_tool_calls.token_id', 'mcp_access_tokens.name')
            ->orderByDesc('calls')->limit(100)->get()
            ->map(static fn ($row): array => [
                'token_id' => $row->token_id,
                'name' => $row->token_name,
                'calls' => (int) $row->calls,
                'ok' => (int) $row->ok,
                'denied' => (int) $row->denied,
                'error' => (int) $row->error,
                'last_used_at' => self::iso($row->last_call_at),
            ])->all();

        $perTool = (clone $scoped)
            ->selectRaw('tool, permission, COUNT(*) as calls, '.$countSql('ok').', '.$countSql('denied').', '.$countSql('error'))
            ->groupBy('tool', 'permission')->orderByDesc('calls')->limit(100)->get()
            ->map(static fn ($row): array => [
                'tool' => $row->tool,
                'permission' => $row->permission,
                'calls' => (int) $row->calls,
                'ok' => (int) $row->ok,
                'denied' => (int) $row->denied,
                'error' => (int) $row->error,
            ])->all();

        $dayExpression = match (DB::connection()->getDriverName()) {
            'pgsql' => "to_char(mcp_tool_calls.created_at, 'YYYY-MM-DD')",
            'mysql', 'mariadb' => "DATE_FORMAT(mcp_tool_calls.created_at, '%Y-%m-%d')",
            default => "strftime('%Y-%m-%d', mcp_tool_calls.created_at)",
        };
        $daily = (clone $scoped)
            ->selectRaw($dayExpression.' as day, COUNT(*) as calls')
            ->groupBy('day')->orderBy('day')->get()
            ->map(static fn ($row): array => ['day' => $row->day, 'calls' => (int) $row->calls])->all();

        // Frontend table: one row per user + token. The most frequent tool is
        // resolved per group; a deterministic secondary sort breaks ties.
        $rows = (clone $scoped)
            ->leftJoin('users', 'mcp_tool_calls.user_id', '=', 'users.id')
            ->leftJoin('mcp_access_tokens', 'mcp_tool_calls.token_id', '=', 'mcp_access_tokens.id')
            ->selectRaw(
                'mcp_tool_calls.user_id, users.name as user_name, users.email as user_email, '
                .'mcp_tool_calls.token_id, mcp_access_tokens.name as token_name, '
                .'COUNT(*) as calls, MAX(mcp_tool_calls.created_at) as last_call_at'
            )
            ->groupBy('mcp_tool_calls.user_id', 'users.name', 'users.email', 'mcp_tool_calls.token_id', 'mcp_access_tokens.name')
            ->orderByDesc('calls')->limit(100)->get()
            // The top-tool lookup reuses the same scoped builder: brand, time
            // window and active user filter must match the surrounding row.
            ->map(function ($row) use ($scoped): array {
                $top = (clone $scoped)->where('mcp_tool_calls.user_id', $row->user_id);
                if ($row->token_id === null) {
                    $top->whereNull('mcp_tool_calls.token_id');
                } else {
                    $top->where('mcp_tool_calls.token_id', $row->token_id);
                }
                $topTool = $top->selectRaw('tool, COUNT(*) as calls')
                    ->groupBy('tool')->orderByDesc('calls')->orderBy('tool')->limit(1)->first();

                return [
                    'user_id' => $row->user_id,
                    'user_name' => $row->user_name,
                    'user_email' => $row->user_email,
                    'token_id' => $row->token_id,
                    'token_name' => $row->token_name,
                    'usage_count' => (int) $row->calls,
                    'last_used_at' => self::iso($row->last_call_at),
                    'top_tool' => $topTool?->tool,
                ];
            })->all();

        return response()->json([
            'days' => $days,
            'user_id' => $userId,
            'totals' => [
                'calls' => (int) $totals->calls,
                'ok' => (int) $totals->ok,
                'denied' => (int) $totals->denied,
                'error' => (int) $totals->error,
                'unique_users' => (int) $totals->unique_users,
                'unique_tokens' => (int) $totals->unique_tokens,
                'unique_ips' => (int) $totals->unique_ips,
            ],
            'per_user' => $perUser,
            'per_token' => $perToken,
            'per_tool' => $perTool,
            'daily' => $daily,
            'rows' => $rows,
        ]);
    }

    /** Aggregate aliases are raw driver values, not cast model attributes. */
    private static function iso(mixed $value): ?string
    {
        if ($value === null) {
            return null;
        }

        return $value instanceof CarbonInterface
            ? $value->toIso8601String()
            : now()->parse((string) $value)->toIso8601String();
    }

    /** @param  list<string>|null  $ranges */
    private function validateIpRanges(?array $ranges): void
    {
        if ($ranges === null) {
            return;
        }

        try {
            $this->tokens->assertIpRangesValid($ranges);
        } catch (InvalidArgumentException $exception) {
            throw ValidationException::withMessages(['allowed_ip_ranges' => $exception->getMessage()]);
        }
    }

    /** Normal users never receive the raw source address. */
    private static function maskIp(?string $ip): ?string
    {
        if ($ip === null || $ip === '') {
            return null;
        }
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4) !== false) {
            $parts = explode('.', $ip);
            array_pop($parts);

            return implode('.', $parts).'.*';
        }
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false) {
            $lastColon = strrpos($ip, ':');

            return $lastColon === false ? '*' : substr($ip, 0, $lastColon + 1).'*';
        }

        return '*';
    }

    /** @return array<string, mixed> */
    private static function serialize(McpAccessToken $token): array
    {
        return [
            'id' => $token->id,
            'name' => $token->name,
            'brand' => $token->brand,
            'scopes' => $token->scopes,
            'allowed_ip_ranges' => $token->allowed_ip_ranges ?? [],
            'expires_at' => $token->expires_at?->toIso8601String(),
            'last_used_at' => $token->last_used_at?->toIso8601String(),
            'last_tool' => $token->last_tool,
            'usage_count' => (int) $token->usage_count,
            'last_used_ip_masked' => self::maskIp($token->last_used_ip),
            // A boolean only: no partial URL, ciphertext or secret hint.
            'secret_available' => $token->revealableSecret() !== null,
            'revoked_at' => $token->revoked_at?->toIso8601String(),
            'created_at' => $token->created_at?->toIso8601String(),
        ];
    }
}
