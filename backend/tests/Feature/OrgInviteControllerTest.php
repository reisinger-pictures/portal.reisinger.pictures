<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Mail\OrgInviteMail;
use App\Models\BrowserSession;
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
}
