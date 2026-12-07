<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Support\AtomicRateCounter;
use Illuminate\Contracts\Cache\Repository;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\Log;

/**
 * Fail2ban-style block for invalid MCP credentials (D-38 counter pattern).
 *
 * Only failed guesses from the trusted source IP are counted. A block never
 * revokes or deletes a token and never reveals whether the presented secret
 * existed: a blocked source always receives the same 429, valid or not.
 * Per-token CIDR allowlisting is a separate token setting, not a block reason.
 */
final class McpBruteForceGuard
{
    private const FAILURES_KEY = 'mcp:invalid:';

    private const BLOCK_KEY = 'mcp:blocked:';

    public function __construct(
        private readonly AtomicRateCounter $counter,
        private readonly Repository $cache,
    ) {}

    /** Called before any credential lookup so blocked guesses stay uniform. */
    public function assertNotBlocked(string $ip): void
    {
        if (! (bool) $this->cache->get($this->blockKey($ip), false)) {
            return;
        }

        // IP only: no secret, no token id, no user — a block must not become a
        // side channel for probing whether a credential exists.
        Log::warning('mcp.brute_force_blocked', [
            'ip' => $ip,
            'timestamp' => now()->toIso8601String(),
        ]);

        $response = response()->json([
            'message' => 'Zu viele ungültige MCP-Zugänge. Bitte später erneut versuchen.',
        ], 429);
        $response->headers->set('Retry-After', (string) max(1, (int) config('mcp.brute_force_block_seconds', 900)));

        throw new HttpResponseException($response);
    }

    /**
     * Count one invalid attempt first, decide second — never a blind put().
     *
     * `max_failures` is a fail2ban-style `maxretry`: the failure that reaches
     * the limit blocks immediately, with no tolerated guesses beyond it. With
     * the default of 10 the tenth invalid attempt answers 429, not the
     * eleventh; with a limit of 1 even the first failure blocks.
     */
    public function recordFailure(string $ip): void
    {
        $window = max(1, (int) config('mcp.brute_force_window_seconds', 300));
        $limit = max(1, (int) config('mcp.brute_force_max_failures', 10));
        $attempts = $this->counter->count($this->failuresKey($ip), $window);

        if ($attempts === AtomicRateCounter::UNCOUNTABLE || $attempts >= $limit) {
            $this->cache->put(
                $this->blockKey($ip),
                true,
                max(1, (int) config('mcp.brute_force_block_seconds', 900)),
            );
        }
    }

    /** Deterministic setup aid for tests; never called in production. */
    public function clear(string $ip): void
    {
        foreach ([$this->failuresKey($ip), $this->failuresKey($ip).':timer', $this->blockKey($ip)] as $key) {
            $this->cache->forget($key);
        }
    }

    private function failuresKey(string $ip): string
    {
        return self::FAILURES_KEY.sha1($ip);
    }

    private function blockKey(string $ip): string
    {
        return self::BLOCK_KEY.sha1($ip);
    }
}
