<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

/** D-139 / contract §2 and §4: protocol handshake and dispatcher enforcement. */
final class McpJsonRpcTest extends TestCase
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

    /** @param list<string> $scopes @return array{0: \App\Models\McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }

    public function test_initialize_notification_list_and_discover_handshake(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read', 'notification.read']);

        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertOk()
            ->assertJsonPath('result.protocolVersion', '2025-11-25')
            ->assertJsonPath('result.capabilities.tools.listChanged', false)
            ->assertJsonPath('result.serverInfo.name', 'portal-reisinger-pictures')
            ->assertJsonStructure(['result' => ['instructions']]);

        $this->postJson('/api/mcp/'.$secret, ['jsonrpc' => '2.0', 'method' => 'notifications/initialized'])
            ->assertNoContent(202);

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        $this->assertContains('search.query', $names);
        $this->assertNotContains('contract.get', $names);

        $discover = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 3, 'method' => 'server/discover',
            'params' => ['_meta' => ['io.modelcontextprotocol/protocolVersion' => '2026-07-28']],
        ], [
            'MCP-Protocol-Version' => '2026-07-28',
            'Mcp-Method' => 'server/discover',
        ])->assertOk();
        $discover->assertJsonMissingPath('result.protocolVersion')
            ->assertJsonMissingPath('result.serverInfo')
            ->assertJsonPath('result.supportedVersions', ['2026-07-28', '2025-11-25'])
            ->assertJsonPath('result._meta', [
                'io.modelcontextprotocol/protocolVersion' => '2026-07-28',
                'io.modelcontextprotocol/serverInfo' => [
                    'name' => 'portal-reisinger-pictures', 'version' => '1.0.0',
                ],
            ])
            ->assertJsonPath('result.resultType', 'complete')
            ->assertJsonPath('result.ttlMs', 60000)
            ->assertJsonPath('result.cacheScope', 'private');
    }

    public function test_modern_tools_list_and_tools_call_use_valid_cache_metadata(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read']);

        $list = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
            'params' => ['_meta' => ['io.modelcontextprotocol/protocolVersion' => '2026-07-28']],
        ], [
            'MCP-Protocol-Version' => '2026-07-28',
            'Mcp-Method' => 'tools/list',
        ])->assertOk();
        $list->assertJsonPath('result.resultType', 'complete')
            ->assertJsonPath('result.ttlMs', 60000)
            ->assertJsonPath('result.cacheScope', 'private');

        $call = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call',
            'params' => [
                '_meta' => ['io.modelcontextprotocol/protocolVersion' => '2026-07-28'],
                'name' => 'search.query',
                'arguments' => ['q' => 'something'],
            ],
        ], [
            'MCP-Protocol-Version' => '2026-07-28',
            'Mcp-Method' => 'tools/call',
        ])->assertOk();
        $call->assertJsonPath('result.resultType', 'complete')
            ->assertJsonMissingPath('result.ttlMs')
            ->assertJsonMissingPath('result.cacheScope');
        $this->assertIsArray($call->json('result.content'));
    }

    public function test_modern_requests_reject_mismatched_protocol_or_method_headers(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read']);

        $body = [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
            'params' => ['_meta' => ['io.modelcontextprotocol/protocolVersion' => '2026-07-28']],
        ];

        $this->postJson('/api/mcp/'.$secret, $body, [
            'MCP-Protocol-Version' => '2025-11-25',
            'Mcp-Method' => 'tools/list',
        ])->assertStatus(400)->assertJsonPath('error.code', -32020);

        $this->postJson('/api/mcp/'.$secret, $body, [
            'MCP-Protocol-Version' => '2026-07-28',
            'Mcp-Method' => 'tools/call',
        ])->assertStatus(400)->assertJsonPath('error.code', -32020);
    }

    public function test_modern_protocol_header_requires_matching_body_metadata(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read']);
        $endpoint = '/api/mcp/'.$secret;
        $modernHeaders = ['MCP-Protocol-Version' => '2026-07-28', 'Mcp-Method' => 'tools/list'];

        $this->postJson($endpoint, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
            'params' => ['_meta' => ['io.modelcontextprotocol/protocolVersion' => '2025-11-25']],
        ], $modernHeaders)->assertStatus(400)->assertJsonPath('error.code', -32020);

        $this->postJson($endpoint, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/list',
        ], $modernHeaders)->assertStatus(400)->assertJsonPath('error.code', -32020);

        // The top-level body fallback is checked with the same symmetry.
        $this->postJson($endpoint, [
            'jsonrpc' => '2.0', 'id' => 3, 'method' => 'tools/list',
            '_meta' => ['io.modelcontextprotocol/protocolVersion' => '2025-11-25'],
        ], $modernHeaders)->assertStatus(400)->assertJsonPath('error.code', -32020);

        // Neither side claims the modern version: the legacy request is unchanged.
        $this->postJson($endpoint, [
            'jsonrpc' => '2.0', 'id' => 4, 'method' => 'tools/list',
            'params' => ['_meta' => ['io.modelcontextprotocol/protocolVersion' => '2025-11-25']],
        ], [
            'MCP-Protocol-Version' => '2025-11-25',
            'Mcp-Method' => 'tools/list',
        ])->assertOk()->assertJsonMissingPath('result.resultType');
    }

    public function test_parameterless_tool_advertises_an_empty_json_schema_object(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['notification.read']);

        $response = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk();

        $byName = array_column($response->json('result.tools'), null, 'name');
        $this->assertSame([], $byName['notification.preferences_get']['inputSchema']['properties']);
        // Decoded JSON cannot distinguish `{}` from `[]`; assert the wire form.
        $this->assertStringContainsString('"properties":{}', $response->getContent());
    }

    public function test_bearer_header_without_path_segment_works_and_is_not_cached_between_requests(): void
    {
        $first = $this->userWithRole(UserRole::CLIENT->value);
        [, $firstSecret] = $this->issue($first, ['search.read']);
        $second = $this->userWithRole(UserRole::ADMIN->value);
        [, $secondSecret] = $this->issue($second, ['user.read']);

        $this->postJson('/api/mcp', ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'], [
            'Authorization' => 'Bearer '.$firstSecret,
        ])->assertOk();

        $names = array_column($this->postJson('/api/mcp', [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/list',
        ], ['Authorization' => 'Bearer '.$secondSecret])->assertOk()->json('result.tools'), 'name');
        $this->assertContains('user.list_managed', $names);
        $this->assertNotContains('search.query', $names);
    }

    /**
     * MANDATORY regression (D-139 §4.5): a filtered tools/list is not evidence.
     * The tool is called directly and must be denied at the dispatcher.
     */
    public function test_direct_tools_call_outside_token_scopes_is_denied(): void
    {
        $user = $this->userWithRole(UserRole::ADMIN->value);
        [, $secret] = $this->issue($user, ['search.read']);

        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call',
            'params' => ['name' => 'contract.get', 'arguments' => ['id' => 1]],
        ])->assertOk()
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    public function test_unknown_tool_and_invalid_arguments_use_the_jsonrpc_envelope(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read']);

        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call',
            'params' => ['name' => 'does.not.exist', 'arguments' => []],
        ])->assertOk()->assertJsonPath('error.code', -32601);

        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/call',
            'params' => ['name' => 'search.query', 'arguments' => []],
        ])->assertOk()->assertJsonPath('error.code', -32602);
    }

    public function test_browser_cookie_never_becomes_an_mcp_credential(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        // A fully valid browser session (plus CSRF token) still is not an
        // MCP bearer secret.
        $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->postJson('/api/mcp', ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertUnauthorized();
    }

    public function test_tool_execution_errors_are_is_error_results_not_jsonrpc_errors(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [, $secret] = $this->issue($user, ['search.read']);

        $response = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 4, 'method' => 'tools/call',
            'params' => ['name' => 'search.query', 'arguments' => ['limit' => 'abc']],
        ])->assertOk();

        $response->assertJsonPath('error.code', -32602);

        $executed = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 5, 'method' => 'tools/call',
            'params' => ['name' => 'search.query', 'arguments' => ['q' => 'something']],
        ])->assertOk();
        $executed->assertJsonMissingPath('error');
        $this->assertIsArray($executed->json('result.content'));
    }
}
