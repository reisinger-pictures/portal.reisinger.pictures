<?php

namespace App\Auth;

use App\Models\User;
use App\Services\Auth\TransientClaims;
use App\Services\Auth\TransientClaimsCodec;
use App\Services\AuthorizationService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Laravel\Sanctum\PersonalAccessToken;

/**
 * Driver for the Sanctum token path of the `api` guard (Portal #9, D-73/D-74).
 *
 * The guard NAME stays `api` (D-74). Since #486 the browser authenticates with
 * an opaque server-side session ({@see PortalAuthGuard}); this guard
 * resolves the remaining machine credential: a Sanctum token in the bearer
 * header. Both actor shapes are resolved:
 *
 * - Registered users: the token's morph resolves to a persisted `User`. Reserved
 *   null-brand actors are refused; transient claims from the token's `tp1:`
 *   ability are revalidated through `AuthorizationService::sanitizeTransientClaims()`.
 *   A revoked invite therefore removes only its grant, never logs the user out.
 * - DB-less guests: no `users` row exists (the token's `guest_<uuid>` morph
 *   resolves to null). The User is hydrated with the blacklist, live-invite
 *   liveness check and sanitized claims — with no database lookup for the actor
 *   itself.
 *
 * Abilities are transport, not decision: roles stay live DB queries (D-78) and
 * every claim is revalidated on every request (D-39/D-44). `resolveCredential()`
 * is the single trust-check path shared with `AuthTokenService::verify()` so
 * verification cannot drift from the guard's own resolution.
 */
final class SanctumTransientGuard
{
    /**
     * Name of the retired refresh-pipeline credential. Rows may still exist,
     * but this guard refuses them as Bearer credentials and the self-service
     * token list never offers them. Defined here, on the refusing decision
     * point, so the auth service can reference it without a reverse edge.
     */
    public const LEGACY_REFRESH_NAME = 'refresh';

    public function __construct(
        private readonly TransientClaimsCodec $codec,
        private readonly AuthorizationService $authorization,
    ) {}

    public function __invoke(Request $request): ?User
    {
        $credential = $this->credentialFromRequest($request);

        return $credential === null ? null : $this->resolveCredential($credential);
    }

    /**
     * Resolve a plain-text Sanctum token through the same trust checks the guard
     * applies to a request. Used by `AuthTokenService::verify()` for the refresh
     * shim without duplicating the guest/registered decision logic.
     */
    public function resolveCredential(string $credential): ?User
    {
        $accessToken = PersonalAccessToken::findToken($credential);
        if (! $accessToken instanceof PersonalAccessToken || ! $this->isValidAccessToken($accessToken)) {
            return null;
        }

        // Legacy cutover: `refresh` tokens belong to the removed refresh
        // pipeline. Rows may still exist and be unexpired, but they must never
        // act as a Bearer credential again. Machine/MCP PATs (named `api` or
        // by an integration) stay valid.
        if ($accessToken->name === self::LEGACY_REFRESH_NAME) {
            return null;
        }

        try {
            $claims = $this->codec->decode($accessToken->abilities);
        } catch (InvalidArgumentException) {
            // A malformed/unknown ability payload is not a credential.
            return null;
        }

        $tokenableId = $accessToken->getAttribute('tokenable_id');
        $isGuestMorph = is_string($tokenableId)
            && str_starts_with($tokenableId, 'guest_')
            && trim(substr($tokenableId, 6)) !== '';

        $guestId = $claims->guestId;
        // A guest claim alone is not enough: only the synthetic `guest_<uuid>`
        // morph may resolve to a DB-less actor. A persisted-user token that
        // ever carried a guest_id must keep its real account identity instead
        // of being silently replaced by a null-user guest (defence in depth).
        // Such a token falls through to the registered branch below, where the
        // transient claims are still revalidated.
        if ($guestId !== null && $guestId !== '' && $isGuestMorph) {
            $guest = $this->hydrateGuest($guestId, $claims);
            if ($guest !== null) {
                $this->touchLastUsedAt($accessToken);
            }

            return $guest;
        }

        // A missing guest claim on a guest morph is never a credential. For a
        // registered morph the UUID guard prevents a malformed/foreign PAT row
        // from turning the lookup into SQLSTATE 22P02.
        if (! is_string($tokenableId) || ! Str::isUuid($tokenableId)) {
            return null;
        }

        $tokenable = $accessToken->tokenable;
        if (! $tokenable instanceof User || ! $tokenable->exists) {
            return null;
        }

        $user = $this->hydrateRegistered($tokenable, $claims);
        if ($user !== null) {
            $this->touchLastUsedAt($accessToken);
        }

        return $user;
    }

