<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Mail\OrgInviteMail;
use App\Models\BrowserSession;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\Org;
use App\Models\OrgInvite;
use App\Models\Role;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

class OrgInviteControllerTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
    }

    private function adminToken(): string
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));

        return AuthTokenFactory::forUser($user);
    }

    private function clientToken(): string
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));

        return AuthTokenFactory::forUser($user);
    }

    public function test_admin_can_create_invite(): void
    {
        $org = Org::factory()->create();
        $token = $this->adminToken();

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [
                'email' => 'test@example.com',
            ])
            ->assertStatus(200)
            ->assertJsonPath('success', true);

        $this->assertDatabaseHas('org_invites', [
            'email' => 'test@example.com',
            'org_id' => $org->id,
        ]);
    }

    public function test_invite_sends_email(): void
    {
        $org = Org::factory()->create(['name' => 'Test Mandant']);
        $token = $this->adminToken();

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [
                'email' => 'guest@example.com',
            ])
            ->assertStatus(200)
            ->assertJsonPath('success', true);

        $this->assertStringContainsString('/org-invite/', (string) $response->json('link'));
        Mail::assertQueued(OrgInviteMail::class, function ($mail) {
            return $mail->hasTo('guest@example.com') && $mail->orgName === 'Test Mandant';
        });
    }

    public function test_link_only_invite_creates_a_copyable_link_without_mail(): void
    {
        $org = Org::factory()->create(['name' => 'Link Org']);
        $token = $this->adminToken();

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [
                'email' => 'link-only@example.com',
                'send_email' => false,
            ])
            ->assertStatus(200)
            ->assertJsonPath('success', true)
            ->assertJsonPath('invite.email', 'link-only@example.com')
            ->assertJsonPath('invite.org_id', $org->id);

        $link = (string) $response->json('link');
        $this->assertStringContainsString('/org-invite/', $link);
        $this->assertNotEmpty($response->json('invite.id'));
        $this->assertDatabaseHas('org_invites', [
            'email' => 'link-only@example.com',
            'org_id' => $org->id,
        ]);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_invite_has_expiration(): void
    {
        $org = Org::factory()->create();
        $token = $this->adminToken();

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [
                'email' => 'future@example.com',
            ])
            ->assertStatus(200);

        $invite = OrgInvite::where('email', 'future@example.com')->first();
        $this->assertNotNull($invite);
        $this->assertTrue($invite->expires_at->isFuture());
        $this->assertGreaterThan(now()->addDays(6), $invite->expires_at);
    }

    public function test_cannot_invite_to_non_existent_org(): void
    {
        $token = $this->adminToken();

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/orgs/non-existent-id/invites', [
                'email' => 'test@example.com',
            ])
            ->assertStatus(404);
    }

    public function test_invite_validates_email_format(): void
    {
        $org = Org::factory()->create();
        $token = $this->adminToken();

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [
                'email' => 'not-an-email',
            ])
            ->assertStatus(422);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [])
            ->assertStatus(422);
    }

    public function test_non_admin_cannot_create_invite(): void
    {
        $org = Org::factory()->create();
        $token = $this->clientToken();

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson("/api/management/orgs/{$org->id}/invites", [
                'email' => 'test@example.com',
            ])
            ->assertStatus(403);
    }

    public function test_check_valid_invite_returns_org_info(): void
    {
        $org = Org::factory()->create(['name' => 'Info Org']);
        $invite = OrgInvite::create([
            'email' => 'check@example.com',
            'org_id' => $org->id,
            'token' => 'valid-token-123',
            'expires_at' => now()->addDays(7),
        ]);

        $this->getJson("/api/org-invites/{$invite->token}")
            ->assertStatus(200)
            ->assertJson([
                'org_name' => 'Info Org',
                'email' => 'check@example.com',
            ])
            ->assertJsonPath('expires_at', $invite->expires_at?->toISOString());
    }

    public function test_expired_invite_check_returns_its_expiration_for_a_clear_user_message(): void
    {
        $org = Org::factory()->create();
        $invite = OrgInvite::create([
            'email' => 'expired@example.com',
            'org_id' => $org->id,
            'token' => 'expired-token',
            'expires_at' => now()->subDay(),
        ]);

        $this->getJson('/api/org-invites/expired-token')
            ->assertStatus(410)
            ->assertExactJson([
                'expired' => true,
                'expires_at' => $invite->expires_at?->toISOString(),
            ]);
    }

    public function test_check_unknown_invite_returns_not_found(): void
    {
        $this->getJson('/api/org-invites/unknown-token')
            ->assertStatus(404);
    }

    public function test_redeem_invite_creates_user_with_client_role(): void
    {
        $clientRole = Role::firstOrCreate(['name' => UserRole::CLIENT->value]);
        $org = Org::factory()->create();
        $invite = OrgInvite::create([
            'email' => 'redeem@example.com',
            'org_id' => $org->id,
            'token' => 'redeem-token-456',
            'expires_at' => now()->addDays(7),
        ]);

        $this->postJson('/api/org-invites/redeem', [
            'token' => 'redeem-token-456',
            'name' => 'Redeemed User',
            'accept_privacy' => true,
        ])->assertStatus(200);

        $user = User::where('email', 'redeem@example.com')->first();
        $this->assertNotNull($user);
        $this->assertEquals('Redeemed User', $user->name);
        $this->assertEquals($org->id, $user->org_id);
        $this->assertTrue($user->roles->contains($clientRole));

        $this->assertDatabaseMissing('org_invites', ['token' => 'redeem-token-456']);
    }

    public function test_an_anonymous_redeemer_with_an_existing_account_is_refused_without_a_session(): void
    {
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'existing-anon@example.com',
            'org_id' => $org->id,
            'token' => 'existing-anon-invite',
            'expires_at' => now()->addDays(7),
        ]);
        $existing = User::factory()->create([
            'email' => 'existing-anon@example.com',
            'brand' => Brand::B2B,
            'org_id' => null,
        ]);
        $existing->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        $before = [
            'name' => $existing->name,
            'brand' => $existing->getRawOriginal('brand'),
            'roles' => $existing->roles()->pluck('roles.id')->all(),
        ];

        $this->postJson('/api/org-invites/redeem', [
            'token' => 'existing-anon-invite',
            'name' => 'Übernommen',
            'accept_privacy' => true,
        ])
            ->assertStatus(409)
            ->assertJsonPath('error', 'Für diese E-Mail besteht bereits ein Konto. Bitte melde dich an und öffne die Einladung erneut.')
            ->assertCookieMissing($this->sessionCookieName());

        $existing->refresh();
        $this->assertSame($before['name'], $existing->name);
        $this->assertSame($before['brand'], $existing->getRawOriginal('brand'));
        $this->assertNull($existing->org_id);
        $this->assertSame($before['roles'], $existing->roles()->pluck('roles.id')->all());
        $this->assertDatabaseHas('org_invites', ['token' => 'existing-anon-invite']);
        $this->assertSame(0, BrowserSession::query()->count());
    }

    public function test_a_transient_guest_with_an_existing_account_is_refused_without_a_new_session(): void
    {
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'existing-guest@example.com',
            'org_id' => $org->id,
            'token' => 'existing-guest-invite',
            'expires_at' => now()->addDays(7),
        ]);
        $existing = User::factory()->create([
            'email' => 'existing-guest@example.com',
            'brand' => Brand::B2B,
            'org_id' => null,
        ]);
        $existing->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        $before = [
            'name' => $existing->name,
            'brand' => $existing->getRawOriginal('brand'),
            'roles' => $existing->roles()->pluck('roles.id')->all(),
        ];

        $guest = $this->guestBrowserSession();
        $csrf = $this->csrfCredentials($guest['plain']);

        $this->withUnencryptedCookie($this->sessionCookieName(), $guest['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => 'existing-guest-invite',
                'name' => 'Gast Einlöser',
                'accept_privacy' => true,
            ])
            ->assertStatus(409)
            ->assertCookieMissing($this->sessionCookieName());

        // The refused redemption neither consumes the guest session nor the
        // invite, and opens no session for the existing account.
        $this->assertNull($guest['session']->fresh()->revoked_at);
        $this->assertSame(1, BrowserSession::query()->count());
        $this->assertSame(0, BrowserSession::query()->where('user_id', $existing->id)->count());
        $this->assertDatabaseHas('org_invites', ['token' => 'existing-guest-invite']);

        $existing->refresh();
        $this->assertSame($before['name'], $existing->name);
        $this->assertSame($before['brand'], $existing->getRawOriginal('brand'));
        $this->assertNull($existing->org_id);
        $this->assertSame($before['roles'], $existing->roles()->pluck('roles.id')->all());
    }

    public function test_bearer_identity_wins_over_a_session_cookie_during_org_invite_redeem(): void
    {
        $org = Org::factory()->create();
        $invite = OrgInvite::create([
            'email' => 'mixed@example.com',
            'org_id' => $org->id,
            'token' => 'mixed-org-identity',
            'expires_at' => now()->addDays(7),
        ]);

        $bearerUser = User::factory()->create(['brand' => Brand::B2B]);
        $cookieUser = User::factory()->create(['brand' => Brand::B2B]);
        $cookieSession = BrowserSessionFactory::forUser($cookieUser);

        // The mutation carries the cookie user's session (and CSRF token),
        // but the Bearer header is the guard's identity.
        $csrf = $this->csrfCredentials($cookieSession['plain']);
        $bearer = AuthTokenFactory::forUser($bearerUser);

        $response = $this->withHeader('Authorization', 'Bearer '.$bearer)
            ->withUnencryptedCookie($this->sessionCookieName(), $cookieSession['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ]);

        $response->assertOk();
        $response->assertCookieMissing($this->sessionCookieName());

        // The Bearer user got the membership; the cookie user's session was
        // neither rotated nor otherwise touched.
        $this->assertSame($org->id, $bearerUser->fresh()->org_id);
        $this->assertNotNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($cookieSession['plain'])),
        );
    }

    public function test_a_rejected_legacy_refresh_bearer_leaves_the_session_and_invite_untouched(): void
    {
        $org = Org::factory()->create();
        $invite = OrgInvite::create([
            'email' => 'refresh@example.com',
            'org_id' => $org->id,
            'token' => 'refresh-mixed',
            'expires_at' => now()->addDays(7),
        ]);

        $cookieUser = User::factory()->create(['brand' => Brand::B2B]);
        $cookieSession = BrowserSessionFactory::forUser($cookieUser);
        $csrf = $this->csrfCredentials($cookieSession['plain']);

        // The retired refresh pipeline row is unexpired but no longer a
        // Bearer credential; the request must not fall back to the cookie.
        $refresh = $cookieUser->createToken('refresh', [], now()->addDays(7));
        Auth::forgetGuards();

        $this->withHeader('Authorization', 'Bearer '.$refresh->plainTextToken)
            ->withUnencryptedCookie($this->sessionCookieName(), $cookieSession['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ])
            ->assertUnauthorized()
            ->assertCookieMissing($this->sessionCookieName());

        $this->assertNotNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($cookieSession['plain'])),
        );
        $this->assertDatabaseHas('org_invites', ['token' => 'refresh-mixed']);
    }

    public function test_a_cookie_authenticated_redeem_without_a_resolvable_session_rolls_back(): void
    {
        $org = Org::factory()->create();
        $invite = OrgInvite::create([
            'email' => 'gone@example.com',
            'org_id' => $org->id,
            'token' => 'gone-session',
            'expires_at' => now()->addDays(7),
        ]);
        $user = User::factory()->create(['brand' => Brand::B2B, 'org_id' => null]);

        // The guard already authenticated the user, but the presented cookie
        // no longer resolves to a live session.
        $this->actingAs($user, 'api');
        $staleCookie = 'stale-session-cookie';
        $csrf = $this->csrfCredentials($staleCookie);

        $this->withUnencryptedCookie($this->sessionCookieName(), $staleCookie)
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ])
            ->assertUnauthorized();

        $this->assertDatabaseHas('org_invites', ['token' => 'gone-session']);
        $this->assertNull($user->fresh()->org_id);
    }

    public function test_a_failed_rotation_rolls_the_org_switch_and_invite_consumption_back(): void
    {
        $org = Org::factory()->create();
        $invite = OrgInvite::create([
            'email' => 'lost@example.com',
            'org_id' => $org->id,
            'token' => 'rotation-lost',
            'expires_at' => now()->addDays(7),
        ]);
        $user = User::factory()->create(['brand' => Brand::B2B, 'org_id' => null]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // Simulate the lost race between resolving the cookie and the locked
        // re-read of the rotation: the row disappears right after the
        // `FOR UPDATE` select, so the take-over delete consumes nothing.
        $fired = false;
        DB::listen(function (QueryExecuted $query) use (&$fired, $session): void {
            if ($fired
                || ! str_contains($query->sql, 'from "browser_sessions"')
                || ! str_contains($query->sql, 'for update')) {
                return;
            }

            $fired = true;
            BrowserSession::query()
                ->whereKey(BrowserSessionService::hashSecret($session['plain']))
                ->delete();
        });

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ])
            ->assertUnauthorized();

        DB::getEventDispatcher()->forget(QueryExecuted::class);

        $this->assertTrue($fired, 'the rotation must have been the failed step');
        $this->assertDatabaseHas('org_invites', ['token' => 'rotation-lost']);
        $this->assertNull($user->fresh()->org_id);
        $this->assertNotNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($session['plain'])),
            'the aborted transaction restores the locked session row',
        );
    }

    public function test_cannot_use_expired_invite(): void
    {
        $org = Org::factory()->create();
        OrgInvite::create([
            'email' => 'toolate@example.com',
            'org_id' => $org->id,
            'token' => 'expired-redeem',
            'expires_at' => now()->subDay(),
        ]);

        $this->postJson('/api/org-invites/redeem', [
            'token' => 'expired-redeem',
            'name' => 'Too Late',
            'accept_privacy' => true,
        ])->assertStatus(404);
    }

    public function test_a_transient_guest_with_a_bearer_credential_cannot_redeem_an_org_invite(): void
    {
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'guest-bearer@example.com',
            'org_id' => $org->id,
            'token' => 'guest-bearer-org-invite',
            'expires_at' => now()->addDays(7),
        ]);

        $gallery = Gallery::factory()->create(['brand' => Brand::B2B, 'is_public' => false]);
        $galleryInvite = GalleryInvite::create([
            'gallery_id' => $gallery->id,
            'token' => 'guest-bearer-'.Str::uuid(),
        ]);
        $bearer = AuthTokenFactory::forGuest([
            'guest_id' => (string) Str::uuid(),
            'guest_name' => 'Gast',
            'guest_invite_id' => (string) $galleryInvite->id,
        ]);

        // A second, unrelated guest browser session proves the Bearer request
        // neither rotates nor revokes the presented cookie session.
        $guest = $this->guestBrowserSession();
        $csrf = $this->csrfCredentials($guest['plain']);

        $this->withHeader('Authorization', 'Bearer '.$bearer)
            ->withUnencryptedCookie($this->sessionCookieName(), $guest['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ])
            ->assertStatus(403)
            ->assertCookieMissing($this->sessionCookieName());

        $this->assertNull($guest['session']->fresh()->revoked_at);
        $this->assertDatabaseHas('org_invites', ['token' => 'guest-bearer-org-invite']);
        $this->assertDatabaseMissing('users', ['email' => 'guest-bearer@example.com']);
    }

    public function test_a_transient_guest_redeems_an_org_invite_anonymously_and_loses_its_guest_session(): void
    {
        $clientRole = Role::firstOrCreate(['name' => UserRole::CLIENT->value]);
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'guest-redeem@example.com',
            'org_id' => $org->id,
            'token' => 'guest-org-invite',
            'expires_at' => now()->addDays(7),
        ]);

        $guest = $this->guestBrowserSession();
        $csrf = $this->csrfCredentials($guest['plain']);

        $response = $this->withUnencryptedCookie($this->sessionCookieName(), $guest['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'name' => 'Gast Einlöser',
                'accept_privacy' => true,
            ]);

        $response->assertOk()->assertJsonPath('success', true);

        $newCookie = $response->getCookie($this->sessionCookieName(), false);
        $this->assertNotNull($newCookie);
        $this->assertNotSame($guest['plain'], $newCookie->getValue());

        // The guest session is consumed, not merely shadowed by the new cookie.
        $this->assertNotNull($guest['session']->fresh()->revoked_at);

        $user = User::where('email', 'guest-redeem@example.com')->first();
        $this->assertNotNull($user);
        $this->assertEquals('Gast Einlöser', $user->name);
        $this->assertEquals($org->id, $user->org_id);
        $this->assertTrue($user->roles->contains($clientRole));

        $successor = BrowserSession::query()
            ->find(BrowserSessionService::hashSecret((string) $newCookie->getValue()));
        $this->assertNotNull($successor);
        $this->assertSame($user->id, $successor->user_id);

        $this->assertDatabaseMissing('org_invites', ['token' => 'guest-org-invite']);
    }

    public function test_a_transient_guest_is_rejected_for_a_foreign_brand_org_invite_without_session_output(): void
    {
        $org = Org::factory()->create(['brand' => 'srp']);
        $invite = OrgInvite::create([
            'email' => 'foreign-guest@example.com',
            'org_id' => $org->id,
            'token' => 'foreign-brand-guest-invite',
            'expires_at' => now()->addDays(7),
        ]);

        $guest = $this->guestBrowserSession();
        $csrf = $this->csrfCredentials($guest['plain']);

        $this->withUnencryptedCookie($this->sessionCookieName(), $guest['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'name' => 'Gast Einlöser',
                'accept_privacy' => true,
            ])
            ->assertStatus(403)
            ->assertCookieMissing($this->sessionCookieName());

        // A rejected redemption neither consumes the guest session nor the
        // invite, and creates no user.
        $this->assertNull($guest['session']->fresh()->revoked_at);
        $this->assertDatabaseHas('org_invites', ['token' => 'foreign-brand-guest-invite']);
        $this->assertDatabaseMissing('users', ['email' => 'foreign-guest@example.com']);
    }

    public function test_a_lost_guest_session_race_rolls_the_org_join_back(): void
    {
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'guest-race@example.com',
            'org_id' => $org->id,
            'token' => 'guest-race-invite',
            'expires_at' => now()->addDays(7),
        ]);

        $guest = $this->guestBrowserSession();
        $csrf = $this->csrfCredentials($guest['plain']);

        // Simulate the lost race after the guest session was resolved: a
        // concurrent request (e.g. gallery-invite redemption) rotates it and
        // deletes the row before the atomic consume.
        $fired = false;
        DB::listen(function (QueryExecuted $query) use (&$fired, $guest): void {
            if ($fired
                || ! str_contains($query->sql, 'from "org_invites"')
                || ! str_contains($query->sql, 'for update')) {
                return;
            }

            $fired = true;
            BrowserSession::query()
                ->whereKey(BrowserSessionService::hashSecret($guest['plain']))
                ->delete();
        });

        $this->withUnencryptedCookie($this->sessionCookieName(), $guest['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'name' => 'Gast Einlöser',
                'accept_privacy' => true,
            ])
            ->assertUnauthorized();

        DB::getEventDispatcher()->forget(QueryExecuted::class);

        $this->assertTrue($fired, 'the guest session consume must have been the failed step');
        $this->assertDatabaseHas('org_invites', ['token' => 'guest-race-invite']);
        $this->assertDatabaseMissing('users', ['email' => 'guest-race@example.com']);
        $this->assertNotNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($guest['plain'])),
            'the aborted transaction restores the deleted guest session row',
        );
    }

    public function test_a_registered_user_still_redeems_with_its_own_session_rotation(): void
    {
        $org = Org::factory()->create(['brand' => Brand::B2B]);
        $invite = OrgInvite::create([
            'email' => 'registered@example.com',
            'org_id' => $org->id,
            'token' => 'registered-org-invite',
            'expires_at' => now()->addDays(7),
        ]);

        $user = User::factory()->create(['brand' => Brand::B2B, 'org_id' => null]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        $response = $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ]);

        $response->assertOk()->assertJsonPath('success', true);

        $newCookie = $response->getCookie($this->sessionCookieName(), false);
        $this->assertNotNull($newCookie);
        $this->assertNotSame($session['plain'], $newCookie->getValue());

        // Rotation consumes the presented id and the successor carries the
        // same account.
        $this->assertNull(
            BrowserSession::query()->find(BrowserSessionService::hashSecret($session['plain'])),
        );
        $successor = BrowserSession::query()
            ->find(BrowserSessionService::hashSecret((string) $newCookie->getValue()));
        $this->assertNotNull($successor);
        $this->assertSame($user->id, $successor->user_id);

        $this->assertEquals($org->id, $user->fresh()->org_id);
        $this->assertDatabaseMissing('org_invites', ['token' => 'registered-org-invite']);
    }

    /**
     * A live guest browser session backed by an active current-host gallery
     * invite, as the browser holds it after redeeming a gallery invite.
     *
     * @return array{plain: string, session: BrowserSession}
     */
    private function guestBrowserSession(string $guestName = 'Gast'): array
    {
        $gallery = Gallery::factory()->create(['brand' => Brand::B2B, 'is_public' => false]);
        $galleryInvite = GalleryInvite::create([
            'gallery_id' => $gallery->id,
            'token' => 'guest-'.Str::uuid(),
        ]);

        return BrowserSessionFactory::forGuest([
            'guest_id' => (string) Str::uuid(),
            'guest_name' => $guestName,
            'guest_invite_id' => $galleryInvite->id,
            'transient_galleries' => [$gallery->id],
        ]);
    }
}
