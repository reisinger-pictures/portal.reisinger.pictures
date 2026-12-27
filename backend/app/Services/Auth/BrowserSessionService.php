<?php

namespace App\Services\Auth;

use App\Models\BrowserSession;
use App\Models\User;
use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\Cookie;

/**
 * Server-side opaque browser sessions (#486).
 *
 * The browser holds one random secret in an httpOnly cookie; the database
 * holds only its SHA-256 hash. A session carries the actor (registered user or
 * DB-less guest), the host brand it was opened on, the transient `tp1:`
 * claims and its own idle/absolute deadlines.
 *
 * Authority is never stored: `user()` re-reads the account, revalidates every
 * transient claim against live invite state (D-39/D-44) and keeps roles live
 * database queries (D-78). A guest session whose invites are gone is revoked.
 *
 * Credentials for plugins, MCP and machine clients stay Sanctum bearer
 * tokens; this service only serves the browser cookie path.
 */
final class BrowserSessionService
{
    public const AUTH_LEVEL_SSO = 'sso';

    public const AUTH_LEVEL_ACTIVATION = 'activation';

    public const AUTH_LEVEL_INVITE = 'invite';

    public const AUTH_LEVEL_ORG_INVITE = 'org_invite';

    public const AUTH_LEVEL_E2E = 'e2e';

    private const DEFAULT_COOKIE = 'rp_session';

    private const PRODUCTION_COOKIE = '__Host-rp_session';

    public function __construct(
        private readonly TransientClaimsCodec $codec,
        private readonly AuthorizationService $authorization,
    ) {}

    /**
     * Open a new browser session for the actor.
     *
     * @return array{plain: string, session: BrowserSession}
     */
    public function create(User $actor, string $authLevel, ?TransientClaims $claims = null): array
    {
        $plain = $this->newPlainSecret();
        $guestId = $this->guestIdOf($actor);
        $isAdmin = $guestId === null && $this->authorization->isAdmin($actor);
        $now = now();

        $session = BrowserSession::query()->create([
            'id_hash' => self::hashSecret($plain),
            'user_id' => $guestId === null ? $actor->getKey() : null,
            'guest_id' => $guestId,
            'brand' => BrandRegistry::currentId(),
            'auth_level' => $authLevel,
            'abilities' => $claims === null ? null : $this->codec->encode($claims),
            'last_seen_at' => $now,
            'idle_expires_at' => $now->copy()->addMinutes($this->idleTtlMinutes($isAdmin)),
            'absolute_expires_at' => $now->copy()->addMinutes($this->absoluteTtlMinutes($isAdmin)),
        ]);

        return ['plain' => $plain, 'session' => $session];
    }

    /**
     * Resolve a cookie value to a live session of the current host brand.
     */
    public function resolve(?string $cookie): ?BrowserSession
    {
        if (! is_string($cookie) || $cookie === '') {
            return null;
        }

        $session = BrowserSession::query()->find(self::hashSecret($cookie));
        if (! $session instanceof BrowserSession || $this->isExpiredOrRevoked($session)) {
            return null;
        }

        // A session belongs to the host that opened it. Foreign-brand hosts
        // must not be able to use it, even with a leaked cookie.
        $sessionBrand = BrandRegistry::normalizeId($session->brand);
        if ($sessionBrand === null || $sessionBrand !== BrandRegistry::currentId()) {
            return null;
        }

        return $session;
    }

    /**
     * The request's current session, if any.
     */
    public function currentSession(?Request $request = null): ?BrowserSession
    {
        $request ??= request();

        return $this->resolve($request->cookie($this->cookieName()));
    }

    /**
     * Turn a session into the actor of this request.
     *
     * Registered users are re-read from the database and their transient
     * claims revalidated. A guest is rebuilt as a DB-less user, but only while
     * at least one of its invites is still active on this host; otherwise the
     * session is revoked.
     */
    public function user(BrowserSession $session): ?User
    {
        $claims = $this->claims($session);

        if (is_string($session->guest_id) && $session->guest_id !== '') {
            return $this->guestUser($session, $claims);
        }

        if ($session->user_id === null) {
            $this->revoke($session);

            return null;
        }

        $user = User::query()->find($session->user_id);
        if (! $user instanceof User) {
            $this->revoke($session);

            return null;
        }

        // A legacy null-brand actor is never a valid identity, regardless of
        // its roles (same boundary as the transient guard).
        if ($this->authorization->isReservedNullBrandActor($user)) {
            $this->revoke($session);

            return null;
        }

        $this->applyClaims($user, $claims);
        $this->touch($session);

        return $user;
    }