    /**
     * Sanctum's own guard maintains `last_used_at`, but the portal drivers
     * resolve tokens themselves, so the column would stay empty and the
     * profile list could never show whether a long-lived token is in use.
     * The write is amortized to one per window so bearer-heavy clients
     * (uploads) stay read-mostly.
     */
    private function touchLastUsedAt(PersonalAccessToken $accessToken): void
    {
        $window = 5; // minutes
        $lastUsed = $accessToken->last_used_at;
        if ($lastUsed !== null && $lastUsed->gt(now()->subMinutes($window))) {
            return;
        }

        $accessToken->forceFill(['last_used_at' => now()])->save();
    }

    private function credentialFromRequest(Request $request): ?string
    {
        $fromHeader = $request->bearerToken();

        return is_string($fromHeader) && $fromHeader !== '' ? $fromHeader : null;
    }

    private function isValidAccessToken(PersonalAccessToken $accessToken): bool
    {
        // `sanctum.expiration` is a maximum age for tokens without their own
        // expiry (Sanctum's fallback). A token with an explicit `expires_at` --
        // e.g. the 365-day self-service API tokens -- is bounded by that value
        // alone; applying the global cap to it would silently shorten it to the
        // transient window whenever a deployment sets the config.
        $expiration = config('sanctum.expiration');

        if ($accessToken->expires_at === null
            && is_numeric($expiration)
            && $accessToken->created_at->lt(now()->subMinutes((int) $expiration))) {
            return false;
        }

        return $accessToken->expires_at === null || ! $accessToken->expires_at->isPast();
    }

    private function hydrateGuest(string $guestId, TransientClaims $claims): ?User
    {
        $identifier = 'guest_'.$guestId;
        if (Cache::has('blacklisted_'.$identifier)) {
            return null;
        }

        // A guest token is a
        // capability for at least one invite that is still active on the
        // current host. Otherwise the identifier is blacklisted and refused.
        $activeInviteIds = array_values(array_filter(
            $this->inviteIdsFromClaims($claims),
            fn (string $inviteId): bool => $this->authorization->isInviteCurrentHostActive($inviteId),
        ));

        if ($activeInviteIds === []) {
            Cache::put(
                'blacklisted_'.$identifier,
                true,
                now()->addMinutes($this->inviteBlacklistTtlMinutes()),
            );

            return null;
        }

        $user = new User;
        $user->id = null; // Explicitly null for DB-less guest.
        $user->name = $claims->guestName ?? 'Gast';
        $user->guest_id = $guestId;
        $this->applyTransientClaims($user, $claims);

        return $user;
    }

    private function hydrateRegistered(User $user, TransientClaims $claims): ?User
    {
        // A revoked invite removes only its grant via sanitizeTransientClaims();
        // it must not log the user out or discard account access (D-44).
        if ($this->authorization->isReservedNullBrandActor($user)) {
            return null;
        }

        $this->applyTransientClaims($user, $claims);

        return $user;
    }

    /**
     * @return array<int, string>
     */
    private function inviteIdsFromClaims(TransientClaims $claims): array
    {
        $ids = [...$claims->transientInviteIds, ...array_keys($claims->transientInvites)];

        return array_values(array_unique(array_filter(
            $ids,
            static fn (mixed $id): bool => (is_string($id) || is_int($id)) && trim((string) $id) !== '',
        )));
    }

    private function applyTransientClaims(User $user, TransientClaims $claims): void
    {
        // Revalidate against live invite state (D-39/D-44) through the same
        // AuthorizationService entry point. The stricter guest-only filter
        // is applied downstream by getActiveTransientGalleryIds() through
        // synchronizeTransientClaims(); the codec itself decides nothing.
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

    private function inviteBlacklistTtlMinutes(): int
    {
        $ttl = config('auth.migration.access_ttl', 240);

        return is_numeric($ttl) ? max(1, (int) $ttl) : 240;
    }
}
