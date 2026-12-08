<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Customer;
use App\Models\GalleryGroup;
use App\Models\McpAccessToken;
use App\Models\Org;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionClass;
use Tests\TestCase;

/**
 * Wave 4a: organization and customer records. All tools go through the real
 * JSON-RPC surface with the token owner pinned on `auth:api`, so the portal's
 * own controllers, role gates and brand scopes decide the outcome. Hard
 * deletes, invite/collective-invoice mail paths and identity-document
 * transport are deliberately absent; no tool sends mail.
 */
final class McpWave4OrganizationsCustomersTest extends TestCase
{
    use RefreshDatabase;

    /** Clearly fake records — no real names, addresses or email addresses. */
    private const ORG_NAME = 'MCP W4_test_organisation';

    private const CUSTOMER_NAME = 'MCP W4_test_kunde';

    private const CUSTOMER_EMAIL = 'mcp-w4@example.invalid';

    private const FOREIGN_ORG_NAME = 'MCP W4_fremde_organisation';

    private const FOREIGN_CUSTOMER_NAME = 'MCP W4_fremder_kunde';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set([
            'scout.driver' => 'collection',
            'mail.default' => 'array',
            // The test transaction stays open while the inner route runs; the
            // durable customer search outbox must write to the same database.
            'queue.connections.database.connection' => config('database.default'),
        ]);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
        Mail::fake();
    }

    private function userWithRole(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments, int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    private function assertOkResult(TestResponse $response, string $tool): void
    {
        $response->assertJsonMissingPath('error')
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.tool', $tool)
            ->assertJsonPath('result.structuredContent.status', 'ok');
    }

    public function test_org_tools_reach_their_handlers_and_persist_the_changes(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, ['org.read', 'org.create', 'org.update', 'org.sync']);

        $created = $this->rpcTool($secret, 'org.create', [
            'name' => self::ORG_NAME,
            'domain' => 'mcp-w4.example.invalid',
            'invoice_frequency' => 'immediate',
            'shared_flatrate_cents' => 1234,
        ]);
        $this->assertOkResult($created, 'org.create');
        $created->assertJsonPath('result.structuredContent.result.success', true);
        $orgId = (string) $created->json('result.structuredContent.result.org.id');
        $this->assertNotSame('', $orgId);
        $this->assertDatabaseHas('orgs', [
            'id' => $orgId, 'name' => self::ORG_NAME, 'brand' => 'rp',
            'shared_flatrate_cents' => 1234,
        ]);

        $list = $this->rpcTool($secret, 'org.list', [], 2);
        $this->assertOkResult($list, 'org.list');
        $this->assertContains($orgId, array_column((array) $list->json('result.structuredContent.result'), 'id'));

        $get = $this->rpcTool($secret, 'org.get', ['id' => $orgId], 3);
        $this->assertOkResult($get, 'org.get');
        $get->assertJsonPath('result.structuredContent.result.id', $orgId);

        $updated = $this->rpcTool($secret, 'org.update', [
            'id' => $orgId, 'name' => self::ORG_NAME.'_geaendert',
            'invoice_frequency' => 'monthly', 'shared_flatrate_cents' => 2345,
        ], 4);
        $this->assertOkResult($updated, 'org.update');
        $updated->assertJsonPath('result.structuredContent.result.org.name', self::ORG_NAME.'_geaendert');
        $this->assertDatabaseHas('orgs', [
            'id' => $orgId, 'name' => self::ORG_NAME.'_geaendert',
            'invoice_frequency' => 'monthly', 'shared_flatrate_cents' => 2345,
        ]);

        $member = $this->userWithRole(UserRole::CLIENT);
        $syncUsers = $this->rpcTool($secret, 'org.sync_users', [
            'id' => $orgId, 'user_ids' => json_encode([$member->id], JSON_THROW_ON_ERROR),
        ], 5);
        $this->assertOkResult($syncUsers, 'org.sync_users');
        $syncUsers->assertJsonPath('result.structuredContent.result.success', true);
        $this->assertSame($orgId, (string) $member->fresh()->org_id);

        $group = GalleryGroup::factory()->create(['brand' => 'rp', 'name' => 'MCP W4_gruppe']);
        $syncGroups = $this->rpcTool($secret, 'org.sync_groups', [
            'id' => $orgId, 'group_ids' => json_encode([$group->id], JSON_THROW_ON_ERROR),
        ], 6);
        $this->assertOkResult($syncGroups, 'org.sync_groups');
        $syncGroups->assertJsonPath('result.structuredContent.result.success', true);
        $this->assertContains($group->id, Org::findOrFail($orgId)->galleryGroups()->pluck('id')->all());

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_customer_tools_reach_their_handlers_and_persist_the_changes(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.read', 'customer.create', 'customer.update']);

        $created = $this->rpcTool($secret, 'customer.create', [
            'name' => self::CUSTOMER_NAME,
            'company' => 'MCP W4_testfirma',
            'email' => self::CUSTOMER_EMAIL,
            'city' => 'Musterstadt',
        ]);
        $this->assertOkResult($created, 'customer.create');
        $created->assertJsonPath('result.structuredContent.result.success', true);
        $customerId = (string) $created->json('result.structuredContent.result.customer.id');
        $this->assertNotSame('', $customerId);
        $this->assertDatabaseHas('customers', [
            'id' => $customerId, 'name' => self::CUSTOMER_NAME,
            'email' => self::CUSTOMER_EMAIL, 'brand' => 'rp',
        ]);

        $list = $this->rpcTool($secret, 'customer.list', [], 2);
        $this->assertOkResult($list, 'customer.list');
        $this->assertContains($customerId, array_column((array) $list->json('result.structuredContent.result'), 'id'));

        $updated = $this->rpcTool($secret, 'customer.update', [
            'id' => $customerId, 'name' => self::CUSTOMER_NAME.'_geaendert',
            'city' => 'Musterstadt Neu',
        ], 3);
        $this->assertOkResult($updated, 'customer.update');
        $updated->assertJsonPath('result.structuredContent.result.customer.name', self::CUSTOMER_NAME.'_geaendert');
        $this->assertDatabaseHas('customers', [
            'id' => $customerId, 'name' => self::CUSTOMER_NAME.'_geaendert', 'city' => 'Musterstadt Neu',
        ]);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_organizations_of_a_foreign_brand_are_neither_listable_nor_writable(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, ['org.read', 'org.create', 'org.update', 'org.sync']);

        $own = Org::factory()->create(['brand' => 'rp', 'name' => self::ORG_NAME]);
        $foreign = Org::factory()->create(['brand' => 'fremd', 'name' => self::FOREIGN_ORG_NAME]);

        $list = $this->rpcTool($secret, 'org.list', []);
        $this->assertOkResult($list, 'org.list');
        $this->assertContains($own->id, array_column((array) $list->json('result.structuredContent.result'), 'id'));
        $this->assertNotContains($foreign->id, array_column((array) $list->json('result.structuredContent.result'), 'id'));
        $this->assertStringNotContainsString(self::FOREIGN_ORG_NAME, (string) $list->getContent());

        $this->rpcTool($secret, 'org.get', ['id' => $foreign->id], 2)
            ->assertJsonPath('result.isError', true);
        $this->rpcTool($secret, 'org.update', [
            'id' => $foreign->id, 'name' => 'MCP W4_ueberschreiben',
            'invoice_frequency' => 'immediate',
        ], 3)->assertJsonPath('result.isError', true);
        $this->rpcTool($secret, 'org.sync_users', [
            'id' => $foreign->id, 'user_ids' => json_encode([], JSON_THROW_ON_ERROR),
        ], 4)->assertJsonPath('result.isError', true);
        $this->rpcTool($secret, 'org.sync_groups', [
            'id' => $foreign->id, 'group_ids' => json_encode([], JSON_THROW_ON_ERROR),
        ], 5)->assertJsonPath('result.isError', true);

        $foreign->refresh();
        $this->assertSame(self::FOREIGN_ORG_NAME, $foreign->name);
        $this->assertSame('fremd', (string) $foreign->brand);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_customers_of_a_foreign_brand_are_neither_listable_nor_writable(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.read', 'customer.create', 'customer.update']);

        $own = Customer::factory()->create(['brand' => 'rp', 'name' => self::CUSTOMER_NAME]);
        $foreign = Customer::factory()->create(['brand' => 'fremd', 'name' => self::FOREIGN_CUSTOMER_NAME]);

        $list = $this->rpcTool($secret, 'customer.list', []);
        $this->assertOkResult($list, 'customer.list');
        $this->assertContains($own->id, array_column((array) $list->json('result.structuredContent.result'), 'id'));
        $this->assertNotContains($foreign->id, array_column((array) $list->json('result.structuredContent.result'), 'id'));
        $this->assertStringNotContainsString(self::FOREIGN_CUSTOMER_NAME, (string) $list->getContent());

        $this->rpcTool($secret, 'customer.update', [
            'id' => $foreign->id, 'name' => 'MCP W4_ueberschreiben',
        ], 2)->assertJsonPath('result.isError', true);

        $foreign->refresh();
        $this->assertSame(self::FOREIGN_CUSTOMER_NAME, $foreign->name);
        $this->assertSame('fremd', (string) $foreign->brand);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{0: string, 1: array<string, mixed>}> */
    public static function newTools(): array
    {
        return [
            'org.list' => ['org.list', []],
            'org.get' => ['org.get', ['id' => 'test']],
            'org.create' => ['org.create', ['name' => 'test', 'invoice_frequency' => 'test']],
            'org.update' => ['org.update', ['id' => 'test', 'name' => 'test', 'invoice_frequency' => 'test']],
            'org.sync_users' => ['org.sync_users', ['id' => 'test']],
            'org.sync_groups' => ['org.sync_groups', ['id' => 'test']],
            'customer.list' => ['customer.list', []],
            'customer.create' => ['customer.create', ['name' => 'test']],
            'customer.update' => ['customer.update', ['id' => 'test']],
        ];
    }

    #[DataProvider('newTools')]
    public function test_token_without_the_permission_is_denied(string $tool, array $arguments): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{0: string, 1: string, 2: UserRole}> */
    public static function capabilityDenials(): array
    {
        return [
            'org list client' => ['org.read', 'org.list', UserRole::CLIENT],
            'org get client' => ['org.read', 'org.get', UserRole::CLIENT],
            'org create client' => ['org.create', 'org.create', UserRole::CLIENT],
            'org update client' => ['org.update', 'org.update', UserRole::CLIENT],
            'org sync users client' => ['org.sync', 'org.sync_users', UserRole::CLIENT],
            'org sync groups client' => ['org.sync', 'org.sync_groups', UserRole::CLIENT],
            'customer list admin' => ['customer.read', 'customer.list', UserRole::ADMIN],
            'customer list client' => ['customer.read', 'customer.list', UserRole::CLIENT],
            'customer create admin' => ['customer.create', 'customer.create', UserRole::ADMIN],
            'customer create client' => ['customer.create', 'customer.create', UserRole::CLIENT],
            'customer update admin' => ['customer.update', 'customer.update', UserRole::ADMIN],
            'customer update client' => ['customer.update', 'customer.update', UserRole::CLIENT],
        ];
    }

    #[DataProvider('capabilityDenials')]
    public function test_user_without_the_live_capability_is_denied(string $permission, string $tool, UserRole $role): void
    {
        $user = $this->userWithRole($role);
        [$token, $secret] = $this->issue($user, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $arguments = self::newTools()[$tool][1];
        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_excluded_delete_and_mail_tools_do_not_exist(): void
    {
        $registry = app(McpToolRegistry::class);
        $excluded = [
            'org.delete', 'customer.delete',
            'org.invite.create', 'org.invites', 'org.collective_invoice.create',
        ];

        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = $this->issue($owner, ['search.read']);
        // Even a forced scope cannot make an excluded tool callable.
        $token->forceFill(['scopes' => $excluded])->save();

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        foreach ($excluded as $tool) {
            $this->assertNotContains($tool, $names);
            $this->assertNull($registry->resolve($tool));
            $this->rpcTool($secret, $tool, [], 2)
                ->assertJsonPath('error.code', -32601)
                ->assertJsonPath('error.message', 'Method not found');
        }

        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        $this->assertIsArray($tools);
        foreach ($tools as $definitions) {
            foreach ($definitions as $definition) {
                $uri = (string) $definition['handler']['uri'];
                if (! str_starts_with($uri, '/api/management/orgs') && ! str_starts_with($uri, '/api/management/customers')) {
                    continue;
                }
                $this->assertNotSame('DELETE', (string) $definition['handler']['verb'], $definition['name'].' reaches a hard delete');
                foreach (['/invites', '/send'] as $needle) {
                    $this->assertStringNotContainsString($needle, $uri, $definition['name'].' reaches '.$needle);
                }
                // The collective invoice generates a document without any mail
                // dispatch; only that exact tool may reach it.
                if (str_contains($uri, '/collective-invoice')) {
                    $this->assertSame('org.collective_invoice', $definition['name'], $definition['name'].' reaches the collective invoice');
                }
                // Wave 5/5b deliberately add exactly the two identity-document
                // transports (download and upload); no other tool may reach it.
                if (str_contains($uri, '/identity-document')) {
                    $this->assertContains(
                        $definition['name'],
                        ['customer.identity_document_download', 'customer.identity_document_upload'],
                        $definition['name'].' reaches an identity document',
                    );
                }
            }
        }

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }
}
