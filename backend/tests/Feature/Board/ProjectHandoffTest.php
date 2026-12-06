<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ProjectHandoffTest extends TestCase
{
    use RefreshDatabase;

    private function createSuperAdmin(): User
    {
        $user = User::factory()->create(['brand' => null]);
        $role = Role::firstOrCreate(['name' => 'super_admin']);
        $user->roles()->attach($role);

        return $user;
    }

    private function createAdmin(): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B->value]);
        $role = Role::firstOrCreate(['name' => 'admin']);
        $user->roles()->attach($role);

        return $user;
    }

    private function createPhotographer(): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B->value]);
        $role = Role::firstOrCreate(['name' => 'photographer']);
        $user->roles()->attach($role);

        return $user;
    }

    private function authHeaders(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];
    }

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_super_admin_handoff_activates_photo_track_on_the_same_item(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $headers = $this->authHeaders($superAdmin);
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'client_name' => 'Testkunde',
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/workflow/projects/{$item->id}/handoff");

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.title', $item->title);
        $response->assertJsonPath('photo_job.status', PhotoJobStatus::initial()->value);
        $response->assertJsonPath('photo_job.owner.id', $superAdmin->id);
        $response->assertJsonPath('photo_job.id', $item->id);
        $response->assertJsonPath('photo_job.other_track_status', ProjectStatus::BEAUFTRAGT->value);

        $this->assertDatabaseCount('workflow_items', 1);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'brand' => Brand::B2B->value,
            'client_name' => 'Testkunde',
            'photo_status' => PhotoJobStatus::initial()->value,
        ]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'photo',
            'item_id' => $item->id,
            'from_status' => null,
            'to_status' => PhotoJobStatus::initial()->value,
            'user_id' => $superAdmin->id,
        ]);
    }

    public function test_handoff_normalizes_existing_positions_and_appends_densely(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $existing = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'photo_status' => PhotoJobStatus::initial()->value,
            'photo_position' => 4,
        ]);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $superAdmin->id]);

        $response = $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$project->id}/handoff");

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.position', 1);
        $this->assertDatabaseHas('workflow_items', ['id' => $existing->id, 'photo_position' => 0]);
        $this->assertSame(
            [0, 1],
            WorkflowItem::query()
                ->where('brand', Brand::B2B->value)
                ->where('photo_status', PhotoJobStatus::initial()->value)
                ->orderBy('photo_position')
                ->pluck('photo_position')
                ->map(static fn ($position): int => (int) $position)
                ->all(),
        );
    }

    public function test_handoff_keeps_both_track_columns_dense_for_a_two_track_item(): void
    {
        $superAdmin = $this->createSuperAdmin();

        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => null,
            'photo_status' => PhotoJobStatus::initial()->value,
            'photo_position' => 0,
        ]);
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'project_position' => 0,
        ]);
        $handoff = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'project_position' => 1,
        ]);
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'project_position' => 2,
        ]);

        $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$handoff->id}/handoff")
            ->assertStatus(201);

        $positions = static fn (string $statusColumn, string $positionColumn): array => WorkflowItem::query()
            ->where('brand', Brand::B2B->value)
            ->where('owner_id', $superAdmin->id)
            ->whereNotNull($statusColumn)
            ->orderBy($positionColumn)
            ->pluck($positionColumn)
            ->map(static fn ($position): int => (int) $position)
            ->all();

        $this->assertSame([0, 1], $positions('photo_status', 'photo_position'));
        $this->assertSame([0, 1, 2], $positions('project_status', 'project_position'));
        // The handoff reindexes only the photo track: the item's project
        // position is untouched even though it is now visible in both boards.
        $this->assertDatabaseHas('workflow_items', [
            'id' => $handoff->id,
            'project_position' => 1,
        ]);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $handoff->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => PhotoJobStatus::initial()->value,
        ]);
    }

    public function test_handoff_does_not_renumber_another_owner_s_photo_jobs(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $otherOwner = User::factory()->create(['brand' => Brand::B2B->value]);
        $otherJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherOwner->id,
            'assignee_id' => $superAdmin->id,
            'photo_status' => 'importiert',
            'photo_position' => 7,
        ]);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $superAdmin->id]);

        $response = $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$project->id}/handoff");

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.position', 0);
        $this->assertDatabaseHas('workflow_items', ['id' => $otherJob->id, 'photo_position' => 7]);
    }

    public function test_handoff_does_not_change_project_status(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $project = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
        ]);

        $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$project->id}/handoff")
            ->assertStatus(201);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
        ]);
    }

    public function test_second_handoff_returns_422(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'photo_status' => 'importiert',
        ]);

        $response = $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$item->id}/handoff");

        $response->assertStatus(422);
        $this->assertSame('already_handed_off', $response->json('message'));
        $this->assertDatabaseCount('workflow_items', 1);
    }

    public function test_handoff_rejects_a_completed_project(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
        ]);

        $response = $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$item->id}/handoff");

        $response->assertStatus(422);
        $this->assertSame('photo_track_disabled', $response->json('message'));
        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'photo_status' => null]);
    }

    public function test_admin_cannot_handoff(): void
    {
        $admin = $this->createAdmin();
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $this->withHeaders($this->authHeaders($admin))
            ->postJson("/api/management/workflow/projects/{$project->id}/handoff")
            ->assertStatus(403);
    }

    public function test_photographer_cannot_handoff(): void
    {
        $photographer = $this->createPhotographer();
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B]);

        $this->withHeaders($this->authHeaders($photographer))
            ->postJson("/api/management/workflow/projects/{$project->id}/handoff")
            ->assertStatus(403);
    }

    public function test_handoff_respects_brand_isolation(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $otherBrandItem = WorkflowItem::factory()->create(['brand' => 'othr']);

        $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$otherBrandItem->id}/handoff")
            ->assertStatus(404);

        $this->assertDatabaseHas('workflow_items', ['id' => $otherBrandItem->id, 'photo_status' => null]);
    }

    public function test_handoff_rejects_a_null_brand_item(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = WorkflowItem::factory()->create(['brand' => null]);

        $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson("/api/management/workflow/projects/{$item->id}/handoff")
            ->assertStatus(404);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'photo_status' => null]);
    }

    public function test_unauthenticated_gets_401_on_handoff(): void
    {
        $id = (string) Str::uuid();

        $this->postJson("/api/management/workflow/projects/{$id}/handoff")->assertStatus(401);
    }
}
