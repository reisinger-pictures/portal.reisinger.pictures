<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\McpAccessToken;
use App\Models\McpToolCall;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/** D-139 follow-ups: IP allowlist, token updates, telemetry, fail2ban, usage. */
final class McpAccessControlTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
        app(McpBruteForceGuard::class)->clear('2001:db8::1');
        app(McpBruteForceGuard::class)->clear('192.0.2.10');
    }

    private function userWithRole(string $role): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes, ?array $ranges = null): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user, null, $ranges);
    }

    public function test_update_can_add_and_remove_scopes_only_inside_the_live_ceiling(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$token] = $this->issue($user, ['search.read']);

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->putJson('/api/mcp/tokens/'.$token->id, [
                'name' => 'Neuer Name',
                'scopes' => ['notification.read', 'notification.opt_in.write'],
                'allowed_ip_ranges' => ['192.0.2.0/24'],
            ])->assertOk()
            ->assertJsonPath('name', 'Neuer Name')
            ->assertJsonPath('scopes', ['notification.read', 'notification.opt_in.write'])
            ->assertJsonPath('allowed_ip_ranges', ['192.0.2.0/24']);

        $this->assertSame(
            ['notification.read', 'notification.opt_in.write'],
            $token->fresh()->scopes,
        );

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->putJson('/api/mcp/tokens/'.$token->id, ['scopes' => ['contract.read']])
            ->assertStatus(422)
            ->assertJsonValidationErrors('scopes');

        $foreign = AuthTokenFactory::forUser($this->userWithRole(UserRole::CLIENT->value));
        $this->withHeader('Authorization', 'Bearer '.$foreign)
            ->putJson('/api/mcp/tokens/'.$token->id, ['scopes' => ['search.read']])
            ->assertNotFound();
    }

    public function test_empty_allowlist_is_unrestricted_and_a_foreign_ip_is_denied(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $open] = $this->issue($user, ['search.read'], []);
        [, $narrow] = $this->issue($user, ['search.read'], ['192.0.2.0/24']);

        $this->postJson('/api/mcp/'.$open, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertOk();
        $this->postJson('/api/mcp/'.$narrow, ['jsonrpc' => '2.0', 'id' => 2, 'method' => 'initialize'])
            ->assertUnauthorized();
    }

    public function test_ipv6_cidr_allows_a_matching_egress_address(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read'], ['2001:db8::/32']);

        $this->withServerVariables(['REMOTE_ADDR' => '2001:db8::1'])
            ->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertOk();

        $this->withServerVariables(['REMOTE_ADDR' => '2001:db9::1'])
            ->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 2, 'method' => 'initialize'])
            ->assertUnauthorized();
    }

    public function test_malformed_ip_range_is_a_422_field_error(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);

        foreach (['999.1.1.1/33', '192.168.0.0/999', 'nicht-eine-ip', '2001:db8::/129'] as $range) {
            $this->withHeader('Authorization', 'Bearer '.$apiToken)
                ->postJson('/api/mcp/tokens', [
                    'name' => 'Zu weit',
                    'scopes' => ['search.read'],
                    'allowed_ip_ranges' => [$range],
                ])->assertStatus(422)->assertJsonValidationErrors('allowed_ip_ranges');
        }
    }

    public function test_usage_telemetry_and_one_audit_row_per_tool_call(): void
    {
        $user = $this->userWithRole(UserRole::ADMIN->value);
        [$token, $secret] = $this->issue($user, ['search.read']);

        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])->assertOk();
        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call',
            'params' => ['name' => 'contract.get', 'arguments' => ['id' => 1]],
        ])->assertOk()->assertJsonPath('error.code', -32601);

        $fresh = $token->fresh();
        $this->assertSame(2, (int) $fresh->usage_count);
        $this->assertSame('contract.get', $fresh->last_tool);
        $this->assertSame('127.0.0.1', $fresh->last_used_ip);
        $this->assertNotNull($fresh->last_used_at);

        $this->assertSame(1, McpToolCall::query()->count());
        $call = McpToolCall::query()->firstOrFail();
        $this->assertSame($token->id, $call->token_id);
        $this->assertSame('contract.get', $call->tool);
        $this->assertSame('denied', $call->status);
        $this->assertSame('127.0.0.1', $call->ip_address);
    }

    public function test_contract_tools_are_hidden_from_a_plain_admin_and_kept_for_super_admins(): void
    {
        $tools = [
            'contract.get', 'contract.templates.list', 'contract.create_draft',
            'contract.update_draft', 'contract.draft.append', 'contract.draft.patch',
            'contract.open',
        ];
        BrandRegistry::set(Brand::B2B);
        $contract = Contract::factory()->draft()->create(['brand' => Brand::B2B]);

        $admin = $this->userWithRole(UserRole::ADMIN->value);
        [$token, $secret] = $this->issue($admin, ['search.read']);
        // Opt in explicitly so the denial proves the live capability, not a
        // missing scope on the token.
        $token->forceFill(['scopes' => ['contract.read']])->save();

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        foreach ($tools as $tool) {
            $this->assertNotContains($tool, $names, $tool.' listed for admin');
        }

        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call',
            'params' => ['name' => 'contract.get', 'arguments' => ['id' => $contract->id]],
        ])->assertOk()
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');

        $superAdmin = $this->userWithRole(UserRole::SUPER_ADMIN->value);
        [, $superSecret] = $this->issue($superAdmin, [
            'contract.read', 'contract.create', 'contract.update', 'contract.open',
        ]);
        $superNames = array_column($this->postJson('/api/mcp/'.$superSecret, [
            'jsonrpc' => '2.0', 'id' => 3, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        foreach ($tools as $tool) {
            $this->assertContains($tool, $superNames, $tool.' missing for super admin');
        }

        $this->postJson('/api/mcp/'.$superSecret, [
            'jsonrpc' => '2.0', 'id' => 4, 'method' => 'tools/call',
            'params' => ['name' => 'contract.get', 'arguments' => ['id' => $contract->id]],
        ])->assertOk()
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.result.contract.id', $contract->id);
    }

    public function test_invalid_guesses_are_blocked_without_touching_the_token(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [$token, $secret] = $this->issue($user, ['search.read']);

        // `max_failures` is the tolerated guess count: the ninth miss still
        // answers 401, the tenth reaches the limit and is the first 429.
        for ($i = 0; $i < 9; $i++) {
            $this->postJson('/api/mcp/'.$secret.str_repeat('x', $i + 1), [
                'jsonrpc' => '2.0', 'id' => $i, 'method' => 'initialize',
            ])->assertUnauthorized();
        }

        $this->postJson('/api/mcp/'.$secret.str_repeat('x', 10), [
            'jsonrpc' => '2.0', 'id' => 11, 'method' => 'initialize',
        ])->assertStatus(429);

        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 12, 'method' => 'initialize',
        ])->assertStatus(429);

        $this->assertNull($token->fresh()->revoked_at);
    }

    public function test_token_payload_exposes_only_the_masked_source_ip(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read']);
        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertOk();

        $apiToken = AuthTokenFactory::forUser($user);
        $response = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/tokens')->assertOk();

        $response->assertJsonPath('tokens.0.last_used_ip_masked', '127.0.0.*')
            ->assertJsonMissingPath('tokens.0.last_used_ip');
        $this->assertStringNotContainsString('127.0.0.1', (string) $response->getContent());
    }

    public function test_super_admin_can_read_aggregated_usage_without_raw_ips(): void
    {
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN->value);
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [$token, $secret] = $this->issue($user, ['search.read']);
        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call',
            'params' => ['name' => 'contract.get', 'arguments' => ['id' => 1]],
        ])->assertOk();

        $apiToken = AuthTokenFactory::forUser($admin);
        $response = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?days=7')
            ->assertOk();

        $response->assertJsonPath('days', 7)
            ->assertJsonPath('totals.calls', 1)
            ->assertJsonPath('totals.denied', 1)
            ->assertJsonPath('per_tool.0.tool', 'contract.get')
            ->assertJsonPath('rows.0.user_id', $user->id)
            ->assertJsonPath('rows.0.user_email', $user->email)
            ->assertJsonPath('rows.0.token_id', $token->id)
            ->assertJsonPath('rows.0.token_name', 'Testzugang')
            ->assertJsonPath('rows.0.usage_count', 1)
            ->assertJsonPath('rows.0.top_tool', 'contract.get')
            ->assertJsonStructure(['per_user', 'per_token', 'daily', 'rows'])
            ->assertJsonMissingPath('rows.0.ip_address');
        $this->assertStringNotContainsString('127.0.0.1', (string) $response->getContent());
        $this->assertStringNotContainsString($secret, (string) $response->getContent());

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/management/mcp/usage?days=999')
            ->assertStatus(422);
    }
}
