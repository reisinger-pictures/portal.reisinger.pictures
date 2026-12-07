<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Models\LightroomCatalog;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class PhotoJobBoardTest extends TestCase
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

    public function test_super_admin_sees_all_items(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $headers = $this->authHeaders($superAdmin);

        $otherUser = User::factory()->create();
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $superAdmin->id]);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $otherUser->id]);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);
        $this->assertCount(2, $response->json('photo_jobs'));
    }

    public function test_photographer_sees_only_own_and_assignee_items(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $otherUser = User::factory()->create();

        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $otherUser->id]);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $otherUser->id, 'assignee_id' => $photographer->id]);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);
        $this->assertCount(2, $response->json('photo_jobs'));
    }

    public function test_store_sets_owner_and_initial_status_and_position(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Hochzeit Paar',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.owner.id', $photographer->id);
        $response->assertJsonPath('photo_job.status', PhotoJobStatus::initial()->value);
        $this->assertDatabaseHas('workflow_items', [
            'brand' => Brand::B2B->value,
            'owner_id' => $photographer->id,
            'photo_status' => 'nicht_importiert',
            'photo_position' => 0,
        ]);
    }

    public function test_store_persists_notes(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Hochzeit Paar',
            'notes' => 'Erste interne Notiz',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.notes', 'Erste interne Notiz');
        $this->assertDatabaseHas('workflow_items', [
            'title' => 'Hochzeit Paar',
            'notes' => 'Erste interne Notiz',
        ]);
    }

    public function test_update_overwrites_and_clears_notes(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create([
            'photo_status' => 'importiert',
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'notes' => 'Alte Notiz',
        ]);

        $overwrite = $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'notes' => 'Neue Notiz',
        ]);
        $overwrite->assertStatus(200);
        $overwrite->assertJsonPath('photo_job.notes', 'Neue Notiz');
        $this->assertDatabaseHas('workflow_items', ['id' => $photoJob->id, 'notes' => 'Neue Notiz']);

        $clear = $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'notes' => null,
        ]);
        $clear->assertStatus(200);
        $this->assertDatabaseHas('workflow_items', ['id' => $photoJob->id, 'notes' => null]);
    }

    public function test_move_changes_status_and_records_workflow_event(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $response = $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => PhotoJobStatus::CULLING->value,
            'position' => 1,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('photo_job.status', 'culling');
        $this->assertDatabaseHas('workflow_items', ['id' => $photoJob->id, 'photo_status' => 'culling']);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'photo',
            'item_id' => $photoJob->id,
            'from_status' => 'importiert',
            'to_status' => 'culling',
            'user_id' => $photographer->id,
        ]);
    }

    public function test_move_with_position_only_does_not_record_workflow_event(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'importiert',
            'position' => 5,
        ])->assertStatus(200);

        $this->assertDatabaseMissing('workflow_events', [
            'track' => 'photo',
            'item_id' => $photoJob->id,
        ]);
        $this->assertDatabaseHas('workflow_items', ['id' => $photoJob->id, 'photo_position' => 0]);
    }

    public function test_admin_cannot_access_photo_jobs(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs')->assertStatus(403);
    }

    public function test_brand_isolation(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $headers = $this->authHeaders($superAdmin);

        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B]);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => 'othr']);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);
        $this->assertCount(1, $response->json('photo_jobs'));
    }

    public function test_unauthenticated_gets_401(): void
    {
        $this->getJson('/api/management/workflow/photo-jobs')->assertStatus(401);
    }

    public function test_update_changes_fields_and_keeps_owner_without_workflow_event(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id, 'total_count' => 0]);

        $response = $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'title' => 'Neuer Titel',
            'total_count' => 1200,
            'lightroom_catalog' => '2026-08',
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('photo_job.title', 'Neuer Titel');
        $response->assertJsonPath('photo_job.total_count', 1200);
        $response->assertJsonPath('photo_job.owner.id', $photographer->id);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $photoJob->id,
            'title' => 'Neuer Titel',
            'total_count' => 1200,
            'owner_id' => $photographer->id,
        ]);
        $this->assertDatabaseMissing('workflow_events', [
            'track' => 'photo',
            'item_id' => $photoJob->id,
        ]);
    }

    public function test_admin_cannot_update_photo_jobs(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'title' => 'Hijack',
        ])->assertStatus(403);
    }

    public function test_destroy_removes_item_but_keeps_workflow_event(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'photo_status' => 'importiert']);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'culling',
            'position' => 0,
        ])->assertStatus(200);

        $this->withHeaders($headers)->deleteJson("/api/management/workflow/photo-jobs/{$photoJob->id}")->assertStatus(200);

        $this->assertSoftDeleted('workflow_items', ['id' => $photoJob->id]);
        $this->assertNull(WorkflowItem::query()->find($photoJob->id));
        $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs')
            ->assertOk()
            ->assertJsonMissing(['id' => $photoJob->id]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'photo',
            'item_id' => $photoJob->id,
            'to_status' => 'culling',
        ]);
    }

    public function test_assignee_can_move_item_owned_by_other_user(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $otherUser = User::factory()->create();
        $photoJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherUser->id,
            'assignee_id' => $photographer->id,
            'photo_status' => 'importiert',
        ]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'culling',
            'position' => 0,
        ])->assertStatus(200);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $photoJob->id,
            'photo_status' => 'culling',
            'owner_id' => $otherUser->id,
        ]);
    }

    public function test_move_to_abgebrochen_is_accepted_and_recorded(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $response = $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'abgebrochen',
            'position' => 3,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('photo_job.status', 'abgebrochen');
        $this->assertDatabaseHas('workflow_items', ['id' => $photoJob->id, 'photo_status' => 'abgebrochen']);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'photo',
            'item_id' => $photoJob->id,
            'from_status' => 'importiert',
            'to_status' => 'abgebrochen',
            'user_id' => $photographer->id,
        ]);
    }

    public function test_move_rejects_invalid_status_with_422(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'garbage',
            'position' => 0,
        ])->assertStatus(422);
    }

    public function test_move_rejects_legacy_shooting_status_with_422(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'shooting',
            'position' => 0,
        ])->assertStatus(422);
    }

    public function test_move_rejects_legacy_export_status_with_422(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'export',
            'position' => 0,
        ])->assertStatus(422);
    }

    public function test_move_rejects_legacy_veroeffentlicht_status_with_422(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'veroeffentlicht',
            'position' => 0,
        ])->assertStatus(422);
    }

    public function test_store_rejects_legacy_statuses_with_422(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Legacy',
            'status' => 'shooting',
        ])->assertStatus(422);

        $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Legacy',
            'status' => 'export',
        ])->assertStatus(422);

        $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Legacy',
            'status' => 'veroeffentlicht',
        ])->assertStatus(422);
    }

    public function test_update_rejects_legacy_statuses_with_422(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'status' => 'shooting',
        ])->assertStatus(422);

        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'status' => 'export',
        ])->assertStatus(422);

        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'status' => 'veroeffentlicht',
        ])->assertStatus(422);
    }

    public function test_unauthenticated_gets_401_on_all_endpoints(): void
    {
        $id = (string) Str::uuid();

        $this->getJson('/api/management/workflow/photo-jobs')->assertStatus(401);
        $this->postJson('/api/management/workflow/photo-jobs', ['title' => 'X'])->assertStatus(401);
        $this->putJson("/api/management/workflow/photo-jobs/{$id}", ['title' => 'X'])->assertStatus(401);
        $this->patchJson("/api/management/workflow/photo-jobs/{$id}/move", ['status' => 'importiert', 'position' => 0])->assertStatus(401);
        $this->deleteJson("/api/management/workflow/photo-jobs/{$id}")->assertStatus(401);
    }

    public function test_store_accepts_custom_status_and_positions_per_status_column(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $first = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Job A',
            'status' => PhotoJobStatus::CULLING->value,
        ]);
        $first->assertStatus(201);
        $first->assertJsonPath('photo_job.status', 'culling');
        $first->assertJsonPath('photo_job.position', 0);

        $second = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Job B',
            'status' => PhotoJobStatus::CULLING->value,
        ]);
        $second->assertStatus(201);
        $second->assertJsonPath('photo_job.status', 'culling');
        $second->assertJsonPath('photo_job.position', 1);

        $other = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Job C',
            'status' => PhotoJobStatus::IMPORTIERT->value,
        ]);
        $other->assertStatus(201);
        $other->assertJsonPath('photo_job.status', 'importiert');
        $other->assertJsonPath('photo_job.position', 0);
    }

    public function test_store_defaults_to_initial_status_without_status(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Hochzeit Paar',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.status', PhotoJobStatus::initial()->value);
        $response->assertJsonPath('photo_job.position', 0);
    }

    public function test_move_reindexes_both_columns_densely_and_stably(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        // Two-track rows with independent positions: the photo move must
        // reindex only the photo column and leave the project column as is.
        $j1 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 0]);
        $j2 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 1, 'photo_position' => 0]);
        $j3 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 2, 'photo_position' => 5]);
        $j4 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'culling', 'project_position' => 3, 'photo_position' => 0]);
        $j5 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'culling', 'project_position' => 4, 'photo_position' => 0]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$j4->id}/move", [
            'status' => 'importiert',
            'position' => 1,
        ])->assertStatus(200);

        $first = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $first->assertStatus(200);
        $second = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $second->assertStatus(200);

        $this->assertColumnDense($first->json('photo_jobs'), 'importiert');
        $this->assertColumnDense($first->json('photo_jobs'), 'culling');
        $this->assertSame($first->json('photo_jobs'), $second->json('photo_jobs'));
        $this->assertSame([0, 1, 2, 3, 4], $this->storedPositions('project_position'));
    }

    public function test_move_to_end_with_large_position_creates_no_holes(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'photo_status' => 'importiert', 'photo_position' => 0]);
        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'photo_status' => 'importiert', 'photo_position' => 1]);
        $target = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'photo_status' => 'importiert', 'photo_position' => 2]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$target->id}/move", [
            'status' => 'importiert',
            'position' => 99,
        ])->assertStatus(200);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);

        $this->assertColumnDense($response->json('photo_jobs'), 'importiert');
        $targetPosition = collect($response->json('photo_jobs'))->firstWhere('id', $target->id)['position'];
        $this->assertSame(2, $targetPosition);
    }

    public function test_update_accepts_status_and_records_workflow_event(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);
        $photoJob = WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id]);

        $response = $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoJob->id}", [
            'status' => 'exportiert',
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('photo_job.status', 'exportiert');
        $this->assertDatabaseHas('workflow_items', ['id' => $photoJob->id, 'photo_status' => 'exportiert']);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'photo',
            'item_id' => $photoJob->id,
            'from_status' => 'importiert',
            'to_status' => 'exportiert',
        ]);
    }

    public function test_update_status_change_reindexes_both_columns_densely(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        // Two-track rows: a photo status change must leave the project
        // positions untouched while the photo column is reindexed.
        $j1 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 0]);
        $j2 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 1, 'photo_position' => 0]);
        $j3 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 2, 'photo_position' => 5]);
        $j4 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'culling', 'project_position' => 3, 'photo_position' => 0]);
        $j5 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $photographer->id, 'project_status' => 'anfrage', 'photo_status' => 'culling', 'project_position' => 4, 'photo_position' => 0]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$j2->id}", [
            'status' => 'culling',
        ])->assertStatus(200);

        $first = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $first->assertStatus(200);
        $second = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $second->assertStatus(200);

        $this->assertColumnDense($first->json('photo_jobs'), 'importiert');
        $this->assertColumnDense($first->json('photo_jobs'), 'culling');
        $this->assertSame($first->json('photo_jobs'), $second->json('photo_jobs'));

        $cullingColumn = array_values(array_filter($first->json('photo_jobs'), fn ($photoJob) => $photoJob['status'] === 'culling'));
        $this->assertSame($j2->id, end($cullingColumn)['id']);
        $this->assertSame(count($cullingColumn) - 1, end($cullingColumn)['position']);
        $this->assertSame([0, 1, 2, 3, 4], $this->storedPositions('project_position'));
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'photo',
            'item_id' => $j2->id,
            'from_status' => 'importiert',
            'to_status' => 'culling',
        ]);
    }

    private function assertColumnDense(array $photoJobs, string $status): void
    {
        $column = array_values(array_filter($photoJobs, fn ($photoJob) => $photoJob['status'] === $status));
        $positions = array_map(fn ($photoJob) => $photoJob['position'], $column);
        $this->assertSame(range(0, count($positions) - 1), $positions);
    }

    /** @return list<int> */
    private function storedPositions(string $column): array
    {
        return WorkflowItem::query()
            ->where('brand', Brand::B2B->value)
            ->orderBy('id')
            ->pluck($column)
            ->map(static fn (mixed $position): int => (int) $position)
            ->all();
    }

    public function test_index_flags_catalog_as_mine_when_in_viewers_own_catalogs(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $headers = $this->authHeaders($superAdmin);

        LightroomCatalog::factory()->create(['user_id' => $superAdmin->id, 'name' => '2026-08']);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $superAdmin->id, 'lightroom_catalog' => '2026-08']);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);
        $this->assertTrue($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
        $this->assertSame('2026-08', $response->json('photo_jobs.0.lightroom_catalog'));
    }

    public function test_index_flags_catalog_as_not_mine_when_foreign(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        LightroomCatalog::factory()->create(['user_id' => $photographer->id, 'name' => '2026-07']);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id, 'lightroom_catalog' => '2026-08']);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);
        $this->assertFalse($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
    }

    public function test_super_admin_without_own_catalogs_gets_flag_false_and_raw_name_kept(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $headers = $this->authHeaders($superAdmin);
        $otherUser = User::factory()->create();

        LightroomCatalog::factory()->create(['user_id' => $otherUser->id, 'name' => '2026-08']);
        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $otherUser->id, 'lightroom_catalog' => '2026-08']);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);

        $this->assertFalse($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
        $this->assertSame('2026-08', $response->json('photo_jobs.0.lightroom_catalog'));
    }

    public function test_index_flags_null_catalog_as_not_mine(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        WorkflowItem::factory()->create(['photo_status' => 'importiert', 'brand' => Brand::B2B, 'owner_id' => $photographer->id, 'lightroom_catalog' => null]);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $response->assertStatus(200);
        $this->assertFalse($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
    }

    public function test_store_and_update_set_privacy_flag_on_single_job(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        LightroomCatalog::factory()->create(['user_id' => $photographer->id, 'name' => '2026-08']);

        $store = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Hochzeit Paar',
            'lightroom_catalog' => '2026-08',
        ]);
        $store->assertStatus(201);
        $store->assertJsonPath('photo_job.lightroom_catalog_is_mine', true);

        $id = $store->json('photo_job.id');

        $update = $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$id}", [
            'lightroom_catalog' => 'fremder-katalog',
        ]);
        $update->assertStatus(200);
        $update->assertJsonPath('photo_job.lightroom_catalog_is_mine', false);
        $update->assertJsonPath('photo_job.lightroom_catalog', 'fremder-katalog');
    }

    public function test_move_sets_privacy_flag_on_single_job(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $photoJob = WorkflowItem::factory()->create([
            'photo_status' => 'importiert',
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'lightroom_catalog' => '2026-08',
        ]);

        $response = $this->withHeaders($headers)->patchJson("/api/management/workflow/photo-jobs/{$photoJob->id}/move", [
            'status' => 'culling',
            'position' => 0,
        ]);

        $response->assertStatus(200);
        $this->assertFalse($response->json('photo_job.lightroom_catalog_is_mine'));
    }
}
