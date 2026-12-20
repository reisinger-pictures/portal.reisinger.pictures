<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Mail\OrgInviteMail;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\Org;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

class ApiMutationSecurityTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Mail::fake();
    }

    public function test_a_public_mutation_rejects_a_cross_origin_json_request(): void
    {
        // `/api/auth/logout` is a surviving public POST, so it exercises the
        // same global mutation boundary the removed password login did.
        $this->withHeader('Origin', 'https://attacker.example')
            ->postJson('/api/auth/logout')
            ->assertForbidden();
    }

    public function test_a_public_mutation_rejects_a_cross_origin_form_submission(): void
    {
        $this->call(
            'POST',
            '/api/auth/logout',
            [],
            [],
            [],
            [
                'CONTENT_TYPE' => 'application/x-www-form-urlencoded',
                'HTTP_ORIGIN' => 'https://attacker.example',
                'HTTP_REFERER' => 'https://attacker.example/login',
            ],
            '',
        )->assertStatus(415);
    }

    public function test_cookie_authenticated_mutations_fail_closed_without_a_csrf_token(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->withHeader('Origin', rtrim((string) config('app.url'), '/'))
            ->postJson('/api/auth/logout')
            ->assertForbidden()
            ->assertJsonPath('error', 'CSRF token missing or invalid.');
    }

    public function test_same_origin_cookie_authenticated_mutation_accepts_the_signed_csrf_token(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/auth/logout')
            ->assertOk();
    }

    public function test_a_csrf_token_minted_for_another_session_is_rejected(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $first = BrowserSessionFactory::forUser($user);
        $second = BrowserSessionFactory::forUser($user);

        // Mint the token while the first session is presented, then send it
        // with the second: the signature is bound to the session hash.
        $csrf = $this->csrfCredentials($first['plain']);

        $this->withUnencryptedCookie($this->sessionCookieName(), $second['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/auth/logout')
            ->assertForbidden()
            ->assertJsonPath('error', 'CSRF token missing or invalid.');
    }

    public function test_the_rotated_session_response_keeps_the_next_mutation_csrf_valid(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $gallery = Gallery::factory()->create(['password_hash' => null]);
        $invite = GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'rotation-csrf']);

        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // Redeeming rotates the session: the response carries a new
        // `rp_session` cookie together with a regenerated XSRF token.
        $redeem = $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/invites/redeem', [
                'token' => $invite->token,
                'accept_privacy' => true,
            ]);

        $redeem->assertOk();

        $rotatedSessionCookie = $redeem->getCookie($this->sessionCookieName(), false);
        $rotatedCsrfCookie = $redeem->getCookie('XSRF-TOKEN', false);
        $this->assertNotNull($rotatedSessionCookie);
        $this->assertNotNull($rotatedCsrfCookie);

        $rotatedSession = (string) $rotatedSessionCookie->getValue();
        $rotatedCsrf = (string) $rotatedCsrfCookie->getValue();
        $this->assertNotSame($session['plain'], $rotatedSession);
        $this->assertNotSame($csrf['cookie'], $rotatedCsrf);

        // Taking the response cookies as the browser would, the very next
        // protected mutation must not be rejected.
        $this->withUnencryptedCookie($this->sessionCookieName(), $rotatedSession)
            ->withUnencryptedCookie('XSRF-TOKEN', $rotatedCsrf)
            ->withHeaders([
                'X-XSRF-TOKEN' => $rotatedCsrf,
                'Origin' => rtrim((string) config('app.url'), '/'),
            ])
            ->withCredentials()
            ->postJson('/api/auth/logout')
            ->assertOk();
    }

    public function test_a_body_less_mutation_passes_the_content_type_boundary(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // DELETE and the zero-payload POSTs carry no body at all; the JSON
        // boundary governs what a body may be, so it must not reject them. The
        // test client sends a form content type of its own for a POST, so it is
        // cleared here to model a client that sends none.
        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->post('/api/auth/logout', [], ['CONTENT_TYPE' => ''])
            ->assertOk();
    }

    public function test_a_body_without_a_content_type_is_still_rejected(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        $server = $this->transformHeadersToServerVars($csrf['headers']);
        $server['CONTENT_TYPE'] = '';

        $this->call(
            'POST',
            '/api/auth/logout',
            [],
            [$this->sessionCookieName() => $session['plain'], 'XSRF-TOKEN' => $csrf['cookie']],
            [],
            $server,
            'email=attacker-controlled@example.com',
        )
            ->assertStatus(415);
    }

    public function test_cross_origin_form_submission_cannot_create_or_send_an_org_invite(): void
    {
        $org = Org::factory()->create();
        $admin = User::factory()->create(['brand' => Brand::B2B]);
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));
        $session = BrowserSessionFactory::forUser($admin);

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->call(
                'POST',
                "/api/management/orgs/{$org->id}/invites",
                ['email' => 'attacker-controlled@example.com'],
                [],
                [],
                [
                    'CONTENT_TYPE' => 'application/x-www-form-urlencoded',
                    'HTTP_ORIGIN' => 'https://attacker.example',
                    'HTTP_REFERER' => 'https://attacker.example/invite',
                ],
                http_build_query(['email' => 'attacker-controlled@example.com']),
            )
            ->assertStatus(415);

        $this->assertDatabaseCount('org_invites', 0);
        Mail::assertNothingQueued();
        Mail::assertNotQueued(OrgInviteMail::class);
    }
}
