<?php

namespace Tests\Support;

use App\Models\BrowserSession;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use Illuminate\Support\Facades\Auth;

/**
 * Test-only factory for opaque browser sessions (#486).
 *
 * It writes a real `browser_sessions` row through the production service, so
 * tests exercise the same hashing, brand binding and claim transport as the
 * guard. The legacy claim-array input shape is shared with
 * {@see AuthTokenFactory}.
 */
final class BrowserSessionFactory
{
    private function __construct() {}

    /**
     * @param  array<string, mixed>  $claims
     * @return array{plain: string, session: BrowserSession}
     */
    public static function forUser(User $user, array $claims = []): array
    {
        $created = app(BrowserSessionService::class)->create(
            $user,
            'test',
            AuthTokenFactory::transientClaims($claims),
        );

        self::freshGuard();

        return $created;
    }

    /**
     * @param  array<string, mixed>  $claims
     * @return array{plain: string, session: BrowserSession}
     */
    public static function forGuest(array $claims): array
    {
        $guestId = AuthTokenFactory::guestId($claims) ?? '';
        $guest = new User;
        $guest->id = null;
        $guest->guest_id = $guestId;
        $guest->name = is_string($claims['guest_name'] ?? null) ? $claims['guest_name'] : 'Gast';

        $created = app(BrowserSessionService::class)->create(
            $guest,
            'test',
            AuthTokenFactory::transientClaims($claims),
        );

        self::freshGuard();

        return $created;
    }

    /**
     * @param  array{plain: string, session: BrowserSession}  $created
     */
    public static function cookie(array $created): string
    {
        return $created['plain'];
    }

    /**
     * Read a session's transported claims for white-box assertions.
     *
     * @return array<string, mixed>
     */
    public static function claimsOf(string $plain): array
    {
        $session = BrowserSession::query()->find(BrowserSessionService::hashSecret($plain));
        if (! $session instanceof BrowserSession) {
            return [];
        }

        $claims = app(BrowserSessionService::class)->claims($session);

        // Same legacy payload keys AuthTokenFactory::claimsOf() exposes, so a
        // test can assert on a credential regardless of its transport.
        $subject = $claims->guestId !== null
            ? 'guest_'.$claims->guestId
            : $session->user_id;

        return [
            'sub' => $subject,
            'user_id' => $session->user_id,
            'guest_id' => $claims->guestId,
            'guest_name' => $claims->guestName,
            'transient_invite_ids' => $claims->transientInviteIds,
            'transient_galleries' => $claims->transientGalleries,
            'transient_meta_galleries' => $claims->transientMetaGalleries,
            'transient_invites' => $claims->transientInvites,
        ];
    }

    private static function freshGuard(): void
    {
        Auth::forgetGuards();
    }
}
