<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\User;
use App\Services\ModelContactSheetLinkService;
use App\Services\OfferTokenService;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Str;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

/**
 * Contract characterization for the Sanctum auth flow (issue #9).
 *
 * Each contract is tied to a documented decision — D-73, D-75, D-76 and D-77 in
 * features/auth/01-roles-and-access.md, D-75 also in
 * features/security/csrf-strategy.md, and D-48 in
 * features/crm/07-model-contact-sheet-export.md:
 *
 *  - D-73 (guest identity): an anonymous invite redeem resolves to a DB-less
 *    user with a `guest_id`; no `users` row is created.
 *  - D-75 (one httpOnly session cookie, no PHP session): a browser login sets
 *    the opaque `rp_session` cookie (#486); a cookie-authenticated mutation
 *    without a valid CSRF double-submit token answers 403 (not 419).
 *  - D-77 (signed links moved to HMAC): the D-48 7-day shared links and 14-day
 *    offer tokens keep their signed wire format; they are brand-bound, expire,
 *    and reject tampering / wrong brands.
 *
 * The former login-cookie characterization now lives in OidcAuthTest, which
 * exercises the only remaining interactive login (SSO). The tests here cover
 * the surviving session, guest and signed-link contracts.
 */
class LegacyAuthContractTest extends TestCase
{
    use RefreshDatabase;

