<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Log;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/** D-139 / contract §3 and §7: token lifecycle, self-service and audit. */
final class McpAccessTokenLifecycleTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // Focused MCP tests must not need Meilisearch or Mailpit.
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
    }

    private function userWithRole(string $role): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes, ?string $brand = null, ?int $ttlDays = null): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', $ttlDays, $scopes, $user, $brand);
    }

    public function test_secret_is_shown_once_and_only_its_hash_is_stored(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);

        $created = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens', [
                'name' => 'Assistent',
                'scopes' => ['search.read', 'notification.read'],
                'ttl_days' => 7,
            ])->assertCreated();

        $secret = $created->json('url');
        $this->assertIsString($secret);
        $this->assertStringContainsString('/api/mcp/', $secret);
        $plain = basename(parse_url($secret, PHP_URL_PATH) ?? '');
        $this->assertNotSame('', $plain);
        $this->assertSame('Assistent', $created->json('name'));
        $this->assertNotEmpty($created->json('expires_at'));

        $row = McpAccessToken::query()->firstOrFail();
        $this->assertSame(hash('sha256', $plain), $row->token_hash);
        $this->assertStringNotContainsString($plain, json_encode($row->toArray(), JSON_THROW_ON_ERROR));
        $this->assertDatabaseMissing('mcp_access_tokens', ['token_hash' => $plain]);

        $list = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/tokens')
            ->assertOk()
            ->assertJsonPath('tokens.0.id', $row->id)
            ->assertJsonMissingPath('tokens.0.token_hash');
        $this->assertStringNotContainsString($plain, (string) $list->getContent());
    }

    public function test_revocation_and_expiry_take_effect_immediately(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$row, $secret] = $this->issue($user, ['search.read']);

        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertOk();

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->deleteJson('/api/mcp/tokens/'.$row->id)
            ->assertOk()
            ->assertJsonPath('revoked', true);

        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 2, 'method' => 'initialize'])
            ->assertUnauthorized();

        // Revoke is idempotent and self-scoped: a foreign id is a 404.
        $other = $this->userWithRole(UserRole::CLIENT->value);
        $foreignApiToken = AuthTokenFactory::forUser($other);
        $this->withHeader('Authorization', 'Bearer '.$foreignApiToken)
            ->deleteJson('/api/mcp/tokens/'.$row->id)
            ->assertNotFound();
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->deleteJson('/api/mcp/tokens/'.$row->id)
            ->assertOk();

        [$expired, $expiredSecret] = $this->issue($user, ['search.read']);
        $expired->forceFill(['expires_at' => now()->subMinute()])->save();
        $this->postJson('/api/mcp/'.$expiredSecret, ['jsonrpc' => '2.0', 'id' => 3, 'method' => 'initialize'])
            ->assertUnauthorized();
    }

    public function test_role_ceiling_cannot_be_exceeded_at_creation_or_at_call_time(): void
    {
        $client = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($client);

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens', ['name' => 'Zu viel', 'scopes' => ['contract.read']])
            ->assertStatus(422)
            ->assertJsonValidationErrors('scopes');

        $photographer = $this->userWithRole(UserRole::PHOTOGRAPHER->value);
        [$token, $secret] = $this->issue($photographer, ['gallery.read']);

        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call',
            'params' => ['name' => 'gallery.list_managed', 'arguments' => []],
        ])->assertOk()->assertJsonPath('result.structuredContent.status', 'ok');

        // A live role change must revoke the capability without reissuing the token.
        $photographer->roles()->detach();
        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call',
            'params' => ['name' => 'gallery.list_managed', 'arguments' => []],
        ])->assertOk()->assertJsonPath('error.code', -32601);
    }

    public function test_brand_binding_is_checked_on_every_request(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read'], 'fremd');

        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertUnauthorized();
    }

    public function test_catalog_is_the_intersection_of_role_ceiling_and_definitions(): void
    {
        $client = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($client);

        $response = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/catalog')
            ->assertOk();

        $ids = array_column($response->json('permissions'), 'id');
        $this->assertContains('search.read', $ids);
        $this->assertContains('notification.read', $ids);
        $this->assertNotContains('contract.read', $ids);
        $this->assertNotContains('ea.entry.update', $ids);
        foreach ($response->json('permissions') as $permission) {
            foreach ($permission['tools'] as $tool) {
                $this->assertArrayHasKey('readOnlyHint', $tool['annotations']);
                $this->assertArrayHasKey('destructiveHint', $tool['annotations']);
                $this->assertArrayHasKey('openWorldHint', $tool['annotations']);
            }
        }
    }

    public function test_audit_entry_contains_no_secret_no_raw_arguments_and_no_pii(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [$token, $secret] = $this->issue($user, ['search.read']);
        Log::spy();

        $rpc = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 7, 'method' => 'tools/call',
            'params' => ['name' => 'search.query', 'arguments' => [
                'q' => 'geheim@example.test', 'limit' => 5,
            ]],
        ])->assertOk();
        $rpc->assertJsonPath('result.structuredContent.tool', 'search.query');

        Log::shouldHaveReceived('info')
            ->atLeast()
            ->once()
            ->withArgs(function (string $channel, array $entry) use ($token, $secret, $user): bool {
                $json = json_encode($entry, JSON_THROW_ON_ERROR);

                return $channel === 'mcp.tool_call'
                    && $entry['token_id'] === $token->id
                    && $entry['user_id'] === $user->id
                    && $entry['tool'] === 'search.query'
                    && $entry['permission'] === 'search.read'
                    && in_array($entry['status'], ['ok', 'error'], true)
                    && $entry['argument_keys'] === ['limit']
                    && ! str_contains($json, $secret)
                    && ! str_contains($json, 'geheim@example.test');
            });
    }
}
