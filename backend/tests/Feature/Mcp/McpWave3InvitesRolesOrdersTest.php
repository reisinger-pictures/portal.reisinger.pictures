<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\ProjectStatus;
use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\McpAccessToken;
use App\Models\MolliePaymentAttempt;
use App\Models\Order;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * Wave 3: invite listing, roles, user writes and self-scoped order status. All
 * tools go through the real JSON-RPC surface with the token owner pinned on
 * `auth:api`; the portal's own gates, FormRequests and brand scopes still decide
 * the outcome. `invite.list` deliberately returns the raw invite token as a
 * credential; `order.status` may persist a verified payment and is therefore
 * annotated as a write. No tool sends mail and no token is logged.
 */
final class McpWave3InvitesRolesOrdersTest extends TestCase
{
    use RefreshDatabase;

    /** Clearly fake credential sentinels — never real invite links. */
    private const INVITE_TOKEN = 'MCP-W3-FAKE-TOKEN';

    private const FOREIGN_INVITE_TOKEN = 'MCP-W3-FOREIGN-FAKE-TOKEN';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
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

    public function test_invite_list_serves_the_raw_token_only_for_a_managed_gallery(): void
    {
        $owner = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [, $secret] = $this->issue($owner, ['invite.read']);

        $gallery = Gallery::factory()->create(['brand' => 'rp', 'name' => 'MCP W3 Galerie']);
        $owner->galleries()->attach($gallery);
        GalleryInvite::create([
            'gallery_id' => $gallery->id, 'token' => self::INVITE_TOKEN,
            'name' => 'MCP W3 Einladung', 'can_edit_metadata' => false,
        ]);

        // The foreign gallery is assigned to the same photographer, so only
        // the brand guard may decide whether its credential-bearing list is
        // reachable.
        $foreignGallery = Gallery::factory()->create(['brand' => 'fremd', 'name' => 'MCP W3 Fremdgalerie']);
        $owner->galleries()->attach($foreignGallery);
        GalleryInvite::create([
            'gallery_id' => $foreignGallery->id, 'token' => self::FOREIGN_INVITE_TOKEN,
            'name' => 'MCP W3 Fremdeinladung', 'can_edit_metadata' => false,
        ]);

        $list = $this->rpcTool($secret, 'invite.list', ['id' => $gallery->id]);
        $this->assertOkResult($list, 'invite.list');
        $rows = (array) $list->json('result.structuredContent.result');
        $this->assertContains(self::INVITE_TOKEN, array_column($rows, 'token'));
        $this->assertContains('MCP W3 Einladung', array_column($rows, 'name'));
        $this->assertArrayNotHasKey('email', $rows[0] ?? []);
        $this->assertStringNotContainsString(self::FOREIGN_INVITE_TOKEN, (string) $list->getContent());

        $foreign = $this->rpcTool($secret, 'invite.list', ['id' => $foreignGallery->id], 2);
        $foreign->assertJsonPath('result.isError', true);
        $this->assertStringNotContainsString(self::FOREIGN_INVITE_TOKEN, (string) $foreign->getContent());

        $client = $this->userWithRole(UserRole::CLIENT);
        [$token, $clientSecret] = $this->issue($client, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => ['invite.read']])->save();
        $this->rpcTool($clientSecret, 'invite.list', ['id' => $gallery->id], 3)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_role_list_is_super_admin_only(): void
    {
        Role::firstOrCreate(['name' => UserRole::CLIENT->value]);
        Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['role.read']);

        $list = $this->rpcTool($secret, 'role.list', []);
        $this->assertOkResult($list, 'role.list');
        $names = array_column((array) $list->json('result.structuredContent.result'), 'name');
        $this->assertContains(UserRole::SUPER_ADMIN->value, $names);
        $this->assertContains(UserRole::CLIENT->value, $names);

        foreach ([UserRole::ADMIN, UserRole::CLIENT] as $role) {
            $user = $this->userWithRole($role);
            [$token, $lowerSecret] = $this->issue($user, ['search.read']);
            $token->forceFill(['scopes' => ['role.read']])->save();

            $this->rpcTool($lowerSecret, 'role.list', [], 2)
                ->assertJsonPath('error.code', -32601)
                ->assertJsonPath('error.message', 'Method not found');
        }

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_user_update_persists_role_and_flags_for_super_admin(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['user.update']);
        $target = $this->userWithRole(UserRole::CLIENT);
        $newRole = Role::firstOrCreate(['name' => UserRole::POWER_USER->value]);
        Role::firstOrCreate(['name' => UserRole::CLIENT->value]);

        $response = $this->rpcTool($secret, 'user.update', [
            'id' => $target->id,
            'role_ids' => [$newRole->id],
            'brand' => 'rp',
            'can_edit_metadata' => true,
            'flatrate_level' => 'web',
            'can_purchase_upgrades' => true,
        ]);
        $this->assertOkResult($response, 'user.update');
        $response->assertJsonPath('result.structuredContent.result.success', true);

