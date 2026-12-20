<?php

declare(strict_types=1);

namespace App\Services\Mcp;

use App\Models\McpAccessToken;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Symfony\Component\HttpFoundation\IpUtils;

/**
 * Token lifecycle for owner-managed MCP credentials (D-139).
 *
 * Authentication, throttling and call audit use the SHA-256 hash ONLY. The
 * encrypted column supports the owner's re-copy flow and is verified against
 * that hash on every reveal. Optional IP/CIDR ranges are
 * enforced against the trusted-proxy-resolved request IP; an empty list means
 * unrestricted (cloud MCP clients have dynamic egress IPs).
 */
final class McpAccessTokenService
{
    public function __construct(
        private readonly McpToolRegistry $registry,
        private readonly AuthorizationService $authorization,
    ) {}

    /**
     * @param  list<string>  $scopes
     * @param  list<string>|null  $allowedIpRanges
     * @return array{0: McpAccessToken, 1: string} row and plaintext secret (also
     *                                             returned once in the issuing response; later via audited reveal)
     */
    public function issue(
        string $name,
        ?int $ttlDays,
        array $scopes,
        User $user,
        ?string $brand = null,
        ?array $allowedIpRanges = null,
    ): array {
        $this->assertScopesAllowed($scopes, $user);
        if ($allowedIpRanges !== null) {
            $allowedIpRanges = $this->assertIpRangesValid($allowedIpRanges);
        }

        $plain = Str::random(64);
        $row = McpAccessToken::query()->create([
            'user_id' => $user->getKey(),
            'brand' => BrandRegistry::normalizeId($brand ?? $user->brand),
            'name' => $name,
            'token_hash' => McpAccessToken::hashSecret($plain),
            // Eloquent 'encrypted' cast: ciphertext at rest, never a lookup key.
            'secret_encrypted' => $plain,
            'scopes' => array_values(array_unique($scopes)),
            'expires_at' => $ttlDays !== null && $ttlDays > 0 ? now()->addDays($ttlDays) : null,
            'allowed_ip_ranges' => $allowedIpRanges,
        ]);

        return [$row, $plain];
    }

    /**
     * Scopes may be narrowed or widened only inside the user's live ceiling.
     * Invalid/disallowed IDs are a 422 field error, never silently dropped.
     *
     * @param  list<string>  $scopes
     */
    public function assertScopesAllowed(array $scopes, User $user): void
    {
        $allowed = $this->registry->permissionsFor($user);
        $invalid = [];
        foreach ($scopes as $scope) {
            if (! is_string($scope) || ! in_array($scope, $allowed, true)) {
                $invalid[] = is_string($scope) ? $scope : get_debug_type($scope);
            }
        }

        if ($invalid !== []) {
            throw new InvalidArgumentException('Unzulässige Scopes: '.implode(', ', array_unique($invalid)));
        }
    }

    /**
     * @param  array<string, mixed>  $changes
     */
    public function updateToken(McpAccessToken $token, array $changes, User $user): void
    {
        if (array_key_exists('scopes', $changes)) {
            $this->assertScopesAllowed($changes['scopes'], $user);
            $token->scopes = array_values(array_unique($changes['scopes']));
        }
        if (array_key_exists('name', $changes)) {
            $token->name = $changes['name'];
        }
        if (array_key_exists('ttl_days', $changes)) {
            $ttl = $changes['ttl_days'];
            $token->expires_at = $ttl === null ? null : now()->addDays((int) $ttl);
        }
        if (array_key_exists('allowed_ip_ranges', $changes)) {
            $ranges = $changes['allowed_ip_ranges'];
            $token->allowed_ip_ranges = $ranges === null ? null : $this->assertIpRangesValid($ranges);
        }

        $token->save();
    }

    /**
     * Only plain IPs and IPv4/IPv6 CIDR blocks are accepted. Matching uses
     * Symfony IpUtils; no string-prefix shortcut can mis-classify an address.
     *
     * @param  list<mixed>  $ranges
     * @return list<string>
     */
    public function assertIpRangesValid(array $ranges): array
    {
        $validated = [];
        foreach ($ranges as $range) {
            if (! is_string($range) || ! $this->isValidIpRange($range)) {
                throw new InvalidArgumentException('Ungültiger IP-Bereich.');
            }
            $validated[] = trim($range);
        }

        return array_values(array_unique($validated));
    }

    private function isValidIpRange(string $range): bool
    {
        $range = trim($range);
        if ($range === '' || preg_match('/\s/', $range) === 1) {
            return false;
        }

        if (! str_contains($range, '/')) {
            return filter_var($range, FILTER_VALIDATE_IP) !== false;
        }

        [$address, $prefix] = explode('/', $range, 2);
        if (filter_var($address, FILTER_VALIDATE_IP) === false || ! ctype_digit($prefix)) {
            return false;
        }

        $bits = filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false ? 128 : 32;

        return (int) $prefix >= 0 && (int) $prefix <= $bits;
    }

