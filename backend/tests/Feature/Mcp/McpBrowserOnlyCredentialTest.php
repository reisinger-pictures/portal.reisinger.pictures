<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\McpAccessToken;
use App\Models\McpTokenReveal;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

/**
 * D-139: a Bearer credential may list and revoke MCP tokens, but minting,
 * updating and revealing the secret are browser-session-only. Otherwise a
 * leaked Bearer token could bootstrap an independent MCP credential that
 * survives its own revocation.
 */
final class McpBrowserOnlyCredentialTest extends TestCase
{
    use RefreshDatabase;

    private const REFUSAL = 'MCP-Zugangsdaten können nur in der Browser-Sitzung verwaltet werden. Bitte melde dich im Browser an.';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
    }

    private function userWithRole(string $role): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    /** @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, ['search.read'], $user);
    }

    public function test_a_bearer_credential_cannot_mint_update_or_reveal_an_mcp_token(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$token, $secret] = $this->issue($user);
        $hash = $token->token_hash;
        $scopes = $token->scopes;

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens', ['name' => 'Nachfolger', 'scopes' => ['search.read']])
            ->assertStatus(403)
            ->assertJsonPath('error', self::REFUSAL);

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->putJson('/api/mcp/tokens/'.$token->id, ['scopes' => ['notification.read']])
            ->assertStatus(403)
            ->assertJsonPath('error', self::REFUSAL);

        $reveal = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens/'.$token->id.'/secret')
            ->assertStatus(403)
            ->assertJsonPath('error', self::REFUSAL);
        $this->assertArrayNotHasKey('secret', (array) $reveal->json());
        $this->assertArrayNotHasKey('url', (array) $reveal->json());

        // Nothing was minted, changed or revealed.
        $this->assertSame(1, McpAccessToken::query()->count());
        $this->assertSame($hash, $token->fresh()->token_hash);
        $this->assertSame($scopes, $token->fresh()->scopes);
        $this->assertSame(0, McpTokenReveal::query()->count());
        $this->assertStringNotContainsString($secret, (string) $reveal->getContent());
    }

    public function test_a_bearer_credential_still_lists_revokes_and_reads_the_catalog(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$token] = $this->issue($user);

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/catalog')->assertOk()->assertJsonStructure(['permissions', 'ttl_days_max']);
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/tokens')->assertOk()->assertJsonPath('tokens.0.id', $token->id);
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->deleteJson('/api/mcp/tokens/'.$token->id)->assertOk()->assertJsonPath('revoked', true);
        $this->assertNotNull($token->fresh()->revoked_at);
    }

    public function test_a_browser_session_can_still_mint_update_and_reveal(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);
        $browser = $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials();

        $created = $browser->postJson('/api/mcp/tokens', ['name' => 'Browser', 'scopes' => ['search.read']])
            ->assertCreated();
        $id = (string) $created->json('token');

        $browser->putJson('/api/mcp/tokens/'.$id, ['scopes' => ['notification.read']])
            ->assertOk()
            ->assertJsonPath('scopes', ['notification.read']);

        $browser->postJson('/api/mcp/tokens/'.$id.'/secret')
            ->assertOk()
            ->assertJsonPath('token', $id);

        $this->assertSame(1, McpTokenReveal::query()->count());
    }

    public function test_any_authorization_header_fails_closed_even_with_a_browser_session(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // A valid Bearer is refused by BrowserSessionOnly with 403 (first
        // test); a malformed or invalid Bearer is already unauthenticated
        // (401) because `auth:api` runs first, and the browser cookie is
        // never consulted as a fallback.
        foreach (['Bearer', 'Bearer not-a-real-token'] as $header) {
            $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
                ->withHeaders($csrf['headers'] + ['Authorization' => $header])
                ->withCredentials()
                ->postJson('/api/mcp/tokens', ['name' => 'Nachfolger', 'scopes' => ['search.read']])
                ->assertStatus(401);

            $this->assertSame(0, McpAccessToken::query()->count());
            $this->assertSame(0, McpTokenReveal::query()->count());
        }
    }
}
