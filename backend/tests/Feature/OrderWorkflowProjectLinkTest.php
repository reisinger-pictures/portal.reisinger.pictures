<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Enums\UserRole;
use App\Models\Order;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * PB-15 (Issue #420): an order may link to the commercial board project
 * (`workflow_items` with project track) of the same brand, and only there.
 * Cross-brand, unknown, photo-only and soft-deleted projects answer with
 * one German 422 so the endpoint leaks no existence across brands; the
 * customer-facing order payload never carries the linkage.
 */
final class OrderWorkflowProjectLinkTest extends TestCase
{
    use RefreshDatabase;

    private const REJECTION = 'Das angegebene Board-Projekt existiert nicht oder gehört zu einer anderen Marke.';

    private function adminWithToken(): array
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));

        return [$admin, AuthTokenFactory::forUser($admin)];
    }

    private function boardProject(User $owner, array $overrides = []): WorkflowItem
    {
        return WorkflowItem::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'owner_id' => $owner->getKey(),
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => null,
            'name' => 'Verbundenes Projekt',
        ], $overrides));
    }

    public function test_admin_links_and_unlinks_a_same_brand_board_project(): void
    {
        [$admin, $token] = $this->adminWithToken();
        $order = Order::factory()->create(['brand' => Brand::B2B, 'status' => 'invoice_created']);
        $project = $this->boardProject($admin);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => $project->getKey(),
            ])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('order.workflow_project_id', $project->getKey())
            ->assertJsonPath('order.workflow_project.id', $project->getKey())
            ->assertJsonPath('order.workflow_project.name', 'Verbundenes Projekt');

        $this->assertSame(
            $project->getKey(),
            Order::query()->findOrFail($order->id)->workflow_project_id,
        );

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => null,
            ])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('order.workflow_project_id', null)
            ->assertJsonPath('order.workflow_project', null);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }

    public function test_unlinked_order_defaults_to_null_in_the_admin_list(): void
    {
        [, $token] = $this->adminWithToken();
        Order::factory()->create(['brand' => Brand::B2B]);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->getJson('/api/management/orders')
            ->assertOk()
            ->assertJsonPath('0.workflow_project_id', null)
            ->assertJsonPath('0.workflow_project', null);
    }

    public function test_cross_brand_board_project_is_rejected_with_german_422(): void
    {
        [$admin, $token] = $this->adminWithToken();
        $order = Order::factory()->create(['brand' => Brand::B2B]);
        $foreign = $this->boardProject($admin, ['brand' => 'srp']);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => $foreign->getKey(),
            ])
            ->assertStatus(422)
            ->assertJsonPath('error', self::REJECTION);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }

    public function test_unknown_board_project_is_rejected_with_the_same_german_422(): void
    {
        [, $token] = $this->adminWithToken();
        $order = Order::factory()->create(['brand' => Brand::B2B]);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => (string) Str::uuid(),
            ])
            ->assertStatus(422)
            ->assertJsonPath('error', self::REJECTION);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }

    public function test_photo_only_board_item_is_not_a_linkable_project(): void
    {
        [$admin, $token] = $this->adminWithToken();
        $order = Order::factory()->create(['brand' => Brand::B2B]);
        $photoOnly = $this->boardProject($admin, [
            'project_status' => null,
            'photo_status' => PhotoJobStatus::CULLING->value,
        ]);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => $photoOnly->getKey(),
            ])
            ->assertStatus(422)
            ->assertJsonPath('error', self::REJECTION);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }

    public function test_soft_deleted_board_project_is_rejected_with_the_same_german_422(): void
    {
        [$admin, $token] = $this->adminWithToken();
        $order = Order::factory()->create(['brand' => Brand::B2B]);
        $project = $this->boardProject($admin);
        $project->deleteBy($admin);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => $project->getKey(),
            ])
            ->assertStatus(422)
            ->assertJsonPath('error', self::REJECTION);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }

    public function test_brand_bound_admin_cannot_reach_a_foreign_brand_order(): void
    {
        [, $token] = $this->adminWithToken();
        $foreignOrder = Order::factory()->create(['brand' => 'srp']);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$foreignOrder->id}/workflow-project", [
                'workflow_project_id' => null,
            ])
            ->assertNotFound();
    }

    public function test_reserved_null_brand_actor_is_denied(): void
    {
        $actor = User::factory()->create(['brand' => null]);
        $actor->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));
        $order = Order::factory()->create(['brand' => Brand::B2B]);

        // The guard rejects the reserved actor in Sanctum mode, the
        // controller repeats the denial for the legacy driver; both are a
        // denial (mirrors ReservedNullBrandTrustBoundaryTest).
        $expected = config('auth.migration.driver') === 'sanctum' ? 401 : 403;

        $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($actor)])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => null,
            ])
            ->assertStatus($expected);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }

    public function test_customer_order_payload_never_carries_the_board_linkage(): void
    {
        [$admin] = $this->adminWithToken();
        $customer = User::factory()->create(['brand' => Brand::B2B]);
        $order = Order::factory()->create(['user_id' => $customer->getKey(), 'brand' => Brand::B2B]);
        $project = $this->boardProject($admin);
        $order->update(['workflow_project_id' => $project->getKey()]);

        $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($customer)])
            ->getJson('/api/orders')
            ->assertOk()
            ->assertJsonPath('0.id', $order->id)
            ->assertJsonMissingPath('0.workflow_project_id')
            ->assertJsonMissingPath('0.workflow_project');
    }

    public function test_regular_user_cannot_link_a_board_project(): void
    {
        $user = User::factory()->create();
        $token = AuthTokenFactory::forUser($user);
        $order = Order::factory()->create(['brand' => Brand::B2B]);

        $this->withHeaders(['Authorization' => "Bearer {$token}"])
            ->putJson("/api/management/orders/{$order->id}/workflow-project", [
                'workflow_project_id' => null,
            ])
            ->assertStatus(403);

        $this->assertNull(Order::query()->findOrFail($order->id)->workflow_project_id);
    }
}
