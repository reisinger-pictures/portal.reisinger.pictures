<?php

namespace App\Services;

use App\Models\BrowserSession;
use App\Models\MagicLink;
use App\Models\User;
use App\Support\BrandRegistry;
use App\Support\EmailNormalizer;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Symfony\Component\HttpFoundation\Cookie;

/**
 * One-time magic-link entry tokens (issue #487, V111).
 *
 * A magic link is not a session: the browser exchanges it once for an opaque
 * `rp_session` (#486). The exchange is two-step so a mail scanner or link
 * prefetch cannot burn the link:
 *
 * 1. `GET` validate: the token is checked and bound to this browser through a
 *    short-lived httpOnly `rp_magic_tx` transaction cookie (a cache entry,
 *    never a database row). Nothing is consumed.
 * 2. `POST` consume: the transaction cookie must hash to the same token, then
 *    the row is locked and claimed exactly once.
 *
 * At rest only the SHA-256 of the token is stored (`token_hash`); the
 * plaintext exists in the mailed link and in the browser that clicked it.
 * `claim_key` is `hash(email|purpose)` while the token is live and becomes
 * NULL on consumption, so a used row never blocks the next issuance.
 *
 * ## Claim semantics (D-17)
 *
 * A still valid token is never replaced: `issue()` returns `null` when one is
 * already live for the same `(email, purpose)`, and the caller must not send a
 * second mail. Only an expired row is taken over, atomically, by a
 * conditional UPDATE (`expires_at <= now`); a concurrent takeover matches no
 * row and gets `null`.
 */
final class MagicLinkService
{
    public const PURPOSE_ACTIVATION = 'activation';

    public const TRANSACTION_COOKIE = 'rp_magic_tx';

    private const TRANSACTION_CACHE_PREFIX = 'magic_tx:';

    private const TRANSACTION_TTL_MINUTES = 10;

