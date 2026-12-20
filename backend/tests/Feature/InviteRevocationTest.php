<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\BrowserSession;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\Photo;
use App\Models\Role;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Cache;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

class InviteRevocationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();
        config(['scout.driver' => 'null']);
        BrandRegistry::clearCache();
        BrandRegistry::set(Brand::B2B);
        $this->useTemporaryStorageDisk('photos');
    }

    public function test_registered_invite_grants_survive_a_session_rotation_but_are_revoked_with_the_invite(): void
    {
        [$admin, $adminToken] = $this->createAdmin();

        $user = User::factory()->create([
            'brand' => Brand::B2B,
            'can_edit_metadata' => true,
        ]);

        $invitedGallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => false,
            'allow_client_metadata_edit' => true,
        ]);
        $invitedPhoto = Photo::factory()->create([
            'gallery_id' => $invitedGallery->id,
            'title' => 'Original title',
        ]);

        // This is independent, legitimate access and must survive revocation
        // of the invite grant.
        $directGallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => false,
            'allow_client_metadata_edit' => true,
        ]);
        $directPhoto = Photo::factory()->create([
            'gallery_id' => $directGallery->id,
            'title' => 'Direct title',
        ]);
        $user->galleries()->attach($directGallery->id);

        $invite = GalleryInvite::create([
            'gallery_id' => $invitedGallery->id,
            'token' => 'registered-revoke-token',
            'can_edit_metadata' => true,
        ]);

        // The browser session redeems the invite; the response rotates the
        // session the browser continues with.
        $initialSession = BrowserSessionFactory::forUser($user);
        $redeem = $this->asSession($initialSession['plain'])
            ->postJson('/api/invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ]);

        $redeem->assertOk();
        $sessionCookie = (string) $redeem->getCookie($this->sessionCookieName(), false)->getValue();
        $this->assertNotSame('', $sessionCookie);

        // White-box check that the session carries the invite grant.
        $claims = BrowserSessionFactory::claimsOf($sessionCookie);
        $this->assertSame([(string) $invite->id], $claims['transient_invite_ids']);
        $this->assertSame(
            [(string) $invitedGallery->id],
            $claims['transient_invites'][(string) $invite->id]['gallery_ids']
        );

        // Legitimate access exists before revocation.
        $this->asSession($sessionCookie)
            ->getJson("/api/galleries/{$invitedGallery->slug}")
            ->assertOk();
        $this->asSession($sessionCookie)
            ->putJson("/api/photos/{$invitedPhoto->id}/meta", [
                'title' => 'Edited through invite',
            ])
            ->assertOk();

        // The transient claims must also survive a normal rotation, or the
        // revocation regression could pass merely because rotation drops
        // access for everyone. Redeeming the still-valid invite again rotates
        // the existing browser session.
        $rotated = $this->asSession($sessionCookie)
            ->postJson('/api/invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ]);
        $rotated->assertOk();
        $rotatedCookie = (string) $rotated->getCookie($this->sessionCookieName(), false)->getValue();
        $this->assertNotSame($sessionCookie, $rotatedCookie);

        // The rotated secret replaces the old one.
        $this->asSession($sessionCookie)->getJson('/api/auth/me')->assertUnauthorized();

        $this->asSession($rotatedCookie)
            ->getJson("/api/galleries/{$invitedGallery->slug}")
            ->assertOk();
        $this->asSession($rotatedCookie)
            ->putJson("/api/photos/{$invitedPhoto->id}/meta", [
                'title' => 'Edited after rotation',
            ])
            ->assertOk();

        $revoke = $this->asToken($adminToken)
            ->deleteJson("/api/management/invites/{$invite->id}");
        $revoke->assertOk();
        $this->assertDatabaseMissing('gallery_invites', ['id' => $invite->id]);
        $this->assertTrue(Cache::has('blacklisted_invite_'.$invite->id));

        // The already-issued session loses only the revoked grant.
        $this->asSession($rotatedCookie)
            ->getJson("/api/galleries/{$invitedGallery->slug}")
            ->assertStatus(403);
        $this->asSession($rotatedCookie)
            ->putJson("/api/photos/{$invitedPhoto->id}/meta", [
                'title' => 'Must not be written',
            ])
            ->assertStatus(403);

        $invitedPhoto->refresh();
        $this->assertSame('Edited after rotation', $invitedPhoto->title);

        // Revoking the invite must not log out the account or remove a
        // separately assigned, same-brand gallery/metadata grant.
        $this->asSession($rotatedCookie)
            ->getJson("/api/galleries/{$directGallery->slug}")
            ->assertOk();
        $this->asSession($rotatedCookie)
            ->putJson("/api/photos/{$directPhoto->id}/meta", [
                'title' => 'Direct edit remains valid',
            ])
            ->assertOk();

        $this->asSession($rotatedCookie)
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('transient_galleries', [])
            ->assertJsonPath('transient_meta_galleries', []);
    }

    public function test_bearer_identity_wins_over_a_session_cookie_during_invite_redeem(): void
    {
        $bearerUser = User::factory()->create(['brand' => Brand::B2B]);
        $cookieUser = User::factory()->create(['brand' => Brand::B2B]);
        $gallery = Gallery::factory()->create(['is_public' => false]);
        $invite = GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'mixed-identity']);

        $cookieSession = BrowserSessionFactory::forUser($cookieUser);
        $bearer = AuthTokenFactory::forUser($bearerUser);

        // The mutation carries the second user's session cookie (and its CSRF
        // token), but the Bearer header is the guard's identity.
        $csrf = $this->csrfCredentials($cookieSession['plain']);

        $response = $this->asToken($bearer)
            ->withUnencryptedCookie($this->sessionCookieName(), $cookieSession['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ]);

        $response->assertOk();
        $response->assertCookieMissing($this->sessionCookieName());

        // The grant went to the Bearer user's token only.
        $this->assertContains(
            (string) $invite->id,
            AuthTokenFactory::claimsOf($bearer)['transient_invite_ids'],
        );

        // The cookie user's session is untouched: same row, no merged grant.
        $this->assertNotNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($cookieSession['plain'])),
        );
        $this->assertSame(
            [],
            BrowserSessionFactory::claimsOf($cookieSession['plain'])['transient_invite_ids'],
        );
    }

    public function test_an_invalid_bearer_with_a_session_cookie_is_rejected_without_touching_the_session(): void
    {
        $cookieUser = User::factory()->create(['brand' => Brand::B2B]);
        $gallery = Gallery::factory()->create(['is_public' => false]);
        $invite = GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'invalid-bearer-mixed']);

        $cookieSession = BrowserSessionFactory::forUser($cookieUser);
        $csrf = $this->csrfCredentials($cookieSession['plain']);
        $this->resetGuardState();

        // The Bearer header is the credential even though it is invalid: no
        // fallback to the cookie, no anonymous redemption, no new cookie.
        $this->withHeader('Authorization', 'Bearer not-a-credential')
            ->withUnencryptedCookie($this->sessionCookieName(), $cookieSession['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ])
            ->assertUnauthorized()
            ->assertCookieMissing($this->sessionCookieName());

        $this->assertNotNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($cookieSession['plain'])),
        );
        $this->assertSame(
            [],
            BrowserSessionFactory::claimsOf($cookieSession['plain'])['transient_invite_ids'],
        );
        $this->assertDatabaseHas('gallery_invites', ['id' => $invite->id]);
    }

    public function test_direct_invite_delete_invalidates_registered_claims_without_a_cache_marker(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => false,
        ]);
        $invite = GalleryInvite::create([
            'gallery_id' => $gallery->id,
            'token' => 'direct-delete-token',
            'can_edit_metadata' => true,
        ]);

        $token = AuthTokenFactory::claims([
            'transient_galleries' => [$gallery->id],
            'transient_meta_galleries' => [$gallery->id],
            'transient_invites' => [
                (string) $invite->id => [
                    'gallery_id' => (string) $gallery->id,
                    'can_edit_metadata' => true,
                ],
            ],
            'transient_invite_ids' => [(string) $invite->id],
        ])->fromUser($user);

        // Simulate a delete that bypasses the controller (and therefore its
        // fast-path cache marker). The database check must still fail closed.
        $invite->delete();
        Cache::forget('blacklisted_invite_'.$invite->id);

        $this->asToken($token)
            ->getJson("/api/galleries/{$gallery->slug}")
            ->assertStatus(403);
    }

    private function asToken(string $token): self
    {
        $this->resetGuardState();

        return $this->withToken($token);
    }

    /**
     * Act as the browser holding the given opaque session cookie. A Bearer
     * header left over from an earlier `asToken()` call would take precedence,
     * so it is cleared, and the CSRF token is minted for this exact session.
     */
    private function asSession(string $sessionCookie): self
    {
        $this->resetGuardState();

        foreach (array_keys($this->defaultHeaders) as $name) {
            if (strtolower((string) $name) === 'authorization') {
                unset($this->defaultHeaders[$name]);
            }
        }

        $csrf = $this->csrfCredentials($sessionCookie);

        return $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials();
    }

    private function resetGuardState(): void
    {
        Auth::forgetGuards();
    }

    /**
     * @return array{0: User, 1: string}
     */
    private function createAdmin(): array
    {
        $admin = User::factory()->create(['brand' => null]);
        $role = Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $admin->roles()->attach($role->id);

        return [$admin, AuthTokenFactory::forUser($admin)];
    }
}