    /**
     * Slide the idle deadline (bounded by the absolute one) and write
     * `last_seen_at`.
     */
    public function extend(BrowserSession $session): BrowserSession
    {
        $now = now();
        $idle = $now->copy()->addMinutes($this->idleTtlMinutes($this->isAdminSession($session)));

        if ($session->absolute_expires_at !== null && $idle->gt($session->absolute_expires_at)) {
            $idle = $session->absolute_expires_at;
        }

        $session->forceFill([
            'last_seen_at' => $now,
            'idle_expires_at' => $idle,
        ])->save();

        return $session;
    }

    /**
     * Merge new transient claims into the session and persist them.
     */
    public function mergeClaims(BrowserSession $session, TransientClaims $claims): BrowserSession
    {
        $session->forceFill([
            'abilities' => $this->codec->encode($this->mergedClaims($session, $claims)),
        ])->save();

        return $session;
    }

    /**
     * Replace a session with a fresh one (new secret, new hash).
     *
     * @return array{plain: string, session: BrowserSession}|null
     */
    public function rotate(BrowserSession $session): ?array
    {
        return $this->rotateWithClaims($session);
    }

    /**
     * Atomically merge claims into a live session and replace it with a fresh
     * one (new secret, new hash).
     *
     * Used on privilege changes (invite redemption) so a fixated or leaked id
     * stops being useful. Actor, brand, auth level and claims are carried
     * over. The absolute deadline is carried over too: rotation only renews
     * the idle window (clamped to that hard cap), it never extends the
     * session's total lifetime.
     *
     * The old row is locked and revalidated inside the transaction, so a
     * session revoked or expired after the request resolved it can never
     * produce a successor. Exactly one caller wins: the old row is deleted
     * before the successor is written and a delete that does not consume
     * exactly that one row aborts the attempt with null.
     *
     * Lock order is org -> user -> session (same as membership sync): for a
     * registered actor the user row is locked before the session row. The
     * successor insert needs a KEY SHARE on that user row anyway, and
     * {@see revokeAll()} takes the same user lock, so neither can miss the
     * other's freshly written rows. Guests have no user row and lock only
     * their session.
     *
     * @return array{plain: string, session: BrowserSession}|null
     */
    public function rotateWithClaims(BrowserSession $session, ?TransientClaims $claims = null): ?array
    {
        return DB::transaction(function () use ($session, $claims): ?array {
            $account = null;
            if ($session->user_id !== null) {
                // Lock order: user before session (org -> user -> session).
                $account = User::query()
                    ->whereKey($session->user_id)
                    ->lockForUpdate()
                    ->first();

                if (! $account instanceof User) {
                    return null;
                }
            }

            $locked = BrowserSession::query()
                ->whereKey($session->getKey())
                ->lockForUpdate()
                ->first();

            if (! $locked instanceof BrowserSession || $this->isExpiredOrRevoked($locked)) {
                return null;
            }

            $abilities = $claims === null
                ? $locked->abilities
                : $this->codec->encode($this->mergedClaims($locked, $claims));

            $isAdmin = $locked->guest_id === null
                && $account instanceof User
                && $this->authorization->isAdmin($account);
            $now = now();

            $idle = $now->copy()->addMinutes($this->idleTtlMinutes($isAdmin));
            if ($locked->absolute_expires_at !== null && $idle->gt($locked->absolute_expires_at)) {
                $idle = $locked->absolute_expires_at->copy();
            }

            // Consume the old row first: if this attempt lost a race, no
            // successor may be left behind.
            $deleted = BrowserSession::query()->whereKey($locked->getKey())->delete();
            if ($deleted !== 1) {
                return null;
            }

            $plain = $this->newPlainSecret();
            $rotated = BrowserSession::query()->create([
                'id_hash' => self::hashSecret($plain),
                'user_id' => $locked->user_id,
                'guest_id' => $locked->guest_id,
                'brand' => $locked->brand,
                'auth_level' => $locked->auth_level,
                'abilities' => $abilities,
                'last_seen_at' => $now,
                'idle_expires_at' => $idle,
                'absolute_expires_at' => $locked->absolute_expires_at,
            ]);

            return ['plain' => $plain, 'session' => $rotated];
        });
    }

    public function revoke(BrowserSession $session): void
    {
        if ($session->revoked_at !== null) {
            return;
        }

        $session->forceFill(['revoked_at' => now()])->save();
    }

    /**
     * Consume one live session atomically.
     *
     * The conditional update only matches the exact row while it is still
     * unrevoked, so a lost race against a concurrent rotation reports false
     * instead of silently revoking nothing and leaving the successor guest
     * session replayable.
     */
    public function revokeIfLive(BrowserSession $session): bool
    {
        if ($session->revoked_at !== null) {
            return false;
        }

        $revoked = BrowserSession::query()
            ->whereKey($session->getKey())
            ->whereNull('revoked_at')
            ->update(['revoked_at' => now()]);

        return $revoked === 1;
    }