    /**
     * D-73: an anonymous invite redeem yields a session whose actor is a
     * DB-less user with a guest_id, and creates no `users` row (mirrors
     * TransientMagicLinkTest::test_no_user_created_for_multiple_anonymous_redeems
     * and test_me_returns_guest_data).
     */
    public function test_anonymous_invite_redeem_yields_a_dbless_guest_actor(): void
    {
        $gallery = Gallery::factory()->create(['type' => 'selection', 'is_public' => false]);
        GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'guest-contract-1']);
        GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'guest-contract-2']);

        $first = $this->postJson('/api/invites/redeem', [
            'token' => 'guest-contract-1',
            'name' => 'Anna Nom',
            'email' => 'anna@example.com',
            'accept_privacy' => true,
        ]);
        $second = $this->postJson('/api/invites/redeem', [
            'token' => 'guest-contract-2',
            'name' => 'Berta Nom',
            'accept_privacy' => true,
        ]);

        $first->assertOk()->assertCookie($this->sessionCookieName());
        $second->assertOk()->assertCookie($this->sessionCookieName());

        // No users row for either anonymous redeem.
        $this->assertSame(0, User::count());
        $this->assertDatabaseMissing('users', ['email' => 'anna@example.com']);

        $sessionCookie = (string) $first->getCookie($this->sessionCookieName(), false)->getValue();
        $claims = BrowserSessionFactory::claimsOf($sessionCookie);
        $guestId = (string) $claims['guest_id'];
        $this->assertNotSame('', $guestId);
        $this->assertSame('guest_'.$guestId, $claims['sub']);
        $this->assertSame('Anna Nom', $claims['guest_name']);

        // The session resolves to the DB-less guest, not to a users row.
        Auth::forgetGuards();
        $me = $this->withUnencryptedCookie($this->sessionCookieName(), $sessionCookie)
            ->withCredentials()
            ->getJson('/api/auth/me');
        $me->assertOk()
            ->assertJsonPath('id', $guestId)
            ->assertJsonPath('guest_id', $guestId)
            ->assertJsonPath('name', 'Anna Nom');
        $this->assertNull($me->json('email'));
        $this->assertEquals([$gallery->id], $me->json('transient_galleries'));
        $this->assertDatabaseMissing('users', ['id' => $guestId]);
    }

    /**
     * D-77 + D-48: the 7-day shared link is signed, brand-bound, and rejects
     * tampering or an invalid signature (mirrors
     * ModelContactSheetShareTest's tampered / wrong-brand / expired cases).
     */
    public function test_d48_shared_link_is_signed_brand_bound_and_rejects_tampering(): void
    {
        $links = app(ModelContactSheetLinkService::class);
        $token = $links->issue(['profile-1', 'profile-2'], 'rp');

        $payload = $links->verify($token, 'rp');
        $this->assertIsArray($payload);
        $this->assertSame(['profile-1', 'profile-2'], $payload['model_profile_ids']);
        $this->assertSame('rp', $payload['brand']);
        $this->assertSame(ModelContactSheetLinkService::VARIANT, $payload['variant']);
        $this->assertTrue(Str::isUuid($payload['link_id']));

        // Brand binding: the same signed token is unusable for another brand.
        $this->assertNull($links->verify($token, 'srp'));

        // Tampering / an invalid signature is rejected.
        $tampered = substr($token, 0, -1).(str_ends_with($token, 'A') ? 'B' : 'A');
        $this->assertNull($links->verify($tampered, 'rp'));
        $this->assertNull($links->verify('not-a-jwt'));
    }

    /**
     * D-77 + D-48: pinned windows — 7 days for a shared link, 14 days for the
     * default offer token — and expiry enforcement before the HMAC move.
     */
    public function test_d48_shared_link_window_is_seven_days_and_offer_default_is_fourteen(): void
    {
        // issue() calls now() twice (default expiry and iat); freeze the clock so
        // exp - iat cannot drift by one second across a boundary.
        Carbon::setTestNow(Carbon::create(2026, 5, 15, 12, 0, 0));

        $links = app(ModelContactSheetLinkService::class);
        $this->assertSame(7, ModelContactSheetLinkService::TTL_DAYS);

        $shared = $this->decodeClaims($links->issue(['profile-1'], 'rp'));
        $this->assertSame(7 * 86400, (int) $shared['exp'] - (int) $shared['iat']);

        // An already expired shared link verifies to null.
        $expiredShared = $links->issue(['profile-1'], 'rp', now()->subDay());
        $this->assertNull($links->verify($expiredShared, 'rp'));

        $offers = app(OfferTokenService::class);
        $this->assertSame(14, OfferTokenService::DEFAULT_VALIDITY_DAYS);
        $offer = $this->decodeClaims($offers->issue(['price' => 100]));
        $this->assertSame(14 * 86400, (int) $offer['exp'] - (int) $offer['iat']);

        $expiredOffer = $offers->issue(['price' => 100], now()->subDay());
        $this->assertNull($offers->verify($expiredOffer));

        Carbon::setTestNow();
    }

    /**
     * D-77 + D-48: offer quote tokens are brand-bound and reject a wrong brand
     * (mirrors the strict payload validation of OfferTokenService::verifyQuote).
     */
    public function test_offer_quote_token_is_brand_bound_and_rejects_a_wrong_brand(): void
    {
        $offers = app(OfferTokenService::class);
        $token = $offers->issueQuote(['photo-1'], 500, null, 'rp');

        $payload = $offers->verifyQuote($token, 'rp');
        $this->assertIsArray($payload);
        $this->assertSame(['photo-1'], $payload['photos']);
        $this->assertSame(500, $payload['price']);
        $this->assertSame('rp', $payload['brand']);

        $this->assertNull($offers->verifyQuote($token, 'srp'));
        $this->assertNull($offers->verifyQuote('not-a-jwt', 'rp'));
    }

    /**
     * D-75: a cookie-authenticated mutation without a valid CSRF double-submit
     * token answers 403 with the exact message; with a valid token it succeeds
     * (mirrors ApiMutationSecurityTest::test_cookie_authenticated_mutations_fail_closed_without_a_csrf_token).
     */
    public function test_cookie_authenticated_mutation_without_csrf_token_is_403(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->withHeader('Origin', rtrim((string) config('app.url'), '/'))
            ->postJson('/api/auth/logout')
            ->assertStatus(403)
            ->assertJsonPath('error', 'CSRF token missing or invalid.');

        // Positive control: the same cookie with a valid double-submit token.
        $this->withValidCsrf($session['plain'])
            ->withCredentials()
            ->postJson('/api/auth/logout')
            ->assertOk();
    }

    /**
     * Decode the payload of a signed link token without verifying its signature —
     * enough to read the time claims the contracts pin.
     *
     * @return array<string, mixed>
     */
    private function decodeClaims(string $token): array
    {
        $parts = explode('.', $token);
        $this->assertCount(3, $parts, 'A JWT must have three segments.');

        $payload = $parts[1].str_repeat('=', (4 - strlen($parts[1]) % 4) % 4);
        $claims = json_decode(base64_decode(strtr($payload, '-_', '+/'), true), true, 512, JSON_THROW_ON_ERROR);
        $this->assertIsArray($claims);

        return $claims;
    }

    private function withValidCsrf(?string $sessionCookie = null): static
    {
        $csrf = $this->csrfCredentials($sessionCookie);

        return $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers']);
    }
}
