<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Models\BrowserSession;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\Org;
use App\Models\OrgInvite;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

/**
 * SR-04: an Authorization header is the request's credential class by its
 * mere presence. A malformed or empty bearer never falls back to the browser
 * session cookie, so it can neither authenticate a protected route nor drive
 * the anonymous invite branches that would overwrite the cookie.
 */
final class MalformedBearerTest extends TestCase
{
    use RefreshDatabase;

    public function test_a_malformed_authorization_header_never_falls_back_to_the_session_cookie(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);

        // Positive control: the cookie alone authenticates.
        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('id', $user->id);

        foreach (['Bearer', 'Bearer not-a-real-token'] as $header) {
            // Each request resolves the credential again, as in production.
            Auth::forgetGuards();
            $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
                ->withHeader('Authorization', $header)
                ->withCredentials()
                ->getJson('/api/auth/me')
                ->assertUnauthorized();
        }
    }

    public function test_a_malformed_authorization_header_writes_no_session_cookie_on_gallery_invite_redeem(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $gallery = Gallery::factory()->create(['brand' => Brand::B2B, 'is_public' => false]);
        $invite = GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'malformed-bearer-gallery']);
        $csrf = $this->csrfCredentials($session['plain']);

        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'] + ['Authorization' => 'Bearer'])
            ->withCredentials()
            ->postJson('/api/invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ])
            ->assertUnauthorized()
            ->assertCookieMissing($this->sessionCookieName());

        // The presented session was neither rotated nor replaced (the old row
        // survives), and the invite was not granted.
        $this->assertNotNull(BrowserSession::query()->find(BrowserSessionService::hashSecret($session['plain'])));
        $this->assertSame(1, BrowserSession::query()->count());
        $this->assertDatabaseHas('gallery_invites', ['token' => 'malformed-bearer-gallery']);
    }

    public function test_a_malformed_authorization_header_writes_no_session_cookie_on_org_invite_redeem(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'malformed-bearer@example.com',
            'org_id' => $org->id,
            'token' => 'malformed-bearer-org',
            'expires_at' => now()->addDays(7),
        ]);
        $csrf = $this->csrfCredentials($session['plain']);

        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'] + ['Authorization' => 'Bearer'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'name' => 'Should Not Exist',
                'accept_privacy' => true,
            ])
            ->assertUnauthorized()
            ->assertCookieMissing($this->sessionCookieName());

        $this->assertNotNull(BrowserSession::query()->find(BrowserSessionService::hashSecret($session['plain'])));
        $this->assertSame(1, BrowserSession::query()->count());
        $this->assertDatabaseHas('org_invites', ['token' => 'malformed-bearer-org']);
        $this->assertDatabaseMissing('users', ['email' => 'malformed-bearer@example.com']);
    }
}
