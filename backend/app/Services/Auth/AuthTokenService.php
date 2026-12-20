<?php

namespace App\Services\Auth;

use App\Auth\SanctumTransientGuard;
use App\Models\User;
use DateTimeInterface;
use Illuminate\Support\Str;
use InvalidArgumentException;
use Laravel\Sanctum\PersonalAccessToken;
use RuntimeException;

/**
 * Issue / verify / revoke machine credentials for the `api` guard (Portal #9).
 *
 * Since #486 the browser authenticates with an opaque server-side session
 * ({@see BrowserSessionService}); this service is the remaining bearer path for
 * plugins, MCP and machine clients. The guard NAME stays `api` (D-74) and the
 * access window stays at 240 minutes (D-76), read from
 * `auth.migration.access_ttl`.
 *
 * Roles are never transported in abilities (D-78): only `TransientClaims` are
 * encoded through `TransientClaimsCodec` into one `tp1:` ability, and every
 * claim is revalidated by the guard/authorization layer on resolution (D-39/D-44).
 *
 * Constructor: none. Resolving this service never touches Sanctum state or a
 * database connection.
 */
final class AuthTokenService
{
    public const DRIVER_SANCTUM = 'sanctum';

    /**
     * Kept as a stable, driver-independent read for callers and tests.
     */
    public function driver(): string
    {
        return self::DRIVER_SANCTUM;
    }

    public function isSanctum(): bool
    {
        return true;
    }

    public function accessTtlMinutes(): int
    {
        $ttl = config('auth.migration.access_ttl', 240);

        return is_numeric($ttl) ? max(1, (int) $ttl) : 240;
    }

    /**
     * Issue the 240-minute access token (D-76) named `api`.
     */
    public function issue(User $user, ?TransientClaims $claims = null): string
    {
        return $this->issueSanctum($user, $claims ?? new TransientClaims, now()->addMinutes($this->accessTtlMinutes()));
    }

    public function verify(?string $credential = null): ?User
    {
        return $this->verifySanctum($credential);
    }

    public function revoke(string $token): void
    {
        PersonalAccessToken::findToken($token)?->delete();
    }

    /**
     * Read the structured transient claims carried by a credential.
     */
    public function claimsOf(?string $credential): TransientClaims
    {
        if ($credential === null || $credential === '') {
            return new TransientClaims;
        }

        $token = PersonalAccessToken::findToken($credential);
        if (! $token instanceof PersonalAccessToken) {
            return new TransientClaims;
        }

        try {
            return app(TransientClaimsCodec::class)->decode($token->abilities);
        } catch (InvalidArgumentException) {
            return new TransientClaims;
        }
    }

    /**
     * Replace the transported transient claims of an already-issued bearer
     * token, keeping unrelated abilities.
     *
     * Used when a machine client earns new transient grants (invite redeem):
     * the client keeps using the same Bearer credential, so no new credential
     * has to be handed out. Returns false when the credential is not a
     * persisted token.
     */
    public function replaceClaims(string $credential, TransientClaims $claims): bool
    {
        $token = PersonalAccessToken::findToken($credential);
        if (! $token instanceof PersonalAccessToken) {
            return false;
        }

        $codec = app(TransientClaimsCodec::class);
        $abilities = is_array($token->abilities) ? $token->abilities : [];
        $kept = array_filter(
            $abilities,
            static fn (mixed $ability): bool => ! is_string($ability)
                || ! str_starts_with($ability, TransientClaimsCodec::VERSION_PREFIX),
        );

        $token->abilities = [...array_values($kept), ...$codec->encode($claims)];
        $token->save();

        return true;
    }

    private function issueSanctum(
        User $user,
        TransientClaims $claims,
        DateTimeInterface $expiresAt,
        string $name = 'api',
    ): string {
        $abilities = app(TransientClaimsCodec::class)->encode($claims);

        // A persisted actor uses Sanctum's HasApiTokens path; a DB-less guest
        // has no users row, so its token is stored with the synthetic morph id
        // and never resolves through the user provider (D-73).
        if ($user->getKey() !== null && $user->exists) {
            return $user->createToken($name, $abilities, $expiresAt)->plainTextToken;
        }

        $guestId = $user->guest_id;
        if (! is_string($guestId) || $guestId === '') {
            throw new RuntimeException('A DB-less actor needs a guest_id to issue a Sanctum token.');
        }

        return $this->issueGuestToken($guestId, $name, $abilities, $expiresAt);
    }

    /**
     * @param  list<string>  $abilities
     */
    private function issueGuestToken(string $guestId, string $name, array $abilities, DateTimeInterface $expiresAt): string
    {
        // Same shape as HasApiTokens::createToken(): sha256 hash in the table,
        // plain text `<id>|<entropy>` returned to the caller so findToken() can
        // split and verify it. Set the morph attributes explicitly because
        // PersonalAccessToken's $fillable does not include them.
        $plain = Str::random(40);
        $token = new PersonalAccessToken;
        $token->tokenable_type = User::class;
        $token->tokenable_id = 'guest_'.$guestId;
        $token->name = $name;
        $token->token = hash('sha256', $plain);
        $token->abilities = $abilities;
        $token->expires_at = $expiresAt;
        $token->save();

        return $token->getKey().'|'.$plain;
    }

    private function verifySanctum(?string $credential): ?User
    {
        $guard = app(SanctumTransientGuard::class);

        if ($credential !== null && $credential !== '') {
            return $guard->resolveCredential($credential);
        }

        return $guard->__invoke(request());
    }
}
