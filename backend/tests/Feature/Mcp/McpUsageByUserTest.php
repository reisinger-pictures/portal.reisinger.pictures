<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Http\Middleware\BrandContextMiddleware;
use App\Models\McpAccessToken;
use App\Models\McpToolCall;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/** Issue #328: brand-bounded, per-user evaluation of the MCP audit rows. */
final class McpUsageByUserTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
    }

    private function userWithRole(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    private function tokenFor(User $user, string $name, string $brand): McpAccessToken
    {
        [$token] = app(McpAccessTokenService::class)->issue($name, null, ['search.read'], $user, $brand);

        return $token;
    }

    /** @param array<string, mixed> $overrides */
    private function recordCall(User $user, ?McpAccessToken $token, ?string $brand, string $tool, array $overrides = []): McpToolCall
    {
        return McpToolCall::query()->create(array_merge([
            'user_id' => $user->id,
            'token_id' => $token?->id,
            'brand' => $brand,
            'tool' => $tool,
            'permission' => 'search.read',
            'status' => McpToolCall::STATUS_OK,
            'ip_address' => '192.0.2.99',
            'user_agent' => 'mcp-client/1.0 secret-user-agent',
            'created_at' => now(),
        ], $overrides));
    }

    public function test_only_a_super_admin_can_read_usage(): void
    {
        foreach ([UserRole::CLIENT, UserRole::PHOTOGRAPHER, UserRole::ADMIN, UserRole::ACCOUNTING] as $role) {
            $user = $this->userWithRole($role);
            $this->withHeader('Authorization', 'Bearer '.AuthTokenFactory::forUser($user))
                ->getJson('/api/management/mcp/usage')
                ->assertForbidden();
        }

        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->withHeader('Authorization', 'Bearer '.AuthTokenFactory::forUser($admin))
            ->getJson('/api/management/mcp/usage')
            ->assertOk();
    }

    public function test_foreign_brand_calls_are_absent_from_every_aggregate(): void
    {
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $apiToken = AuthTokenFactory::forUser($admin);
        $ownUser = $this->userWithRole(UserRole::CLIENT);
        $ownToken = $this->tokenFor($ownUser, 'Eigener Zugang', 'rp');
        $this->recordCall($ownUser, $ownToken, 'rp', 'search.query');

        $foreignUser = $this->userWithRole(UserRole::CLIENT, 'fremd');
        $foreignToken = $this->tokenFor($foreignUser, 'Fremder Zugang', 'fremd');
        $this->recordCall($foreignUser, $foreignToken, 'fremd', 'gallery.get', [
            'status' => McpToolCall::STATUS_DENIED,
        ]);
        // A legacy row without a brand must not widen the current brand either.
        $this->recordCall($foreignUser, null, null, 'trash.restore');

        $response = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?days=30')
            ->assertOk();

        $response->assertJsonPath('totals.calls', 1)
            ->assertJsonPath('totals.denied', 0)
            ->assertJsonPath('totals.unique_users', 1)
            ->assertJsonPath('per_tool.0.tool', 'search.query')
            ->assertJsonPath('per_user.0.user_id', $ownUser->id)
            ->assertJsonPath('per_token.0.token_id', $ownToken->id)
            ->assertJsonPath('rows.0.user_id', $ownUser->id)
            ->assertJsonPath('rows.0.token_name', 'Eigener Zugang')
            ->assertJsonPath('rows.0.top_tool', 'search.query');
        $this->assertCount(1, $response->json('per_user'));
        $this->assertCount(1, $response->json('rows'));

        $json = (string) $response->getContent();
        $this->assertStringNotContainsString($foreignUser->email, $json);
        $this->assertStringNotContainsString('Fremder Zugang', $json);
        $this->assertStringNotContainsString('gallery.get', $json);
        $this->assertStringNotContainsString('trash.restore', $json);
        $this->assertStringNotContainsString('192.0.2.99', $json);
        $this->assertStringNotContainsString('secret-user-agent', $json);

        // The same audit table read from the other brand sees only its own row.
        $this->withoutMiddleware(BrandContextMiddleware::class);
        BrandRegistry::set(new BrandConfig('fremd', 'Fremd', 'rp', 'Fremd Portal', null, null));
        $foreignAdmin = $this->userWithRole(UserRole::SUPER_ADMIN, 'fremd');
        $foreignResponse = $this->withHeader('Authorization', 'Bearer '.AuthTokenFactory::forUser($foreignAdmin))
            ->getJson('/api/management/mcp/usage?days=30')
            ->assertOk();

        $foreignResponse->assertJsonPath('totals.calls', 1)
            ->assertJsonPath('totals.denied', 1)
            ->assertJsonPath('per_tool.0.tool', 'gallery.get')
            ->assertJsonPath('rows.0.user_id', $foreignUser->id);
        $this->assertStringNotContainsString($ownUser->email, (string) $foreignResponse->getContent());
        $this->assertStringNotContainsString('search.query', (string) $foreignResponse->getContent());
    }

    public function test_user_filter_narrows_all_aggregates_but_keeps_the_user_overview(): void
    {
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $apiToken = AuthTokenFactory::forUser($admin);
        $alice = $this->userWithRole(UserRole::CLIENT);
        $bob = $this->userWithRole(UserRole::CLIENT);
        $aliceToken = $this->tokenFor($alice, 'Alice Zugang', 'rp');
        $bobToken = $this->tokenFor($bob, 'Bob Zugang', 'rp');
        $this->recordCall($alice, $aliceToken, 'rp', 'search.query');
        $this->recordCall($alice, $aliceToken, 'rp', 'search.query', ['status' => McpToolCall::STATUS_DENIED]);
        $this->recordCall($alice, null, 'rp', 'search.query');
        $this->recordCall($bob, $bobToken, 'rp', 'gallery.get');

        $response = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?days=30&user_id='.$alice->id)
            ->assertOk();

        $response->assertJsonPath('user_id', $alice->id)
            ->assertJsonPath('totals.calls', 3)
            ->assertJsonPath('totals.unique_users', 1)
            ->assertJsonPath('per_tool.0.tool', 'search.query')
            ->assertJsonPath('per_token.0.token_id', $aliceToken->id)
            ->assertJsonPath('daily.0.calls', 3);
        // One token group plus one tokenless group for the same user.
        $this->assertCount(2, $response->json('rows'));
        $this->assertCount(2, $response->json('per_user'), 'per_user remains the filter picker overview');
        foreach ($response->json('rows') as $row) {
            $this->assertSame($alice->id, $row['user_id']);
            $this->assertSame('search.query', $row['top_tool']);
        }
        foreach ($response->json('per_token') as $token) {
            $this->assertContains($token['token_id'], [null, $aliceToken->id]);
        }

        // Only the overview still names Bob; the filtered sections do not.
        $filteredJson = json_encode([
            $response->json('totals'),
            $response->json('per_token'),
            $response->json('per_tool'),
            $response->json('daily'),
            $response->json('rows'),
        ], JSON_THROW_ON_ERROR);
        $this->assertStringNotContainsString($bob->email, $filteredJson);
        $this->assertStringNotContainsString('Bob Zugang', $filteredJson);
        $this->assertStringNotContainsString('gallery.get', $filteredJson);
        $this->assertStringNotContainsString('192.0.2.99', $filteredJson);
    }

    public function test_invalid_user_id_is_rejected(): void
    {
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $apiToken = AuthTokenFactory::forUser($admin);

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?user_id=not-a-uuid')
            ->assertStatus(422)
            ->assertJsonValidationErrors('user_id');

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?user_id=00000000-0000-4000-8000-000000000000')
            ->assertStatus(422)
            ->assertJsonValidationErrors('user_id');

        // A real user of another brand is not a valid filter value either.
        $foreign = $this->userWithRole(UserRole::CLIENT, 'fremd');
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?user_id='.$foreign->id)
            ->assertStatus(422)
            ->assertJsonValidationErrors('user_id');
    }
}