    /**
     * Revoke the session presented by the request, if any. Idempotent: a
     * missing or unknown cookie is a no-op.
     */
    public function revokeFromRequest(?Request $request = null): void
    {
        $request ??= request();
        $cookie = $request->cookie($this->cookieName());

        if (! is_string($cookie) || $cookie === '') {
            return;
        }

        BrowserSession::query()
            ->whereKey(self::hashSecret($cookie))
            ->whereNull('revoked_at')
            ->update(['revoked_at' => now()]);
    }

    /**
     * Revoke every session of a registered account.
     *
     * Serialized with rotation through the user row (lock order org -> user
     * -> session). Without that lock a rotation that inserted its successor
     * while this update was waiting could slip past the statement's READ
     * COMMITTED snapshot and survive the revocation.
     */
    public function revokeAll(User $user): int
    {
        if ($user->getKey() === null || ! $user->exists) {
            return 0;
        }

        return DB::transaction(function () use ($user): int {
            // Same user lock as rotateWithClaims(): the lock order stays
            // org -> user -> session on every path.
            User::query()->whereKey($user->getKey())->lockForUpdate()->first();

            return BrowserSession::query()
                ->where('user_id', $user->getKey())
                ->whereNull('revoked_at')
                ->update(['revoked_at' => now()]);
        });
    }

    /**
     * The httpOnly browser session cookie.
     *
     * Production uses the `__Host-` prefix, which the browser only accepts
     * with `Secure`, `Path=/` and no `Domain`. Local/testing run over plain
     * HTTP and therefore use the unprefixed name without `Secure`.
     */
    public function sessionCookie(string $plain): Cookie
    {
        return cookie(
            $this->cookieName(),
            $plain,
            $this->cookieLifetimeMinutes($plain),
            '/',
            null,
            $this->cookieSecure(),
            true,
            false,
            'Lax',
        );
    }

    public function forgetSessionCookie(): Cookie
    {
        return cookie(
            $this->cookieName(),
            '',
            -1,
            '/',
            null,
            $this->cookieSecure(),
            true,
            false,
            'Lax',
        );
    }

    public function cookieName(): string
    {
        $configured = config('auth.browser.cookie');

        if (is_string($configured) && $configured !== '') {
            return $configured;
        }

        return $this->isLocalOrTesting() ? self::DEFAULT_COOKIE : self::PRODUCTION_COOKIE;
    }

    public function hash(string $plain): string
    {
        return self::hashSecret($plain);
    }

    public static function hashSecret(string $plain): string
    {
        return hash('sha256', $plain);
    }

    /**
     * Read the transient claims stored on a session.
     */
    public function claims(BrowserSession $session): TransientClaims
    {
        try {
            return $this->codec->decode($session->abilities ?? []);
        } catch (\InvalidArgumentException) {
            // A malformed payload grants nothing; callers fall back to empty
            // claims and the live-state revalidation drops everything.
            return new TransientClaims;
        }
    }

    /**
     * Remaining lifetime of the session in seconds (for `expires_in`).
     */
    public function expiresInSeconds(BrowserSession $session): int
    {
        return max(0, $session->idle_expires_at->getTimestamp() - now()->getTimestamp());
    }

    public function idleTtlMinutes(bool $admin = false): int
    {
        return $this->ttlMinutes(
            $admin ? 'auth.browser.admin_idle_ttl' : 'auth.browser.idle_ttl',
            $admin ? 4320 : 720,
        );
    }

    public function absoluteTtlMinutes(bool $admin = false): int
    {
        return $this->ttlMinutes(
            $admin ? 'auth.browser.admin_absolute_ttl' : 'auth.browser.absolute_ttl',
            $admin ? 43200 : 10080,
        );
    }

    private function guestUser(BrowserSession $session, TransientClaims $claims): ?User
    {
        $guestId = (string) $session->guest_id;

        $activeInviteIds = array_values(array_filter(
            $this->inviteIdsFromClaims($claims),
            fn (string $inviteId): bool => $this->authorization->isInviteCurrentHostActive($inviteId),
        ));

        if ($activeInviteIds === []) {
            $this->revoke($session);

            return null;
        }

        $user = new User;
        $user->id = null; // Explicitly null for the DB-less guest.
        $user->name = $claims->guestName ?? 'Gast';
        $user->guest_id = $guestId;
        $this->applyClaims($user, $claims);
        $this->touch($session);

        return $user;
    }

    private function touch(BrowserSession $session): void
    {
        $interval = max(1, (int) config('auth.browser.touch_interval', 5));

        if ($session->last_seen_at !== null
            && $session->last_seen_at->gt(now()->copy()->subMinutes($interval))) {
            return;
        }

        $this->extend($session);
    }