        $target->refresh();
        $this->assertSame([UserRole::POWER_USER->value], $target->roles()->pluck('name')->all());
        $this->assertTrue((bool) $target->can_edit_metadata);
        $this->assertTrue((bool) $target->can_purchase_upgrades);
        $this->assertSame('web', $target->flatrate_level);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_admin_and_client_cannot_update_users(): void
    {
        $target = $this->userWithRole(UserRole::CLIENT);

        foreach ([UserRole::ADMIN, UserRole::CLIENT] as $role) {
            $user = $this->userWithRole($role);
            [$token, $secret] = $this->issue($user, ['search.read']);
            $token->forceFill(['scopes' => ['user.update']])->save();

            $this->rpcTool($secret, 'user.update', ['id' => $target->id], 2)
                ->assertJsonPath('error.code', -32601)
                ->assertJsonPath('error.message', 'Method not found');
        }

        $this->assertSame([UserRole::CLIENT->value], $target->roles()->pluck('name')->all());
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_user_update_cannot_cross_brand_boundaries(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['user.update']);
        $foreign = $this->userWithRole(UserRole::CLIENT, 'fremd');
        $clientRole = Role::firstOrCreate(['name' => UserRole::CLIENT->value]);

        $response = $this->rpcTool($secret, 'user.update', [
            'id' => $foreign->id, 'role_ids' => [$clientRole->id], 'brand' => 'rp',
        ]);
        $response->assertJsonPath('result.isError', true);

        $foreign->refresh();
        $this->assertSame('fremd', $foreign->getRawOriginal('brand'));
        $this->assertSame([UserRole::CLIENT->value], $foreign->roles()->pluck('name')->all());
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_order_status_is_self_scoped_and_paid_needs_no_mollie_credential(): void
    {
        config()->set(['services.mollie.key' => null]);
        $client = $this->userWithRole(UserRole::CLIENT);
        $other = $this->userWithRole(UserRole::CLIENT);
        [, $secret] = $this->issue($client, ['order.read']);

        $paid = Order::factory()->paid()->create([
            'user_id' => $client->id, 'brand' => 'rp', 'total_amount' => 12345,
        ]);
        $pending = Order::factory()->create([
            'user_id' => $client->id, 'brand' => 'rp', 'status' => 'pending',
        ]);
        $foreign = Order::factory()->create([
            'user_id' => $other->id, 'brand' => 'rp', 'status' => 'pending',
        ]);

        $paidResponse = $this->rpcTool($secret, 'order.status', ['id' => $paid->id]);
        $this->assertOkResult($paidResponse, 'order.status');
        $paidResponse->assertJsonPath('result.structuredContent.result.order_id', (string) $paid->id)
            ->assertJsonPath('result.structuredContent.result.status', 'paid')
            ->assertJsonPath('result.structuredContent.result.payment_status', null);
        $this->assertSame(0, MolliePaymentAttempt::query()->count());

        $pendingResponse = $this->rpcTool($secret, 'order.status', ['id' => $pending->id], 2);
        $this->assertOkResult($pendingResponse, 'order.status');
        $pendingResponse->assertJsonPath('result.structuredContent.result.status', 'pending')
            ->assertJsonPath('result.structuredContent.result.payment_status', null);

        $this->rpcTool($secret, 'order.status', ['id' => $foreign->id], 3)
            ->assertJsonPath('result.isError', true);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_order_workflow_project_tools_link_and_unlink_within_the_brand(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, ['order.management.update']);

        $order = Order::factory()->create(['brand' => 'rp']);
        $project = WorkflowItem::factory()->create([
            'brand' => 'rp',
            'owner_id' => $admin->id,
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => null,
        ]);
        $foreignProject = WorkflowItem::factory()->create([
            'brand' => 'srp',
            'owner_id' => $admin->id,
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => null,
        ]);

        $link = $this->rpcTool($secret, 'order.link_workflow_project', [
            'id' => $order->id, 'workflow_project_id' => $project->id,
        ]);
        $this->assertOkResult($link, 'order.link_workflow_project');
        $link->assertJsonPath('result.structuredContent.result.order.workflow_project_id', $project->getKey())
            ->assertJsonPath('result.structuredContent.result.order.workflow_project.name', $project->name);
        $this->assertSame($project->getKey(), $order->fresh()->workflow_project_id);

        $this->rpcTool($secret, 'order.link_workflow_project', [
            'id' => $order->id, 'workflow_project_id' => $foreignProject->id,
        ], 2)->assertJsonPath('result.isError', true);
        $this->assertSame($project->getKey(), $order->fresh()->workflow_project_id);

        $unlink = $this->rpcTool($secret, 'order.unlink_workflow_project', ['id' => $order->id], 3);
        $this->assertOkResult($unlink, 'order.unlink_workflow_project');
        $this->assertNull($order->fresh()->workflow_project_id);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{0: string, 1: array<string, mixed>}> */
    public static function newTools(): array
    {
        return [
            'invite.list' => ['invite.list', ['id' => 'test']],
            'role.list' => ['role.list', []],
            'user.update' => ['user.update', ['id' => 'test']],
            'order.status' => ['order.status', ['id' => 'test']],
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
    }

    /**
     * `order.read` carries capability `all`, which every eligible token owner
     * satisfies; like in wave 2 there is no lower-capability case for it.
     *
     * @return array<string, array{0: string, 1: string, 2: UserRole}>
     */
    public static function capabilityDenials(): array
    {
        return [
            'invite client' => ['invite.read', 'invite.list', UserRole::CLIENT],
            'role admin' => ['role.read', 'role.list', UserRole::ADMIN],
            'role client' => ['role.read', 'role.list', UserRole::CLIENT],
            'user admin' => ['user.update', 'user.update', UserRole::ADMIN],
            'user client' => ['user.update', 'user.update', UserRole::CLIENT],
        ];
    }

    #[DataProvider('capabilityDenials')]
    public function test_user_without_the_live_capability_is_denied(string $permission, string $tool, UserRole $role): void
    {
        $user = $this->userWithRole($role);
        [$token, $secret] = $this->issue($user, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $arguments = $tool === 'role.list' ? [] : ['id' => 'test'];
        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }
}