    /**
     * Claim the token slot for one `(email, purpose)` pair.
     *
     * @return string|null the plaintext token when this call won the claim and
     *                     the caller must mail it, or `null` when a still
     *                     valid token already exists
     */
    public function issue(string $email, string $purpose = self::PURPOSE_ACTIVATION): ?string
    {
        $email = EmailNormalizer::normalize($email);
        $token = Str::random(64);
        $tokenHash = self::hashToken($token);
        $claimKey = self::claimKey($email, $purpose);
        $now = now();
        $expiresAt = $now->copy()->addMinutes($this->lifetimeMinutes());

        $inserted = DB::table('magic_links')->insertOrIgnore([
            'id' => (string) Str::uuid(),
            'token_hash' => $tokenHash,
            'claim_key' => $claimKey,
            'purpose' => $purpose,
            'email' => $email,
            'brand' => BrandRegistry::currentId(),
            'payload' => null,
            'expires_at' => $expiresAt,
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        if ($inserted === 1) {
            return $token;
        }

        // Only an expired row may be taken over. A consumed row has already
        // released its claim_key (NULL), so it cannot block this UPDATE.
        $takenOver = DB::table('magic_links')
            ->where('claim_key', $claimKey)
            ->whereNull('consumed_at')
            ->where('expires_at', '<=', $now)
            ->update([
                'token_hash' => $tokenHash,
                'email' => $email,
                'brand' => BrandRegistry::currentId(),
                'payload' => null,
                'expires_at' => $expiresAt,
                'updated_at' => $now,
            ]);

        return $takenOver === 1 ? $token : null;
    }

    /**
     * Resolve a live token without consuming it.
     */
    public function validate(string $token): ?MagicLink
    {
        return MagicLink::query()
            ->where('token_hash', self::hashToken($token))
            ->whereNull('consumed_at')
            ->where('expires_at', '>', now())
            ->first();
    }

    /**
     * Bind a validated token to this browser for the later consume.
     *
     * @return array{id: string, cookie: Cookie, purpose: string}|null
     */
    public function beginTransaction(string $token): ?array
    {
        $link = $this->validate($token);
        if (! $link instanceof MagicLink) {
            return null;
        }

        $transactionId = Str::random(64);
        Cache::put(
            self::TRANSACTION_CACHE_PREFIX.$transactionId,
            (string) $link->token_hash,
            now()->addMinutes(self::TRANSACTION_TTL_MINUTES),
        );

        return [
            'id' => $transactionId,
            'cookie' => $this->transactionCookie($transactionId),
            'purpose' => (string) $link->purpose,
        ];
    }

    /**
     * Consume a token exactly once.
     *
     * The transaction cookie must hash to the same token, then the row is
     * locked. Account-state rejections (system admin, reserved null brand,
     * foreign brand, missing account) leave the token unconsumed; only after
     * all of them pass is `consumed_at` set. The resolved account is exposed
     * on the returned row as {@see MagicLink::$resolvedUser}.
     */
    public function consume(string $token, ?string $txCookie): ?MagicLink
    {
        if (! is_string($txCookie) || $txCookie === '') {
            return null;
        }

        $tokenHash = self::hashToken($token);
        $bound = Cache::get(self::TRANSACTION_CACHE_PREFIX.$txCookie);
        if (! is_string($bound) || ! hash_equals($bound, $tokenHash)) {
            return null;
        }

        return DB::transaction(function () use ($tokenHash, $txCookie): ?MagicLink {
            $link = MagicLink::query()
                ->where('token_hash', $tokenHash)
                ->lockForUpdate()
                ->first();

            if (! $link instanceof MagicLink || $link->isConsumed() || $link->isExpired()) {
                return null;
            }

            $user = $this->accountMayEnter($link);
            if (! $user instanceof User) {
                return null;
            }

            $link->resolvedUser = $user;
            $link->forceFill([
                'consumed_at' => now(),
                'claim_key' => null,
            ])->save();

            Cache::forget(self::TRANSACTION_CACHE_PREFIX.$txCookie);

            return $link;
        });
    }

    /**
     * Record which browser session the consumed token opened (audit).
     */
    public function attributeSession(MagicLink $link, BrowserSession $session): void
    {
        $link->forceFill(['consumed_by_session_hash' => $session->id_hash])->save();
    }

    public function transactionCookie(string $transactionId): Cookie
    {
        return $this->cookie(self::TRANSACTION_COOKIE, $transactionId, self::TRANSACTION_TTL_MINUTES);
    }

    public function forgetTransactionCookie(): Cookie
    {
        return $this->cookie(self::TRANSACTION_COOKIE, '', -1);
    }

    public function lifetimeMinutes(): int
    {
        return max(1, (int) config('auth.passwords.users.expire', 60));
    }

    public static function hashToken(string $token): string
    {
        return hash('sha256', $token);
    }

    private static function claimKey(string $email, string $purpose): string
    {
        return hash('sha256', $email.'|'.$purpose);
    }

    /**
     * Account-state gate of the consume step.
     *
     * Every rejection is deliberately the same answer (no enumeration
     * oracle) and happens before the claim, so the token stays usable for a
     * legitimate request on the right host.
     */
    private function accountMayEnter(MagicLink $link): ?User
    {
        $email = EmailNormalizer::normalize((string) $link->email);

        $adminEmail = EmailNormalizer::normalize((string) config('admin.email'));
        if ($adminEmail !== '' && $email === $adminEmail) {
            return null;
        }

        // The link belongs to the host that issued it: a link minted on one
        // brand must not open a session on another.
        if (! BrandRegistry::resourceMatchesCurrent($link->brand)) {
            return null;
        }

        $user = User::query()->matchingEmail($email)->first();
        if (! $user instanceof User) {
            return null;
        }

        if (app(AuthorizationService::class)->isReservedNullBrandActor($user)) {
            return null;
        }

        $userBrand = BrandRegistry::normalizeId($user->brand);
        if ($userBrand !== null && $userBrand !== BrandRegistry::currentId()) {
            return null;
        }

        return $user;
    }

    private function cookie(string $name, string $value, int $minutes): Cookie
    {
        return cookie(
            $name,
            $value,
            $minutes,
            '/',
            null,
            ! app()->environment('local', 'testing'),
            true,
            false,
            'Lax',
        );
    }
}