    /** Fail closed on malformed stored ranges; empty means unrestricted. */
    public function assertIpAllowed(McpAccessToken $token, string $ip): void
    {
        $ranges = $token->allowed_ip_ranges;
        if ($ranges === null || $ranges === []) {
            return;
        }
        if (! is_array($ranges)) {
            throw new McpTokenException('Zugang nicht für diese IP freigegeben.');
        }

        foreach ($ranges as $range) {
            if (! is_string($range) || ! $this->isValidIpRange($range)) {
                throw new McpTokenException('Zugang nicht für diese IP freigegeben.');
            }
        }

        foreach ($ranges as $range) {
            if (IpUtils::checkIp($ip, $range)) {
                return;
            }
        }

        throw new McpTokenException('Zugang nicht für diese IP freigegeben.');
    }

    /** Self-scoped and idempotent: revoking twice leaves the first timestamp. */
    public function revoke(string $id, User $user): bool
    {
        $token = $this->own($user)->whereKey($id)->first();
        if (! $token instanceof McpAccessToken) {
            return false;
        }

        if ($token->revoked_at === null) {
            $token->forceFill(['revoked_at' => now()])->save();
        }

        return true;
    }

    /** @return Builder<McpAccessToken> */
    public function own(User $user): Builder
    {
        return McpAccessToken::query()->where('user_id', $user->getKey())->orderByDesc('created_at');
    }

    /** Hash lookup plus live revocation/expiry/brand/owner checks. */
    public function resolve(string $secret): ?McpAccessToken
    {
        if ($secret === '') {
            return null;
        }

        $token = McpAccessToken::query()->where('token_hash', McpAccessToken::hashSecret($secret))->first();
        if (! $token instanceof McpAccessToken) {
            return null;
        }

        try {
            $user = User::query()->findOrFail($token->user_id);
            $this->assertUsable($token, $user);
        } catch (McpTokenException|ModelNotFoundException) {
            return null;
        }

        return $token;
    }

    /** Called on every request — never cached, so role/brand changes act at once. */
    public function assertUsable(McpAccessToken $token, User $user): void
    {
        if ($token->revoked_at !== null || ($token->expires_at !== null && $token->expires_at->isPast())) {
            throw new McpTokenException('Zugang nicht mehr gültig.');
        }

        if (! $this->authorization->isPersistedRegisteredUser($user)) {
            throw new McpTokenException('Zugang nicht mehr gültig.');
        }

        $tokenBrand = BrandRegistry::normalizeId($token->brand);
        $currentBrand = BrandRegistry::currentIdOrNull();

        if ($tokenBrand === null) {
            // Null is reserved for a persisted, cross-brand Super-Admin — never
            // for a brand-bound account whose binding was lost.
            if (! $this->authorization->isTrustedCrossBrandActor($user)) {
                throw new McpTokenException('Zugang nicht für diesen Markenkontext gültig.');
            }
        } elseif ($tokenBrand !== BrandRegistry::normalizeId($user->brand)
            || ($currentBrand !== null && $tokenBrand !== $currentBrand)) {
            throw new McpTokenException('Zugang nicht für diesen Markenkontext gültig.');
        }
    }

    /** Atomic per-request telemetry; IP comes from the trusted proxy boundary. */
    public function recordUse(McpAccessToken $token, Request $request): void
    {
        $attributes = [
            'last_used_at' => now(),
            'last_used_ip' => substr((string) $request->ip(), 0, 45),
        ];
        $token->forceFill($attributes);
        McpAccessToken::query()->whereKey($token->getKey())->update([
            'usage_count' => DB::raw('usage_count + 1'),
        ] + $attributes);
    }

    public function markTool(McpAccessToken $token, string $tool): void
    {
        $token->forceFill(['last_tool' => substr($tool, 0, 255)]);
        McpAccessToken::query()->whereKey($token->getKey())->update(['last_tool' => substr($tool, 0, 255)]);
    }

    /** Extract the credential from the URL path or an explicit Bearer header. */
    public function credentialFrom(Request $request): ?string
    {
        $secret = $request->route('secret');
        if (is_string($secret) && $secret !== '') {
            return $secret;
        }

        $header = (string) $request->header('Authorization', '');
        if (preg_match('/^Bearer\s+(\S+)$/i', $header, $matches) === 1) {
            return $matches[1];
        }

        return null;
    }

    /**
     * A browser cookie must never become an MCP credential. The `auth:mcp`
     * guard resolves only the URL secret or a Bearer header; this is the
     * second line of defence for reused/inner requests.
     */
    public function credentialAllowed(Request $request): bool
    {
        if ($request->route('secret') !== null) {
            return true;
        }

        return ! $request->hasCookie(app(BrowserSessionService::class)->cookieName());
    }
}