    private function isAdminSession(BrowserSession $session): bool
    {
        if ($session->guest_id !== null || $session->user_id === null) {
            return false;
        }

        $actor = User::query()->find($session->user_id);

        return $actor instanceof User && $this->authorization->isAdmin($actor);
    }

    /**
     * Merge the session's stored claims with new ones and revalidate them.
     *
     * Pure read: persistence (or the successor row) is the caller's job, so
     * the same merge can run inside the rotation transaction without writing
     * to a row that may be consumed in the same transaction.
     */
    private function mergedClaims(BrowserSession $session, TransientClaims $claims): TransientClaims
    {
        $existing = $this->claims($session);

        $merged = new TransientClaims(
            guestId: $existing->guestId ?? $claims->guestId,
            guestName: $existing->guestName ?? $claims->guestName,
            transientInviteIds: array_values(array_unique([
                ...$existing->transientInviteIds,
                ...$claims->transientInviteIds,
            ])),
            transientGalleries: array_values(array_unique([
                ...$existing->transientGalleries,
                ...$claims->transientGalleries,
            ])),
            transientMetaGalleries: array_values(array_unique([
                ...$existing->transientMetaGalleries,
                ...$claims->transientMetaGalleries,
            ])),
            transientInvites: array_merge($existing->transientInvites, $claims->transientInvites),
        );

        $sanitized = $this->authorization->sanitizeTransientClaims([
            'transient_galleries' => $merged->transientGalleries,
            'transient_meta_galleries' => $merged->transientMetaGalleries,
            'transient_invites' => $merged->transientInvites,
            'transient_invite_ids' => $merged->transientInviteIds,
        ], true);

        return new TransientClaims(
            guestId: $merged->guestId,
            guestName: $merged->guestName,
            transientInviteIds: $sanitized['transient_invite_ids'],
            transientGalleries: $sanitized['transient_galleries'],
            transientMetaGalleries: $sanitized['transient_meta_galleries'],
            transientInvites: $sanitized['transient_invites'],
        );
    }

    /**
     * Whether a row is no longer usable as a credential: revoked, or past its
     * idle or absolute deadline.
     */
    private function isExpiredOrRevoked(BrowserSession $session): bool
    {
        $now = now();

        return $session->revoked_at !== null
            || $session->idle_expires_at === null
            || $session->idle_expires_at->lte($now)
            || $session->absolute_expires_at === null
            || $session->absolute_expires_at->lte($now);
    }

    private function applyClaims(User $user, TransientClaims $claims): void
    {
        $sanitized = $this->authorization->sanitizeTransientClaims([
            'transient_galleries' => $claims->transientGalleries,
            'transient_meta_galleries' => $claims->transientMetaGalleries,
            'transient_invites' => $claims->transientInvites,
            'transient_invite_ids' => $claims->transientInviteIds,
        ]);

        $user->transient_galleries = $sanitized['transient_galleries'];
        $user->transient_meta_galleries = $sanitized['transient_meta_galleries'];
        $user->transient_invites = $sanitized['transient_invites'];
        $user->transient_invite_ids = $sanitized['transient_invite_ids'];
    }

    /**
     * @return list<string>
     */
    private function inviteIdsFromClaims(TransientClaims $claims): array
    {
        $ids = [...$claims->transientInviteIds, ...array_keys($claims->transientInvites)];

        return array_values(array_unique(array_filter(
            $ids,
            static fn (mixed $id): bool => (is_string($id) || is_int($id)) && trim((string) $id) !== '',
        )));
    }

    private function guestIdOf(User $actor): ?string
    {
        $guestId = $actor->guest_id;

        return is_string($guestId) && trim($guestId) !== '' ? trim($guestId) : null;
    }

    private function cookieLifetimeMinutes(string $plain): int
    {
        $session = BrowserSession::query()->find(self::hashSecret($plain));

        if ($session instanceof BrowserSession && $session->absolute_expires_at !== null) {
            return max(1, (int) ceil(max(0, $session->absolute_expires_at->getTimestamp() - now()->getTimestamp()) / 60));
        }

        return $this->absoluteTtlMinutes(false);
    }

    private function cookieSecure(): bool
    {
        return ! $this->isLocalOrTesting();
    }

    private function isLocalOrTesting(): bool
    {
        return app()->environment('local', 'testing');
    }

    private function ttlMinutes(string $key, int $default): int
    {
        $value = config($key, $default);

        return is_numeric($value) ? max(1, (int) $value) : $default;
    }

    private function newPlainSecret(): string
    {
        return rtrim(strtr(base64_encode(random_bytes(32)), '+/', '-_'), '=');
    }
}
