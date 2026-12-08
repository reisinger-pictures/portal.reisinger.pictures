<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\ActionDraft;
use App\Models\Coupon;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\GalleryInvite;
use App\Models\Location;
use App\Models\McpAccessToken;
use App\Models\Photo;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * Wave 1a catalogue basics: coupon, invite-rename, trash, draft-list and the
 * three additions to existing read permissions. Every tool is called over the
 * real JSON-RPC surface; a `status: ok` proves the dispatcher reached its
 * handler with the portal's own FormRequests, roles and brand middleware.
 */
final class McpWave1CatalogBasicsTest extends TestCase
{
    use RefreshDatabase;

    /** @var array<string, mixed> */
    private array $fixtures = [];

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
    }

    private function userWithRole(UserRole $role): User
    {
        $user = User::factory()->create(['brand' => 'rp']);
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

    private function fixture(string $key, callable $factory): mixed
    {
        return $this->fixtures[$key] ??= $factory();
    }

    private function gallery(): Gallery
    {
        return $this->fixture('gallery', fn (): Gallery => Gallery::factory()->create([
            'brand' => 'rp', 'name' => 'MCP W1 Galerie', 'is_public' => true,
        ]));
    }

    private function group(): GalleryGroup
    {
        return $this->fixture('group', fn (): GalleryGroup => GalleryGroup::factory()->create([
            'brand' => 'rp', 'name' => 'MCP W1 Gruppe',
        ]));
    }

    /** @return array<string, array{0: string, 1: string, 2: array<string, mixed>}> */
    public static function newPermissions(): array
    {
        return [
            'coupon.read' => ['coupon.read', 'coupon.list', []],
            'coupon.create' => ['coupon.create', 'coupon.create', []],
            'coupon.update' => ['coupon.update', 'coupon.update', []],
            'invite.update' => ['invite.update', 'invite.update', []],
            'trash.read' => ['trash.read', 'trash.list', []],
            'action.draft.read' => ['action.draft.read', 'action.draft.list', []],
        ];
    }

    public function test_coupon_write_tools_reach_their_handlers_without_sending_mail(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['coupon.create', 'coupon.update']);

        $created = $this->rpcTool($secret, 'coupon.create', [
            'code' => 'MCP-W1-CREATE', 'type' => 'fixed', 'value' => 1000,
            'scope_type' => 'global', 'active' => true,
        ]);
        $this->assertOkResult($created, 'coupon.create');
        $created->assertJsonPath('result.structuredContent.result.coupon.code', 'MCP-W1-CREATE');
        $couponId = (string) $created->json('result.structuredContent.result.coupon.id');
        $this->assertNotSame('', $couponId);
        $this->assertDatabaseHas('coupons', ['id' => $couponId, 'value' => 1000, 'scope_type' => 'global']);

        $forGallery = $this->rpcTool($secret, 'coupon.create_for_gallery', [
            'id' => $this->gallery()->id, 'code' => 'MCP-W1-GALLERY', 'type' => 'fixed', 'value' => 500,
        ], 2);
        $this->assertOkResult($forGallery, 'coupon.create_for_gallery');
        $this->assertDatabaseHas('coupons', [
            'code' => 'MCP-W1-GALLERY', 'scope_type' => 'gallery', 'scope_id' => $this->gallery()->id,
        ]);

        $forGroup = $this->rpcTool($secret, 'coupon.create_for_group', [
            'id' => $this->group()->id, 'code' => 'MCP-W1-GROUP', 'type' => 'photo_package',
            'package_quantity' => 3, 'package_price_cents' => 4500,
        ], 3);
        $this->assertOkResult($forGroup, 'coupon.create_for_group');
        $this->assertDatabaseHas('coupons', [
            'code' => 'MCP-W1-GROUP', 'scope_type' => 'meta_gallery', 'scope_id' => $this->group()->id,
            'package_quantity' => 3, 'package_price_cents' => 4500, 'value' => 0,
        ]);

        $updated = $this->rpcTool($secret, 'coupon.update', [
            'id' => $couponId, 'code' => 'MCP-W1-UPDATED', 'value' => 2000,
        ], 4);
        $this->assertOkResult($updated, 'coupon.update');
        $this->assertDatabaseHas('coupons', ['id' => $couponId, 'code' => 'MCP-W1-UPDATED', 'value' => 2000]);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_coupon_read_tools_reach_their_handlers(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['coupon.read']);
        $gallery = $this->gallery();
        $group = $this->group();

        Coupon::factory()->create([
            'brand' => 'rp', 'code' => 'MCP-W1-LIST', 'type' => 'fixed',
            'value' => 1200, 'scope_type' => 'global', 'active' => true,
        ]);
        Coupon::factory()->create([
            'brand' => 'rp', 'code' => 'MCP-W1-GALLERY', 'type' => 'fixed',
            'value' => 700, 'scope_type' => 'gallery', 'scope_id' => $gallery->id, 'active' => true,
        ]);
        Coupon::factory()->create([
            'brand' => 'rp', 'code' => 'MCP-W1-GROUP', 'type' => 'percentage',
            'value' => 10, 'scope_type' => 'meta_gallery', 'scope_id' => $group->id, 'active' => true,
        ]);
        Coupon::factory()->create([
            'brand' => 'rp', 'code' => 'MCP-W1-VALIDATE', 'type' => 'percentage',
            'value' => 10, 'scope_type' => 'gallery', 'scope_id' => $gallery->id, 'active' => true,
        ]);

        $list = $this->rpcTool($secret, 'coupon.list', ['per_page' => 5]);
        $this->assertOkResult($list, 'coupon.list');
        $this->assertContains(
            'MCP-W1-LIST',
            array_column((array) $list->json('result.structuredContent.result.data'), 'code'),
        );

        $forGallery = $this->rpcTool($secret, 'coupon.list_for_gallery', ['id' => $gallery->id], 2);
        $this->assertOkResult($forGallery, 'coupon.list_for_gallery');
        $this->assertContains(
            'MCP-W1-GALLERY',
            array_column((array) $forGallery->json('result.structuredContent.result.data'), 'code'),
        );

        $forGroup = $this->rpcTool($secret, 'coupon.list_for_group', ['id' => $group->id], 3);
        $this->assertOkResult($forGroup, 'coupon.list_for_group');
        $this->assertContains(
            'MCP-W1-GROUP',
            array_column((array) $forGroup->json('result.structuredContent.result.data'), 'code'),
        );

        $validate = $this->rpcTool($secret, 'coupon.validate', [
            'code' => 'MCP-W1-VALIDATE',
            'gallery_id' => [$gallery->id],
            'meta_gallery_id' => [$group->id],
        ], 4);
        $this->assertOkResult($validate, 'coupon.validate');
        $validate->assertJsonPath('result.structuredContent.result.valid', true)
            ->assertJsonPath('result.structuredContent.result.coupon.code', 'MCP-W1-VALIDATE');
    }

    public function test_remaining_catalog_basics_tools_reach_their_handlers(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [
            'invite.update', 'trash.read', 'action.draft.read',
            'gallery.read', 'search.read', 'photo.version.read',
        ]);
        $gallery = $this->gallery();
        $invite = GalleryInvite::create([
            'gallery_id' => $gallery->id, 'token' => Str::random(40),
            'name' => 'MCP W1 Alt', 'can_edit_metadata' => false,
        ]);
        $trashed = Coupon::factory()->create([
            'brand' => 'rp', 'code' => 'MCP-W1-TRASH', 'type' => 'fixed', 'value' => 300,
        ]);
        $trashed->deleteBy($owner);
        $draft = ActionDraft::create([
            'brand' => 'rp', 'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'MCP-W1-ORDER'],
            'status' => ActionDraft::STATUS_DRAFT, 'summary' => 'MCP W1 Entwurf',
            'created_by' => (string) $owner->getKey(),
        ]);
        Location::create([
            'type' => 'city', 'name' => 'MCPW1stadt', 'postal_code' => '4020',
            'state' => 'Oberösterreich', 'country' => 'Österreich', 'iso_country' => 'AT',
        ]);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id, 'user_id' => $owner->id]);

        $inviteUpdate = $this->rpcTool($secret, 'invite.update', [
            'id' => $invite->id, 'name' => 'MCP W1 Neu',
        ]);
        $this->assertOkResult($inviteUpdate, 'invite.update');
        $inviteUpdate->assertJsonPath('result.structuredContent.result.success', true);
        $this->assertDatabaseHas('gallery_invites', ['id' => $invite->id, 'name' => 'MCP W1 Neu']);

        $trashList = $this->rpcTool($secret, 'trash.list', ['domain' => 'coupon'], 2);
        $this->assertOkResult($trashList, 'trash.list');
        $this->assertContains(
            $trashed->id,
            array_column((array) $trashList->json('result.structuredContent.result.items'), 'id'),
        );

        $draftList = $this->rpcTool($secret, 'action.draft.list', [], 3);
        $this->assertOkResult($draftList, 'action.draft.list');
        $this->assertContains(
            $draft->id,
            array_column((array) $draftList->json('result.structuredContent.result.drafts'), 'id'),
        );

        $groupGet = $this->rpcTool($secret, 'gallery_group.get', ['id' => $this->group()->id], 4);
        $this->assertOkResult($groupGet, 'gallery_group.get');
        $groupGet->assertJsonPath('result.structuredContent.result.group.id', $this->group()->id);

        $locations = $this->rpcTool($secret, 'search.locations', [
            'q' => 'MCPW1stadt', 'type' => 'city',
        ], 5);
        $this->assertOkResult($locations, 'search.locations');
        $this->assertContains(
            'MCPW1stadt',
            array_column((array) $locations->json('result.structuredContent.result'), 'name'),
        );

        $context = $this->rpcTool($secret, 'photo.context', ['id' => $photo->id], 6);
        $this->assertOkResult($context, 'photo.context');
        $context->assertJsonPath('result.structuredContent.result.photo.id', $photo->id);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_foreign_brand_rows_are_not_reachable(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['coupon.update', 'invite.update']);
        $foreignCoupon = Coupon::factory()->create([
            'brand' => 'fremd', 'code' => 'MCP-W1-FOREIGN', 'type' => 'fixed', 'value' => 100,
        ]);
        $foreignGallery = Gallery::factory()->create(['brand' => 'fremd']);
        $foreignInvite = GalleryInvite::create([
            'gallery_id' => $foreignGallery->id, 'token' => Str::random(40),
            'name' => 'MCP W1 Fremd Alt', 'can_edit_metadata' => false,
        ]);

        $this->rpcTool($secret, 'coupon.update', [
            'id' => (string) $foreignCoupon->id, 'code' => 'MCP-W1-HIJACK',
        ])->assertJsonPath('result.isError', true);
        $this->assertDatabaseHas('coupons', ['id' => $foreignCoupon->id, 'code' => 'MCP-W1-FOREIGN']);

        $this->rpcTool($secret, 'invite.update', [
            'id' => $foreignInvite->id, 'name' => 'MCP W1 Fremd Neu',
        ], 2)->assertJsonPath('result.isError', true);
        $this->assertDatabaseHas('gallery_invites', [
            'id' => $foreignInvite->id, 'name' => 'MCP W1 Fremd Alt',
        ]);
    }

    #[DataProvider('newPermissions')]
    public function test_token_without_the_new_permission_is_denied(string $permission, string $tool, array $arguments): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    #[DataProvider('newPermissions')]
    public function test_user_without_the_capability_is_denied(string $permission, string $tool, array $arguments): void
    {
        $client = $this->userWithRole(UserRole::CLIENT);
        [$token, $secret] = $this->issue($client, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }
}
