<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

/**
 * The `api` guard's credential priority (#486): a Bearer token is a machine
 * credential and wins; otherwise the opaque browser session cookie is the
 * browser's identity. A request field named `token` is data, never a
 * credential.
 */
class BrowserSessionAuthenticationTest extends TestCase
{
    use RefreshDatabase;

    public function test_the_browser_session_cookie_authenticates_the_api_guard(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);

        $service = app(BrowserSessionService::class);
        $this->assertNotNull($service->resolve($session['plain']), 'service resolves the cookie');
        $this->assertNotNull($service->user($service->resolve($session['plain'])), 'service resolves the actor');

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('id', $user->id);
    }

    public function test_an_explicit_bearer_token_keeps_precedence_over_the_session_cookie(): void
    {
        $cookieUser = User::factory()->create(['brand' => Brand::B2B]);
        $bearerUser = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($cookieUser);
        $bearer = AuthTokenFactory::forUser($bearerUser);

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->withHeader('Authorization', 'Bearer '.$bearer)
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('id', $bearerUser->id);
    }

    public function test_an_invalid_bearer_does_not_fall_back_to_the_session_cookie(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->withHeader('Authorization', 'Bearer not-a-credential')
            ->getJson('/api/auth/me')
            ->assertUnauthorized();
    }

    public function test_a_request_field_named_token_is_not_a_credential(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // The body names a token; without a session the redeem would hit the
        // anonymous branch and demand `name`.
        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/org-invites/redeem', ['token' => 'not-a-session'])
            ->assertStatus(422)
            ->assertJsonMissingPath('errors.name');
    }

    public function test_a_legacy_refresh_token_is_never_a_bearer_credential_but_a_pat_stays_valid(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);

        // A row from the removed refresh pipeline: unexpired and correctly
        // hashed, but named `refresh` and therefore retired at the cutover.
        $refresh = $user->createToken('refresh', [], now()->addDays(7));

        $this->withHeader('Authorization', 'Bearer '.$refresh->plainTextToken)
            ->getJson('/api/auth/me')
            ->assertUnauthorized();

        Auth::forgetGuards();

        // A machine/MCP PAT keeps working.
        $pat = AuthTokenFactory::forUser($user);

        $this->withHeader('Authorization', 'Bearer '.$pat)
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('id', $user->id);
    }

    public function test_a_revoked_session_cookie_is_rejected(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);

        app(BrowserSessionService::class)->revoke($session['session']);

        $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withCredentials()
            ->getJson('/api/auth/me')
            ->assertUnauthorized();
    }

    public function test_the_session_cookie_is_not_an_mcp_credential(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // Even a fully valid browser session plus CSRF token is not an MCP
        // bearer secret.
        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/mcp', ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertUnauthorized();
    }
}
