<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\PaymentStatus;
use App\Enums\ProjectStatus;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ProjectBoardTest extends TestCase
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
        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $superAdmin->id]);
        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $otherUser->id]);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $response->assertStatus(200);
        $this->assertCount(2, $response->json('projects'));
    }

    public function test_admin_sees_only_own_and_assignee_items(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $otherUser = User::factory()->create();

        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);
        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $otherUser->id]);
        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $otherUser->id, 'assignee_id' => $admin->id]);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $response->assertStatus(200);
        $this->assertCount(2, $response->json('projects'));
    }

    public function test_store_sets_owner_and_initial_status_and_position(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
            'email' => 'kunde@example.com',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.owner.id', $admin->id);
        $response->assertJsonPath('project.status', ProjectStatus::ANFRAGE->value);
        $this->assertDatabaseHas('workflow_items', [
            'brand' => Brand::B2B->value,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'project_position' => 0,
        ]);
    }

    public function test_store_persists_notes(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
            'notes' => 'Erste interne Notiz',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.notes', 'Erste interne Notiz');
        $this->assertDatabaseHas('workflow_items', [
            'client_name' => 'Testkunde',
            'notes' => 'Erste interne Notiz',
        ]);
    }

    public function test_update_overwrites_and_clears_notes(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'notes' => 'Alte Notiz',
        ]);

        $overwrite = $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'notes' => 'Neue Notiz',
        ]);
        $overwrite->assertStatus(200);
        $overwrite->assertJsonPath('project.notes', 'Neue Notiz');
        $this->assertDatabaseHas('workflow_items', ['id' => $project->id, 'notes' => 'Neue Notiz']);

        $clear = $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'notes' => null,
        ]);
        $clear->assertStatus(200);
        $this->assertDatabaseHas('workflow_items', ['id' => $project->id, 'notes' => null]);
    }

    public function test_move_changes_status_and_records_workflow_event(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $response = $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => ProjectStatus::ANGEBOT->value,
            'position' => 1,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('project.status', 'angebot');
        $this->assertDatabaseHas('workflow_items', ['id' => $project->id, 'project_status' => 'angebot']);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'project',
            'item_id' => $project->id,
            'from_status' => 'anfrage',
            'to_status' => 'angebot',
            'user_id' => $admin->id,
        ]);
    }

    public function test_move_with_position_only_does_not_record_workflow_event(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage']);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => 'anfrage',
            'position' => 5,
        ])->assertStatus(200);

        $this->assertDatabaseMissing('workflow_events', [
            'track' => 'project',
            'item_id' => $project->id,
        ]);
        $this->assertDatabaseHas('workflow_items', ['id' => $project->id, 'project_position' => 0]);
    }

    public function test_photographer_cannot_access_projects(): void
    {
        $photographer = $this->createPhotographer();
        $headers = $this->authHeaders($photographer);

        $this->withHeaders($headers)->getJson('/api/management/workflow/projects')->assertStatus(403);
    }

    public function test_brand_isolation_excludes_other_brand_items(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $headers = $this->authHeaders($superAdmin);

        WorkflowItem::factory()->create(['brand' => Brand::B2B]);
        WorkflowItem::factory()->create(['brand' => 'othr']);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $response->assertStatus(200);
        $this->assertCount(1, $response->json('projects'));
    }

    public function test_unauthenticated_gets_401(): void
    {
        $this->getJson('/api/management/workflow/projects')->assertStatus(401);
    }

    public function test_update_changes_fields_and_keeps_owner_without_workflow_event(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'price_cents' => 0]);

        $response = $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'client_name' => 'Neuer Kunde',
            'price_cents' => 99900,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('project.client_name', 'Neuer Kunde');
        $response->assertJsonPath('project.price_cents', 99900);
        $response->assertJsonPath('project.owner.id', $admin->id);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'client_name' => 'Neuer Kunde',
            'price_cents' => 99900,
            'owner_id' => $admin->id,
        ]);
        $this->assertDatabaseMissing('workflow_events', [
            'track' => 'project',
            'item_id' => $project->id,
        ]);
    }

    public function test_update_rejects_unrelated_item_with_404(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $otherUser = User::factory()->create();
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $otherUser->id]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'client_name' => 'Hijack',
        ])->assertStatus(404);
    }

    public function test_update_rejects_negative_price_with_422(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'price_cents' => -5,
        ])->assertStatus(422);
    }

    public function test_destroy_removes_item_but_keeps_workflow_event(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage']);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => 'angebot',
            'position' => 0,
        ])->assertStatus(200);

        $this->withHeaders($headers)->deleteJson("/api/management/workflow/projects/{$project->id}")->assertStatus(200);

        $this->assertSoftDeleted('workflow_items', ['id' => $project->id]);
        $this->assertNull(WorkflowItem::query()->find($project->id));
        $this->withHeaders($headers)->getJson('/api/management/workflow/projects')
            ->assertOk()
            ->assertJsonMissing(['id' => $project->id]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'project',
            'item_id' => $project->id,
            'to_status' => 'angebot',
        ]);
    }

    public function test_assignee_can_move_item_owned_by_other_user(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $otherUser = User::factory()->create();
        $project = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherUser->id,
            'assignee_id' => $admin->id,
            'project_status' => 'anfrage',
        ]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => 'angebot',
            'position' => 0,
        ])->assertStatus(200);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'project_status' => 'angebot',
            'owner_id' => $otherUser->id,
        ]);
    }

    public function test_move_to_storniert_is_accepted_and_recorded(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $response = $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => 'storniert',
            'position' => 3,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('project.status', 'storniert');
        $this->assertDatabaseHas('workflow_items', ['id' => $project->id, 'project_status' => 'storniert']);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'project',
            'item_id' => $project->id,
            'from_status' => 'anfrage',
            'to_status' => 'storniert',
            'user_id' => $admin->id,
        ]);
    }

    public function test_move_rejects_invalid_status_with_422(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => 'garbage',
            'position' => 0,
        ])->assertStatus(422);
    }

    public function test_move_requires_position(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$project->id}/move", [
            'status' => 'angebot',
        ])->assertStatus(422);
    }

    public function test_unauthenticated_gets_401_on_all_endpoints(): void
    {
        $id = (string) Str::uuid();

        $this->getJson('/api/management/workflow/projects')->assertStatus(401);
        $this->postJson('/api/management/workflow/projects', ['client_name' => 'X'])->assertStatus(401);
        $this->putJson("/api/management/workflow/projects/{$id}", ['client_name' => 'X'])->assertStatus(401);
        $this->patchJson("/api/management/workflow/projects/{$id}/move", ['status' => 'anfrage', 'position' => 0])->assertStatus(401);
        $this->deleteJson("/api/management/workflow/projects/{$id}")->assertStatus(401);
    }

    public function test_store_accepts_custom_status_and_positions_per_status_column(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $first = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'A',
            'status' => ProjectStatus::ANGEBOT->value,
        ]);
        $first->assertStatus(201);
        $first->assertJsonPath('project.status', 'angebot');
        $first->assertJsonPath('project.position', 0);

        $second = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'B',
            'status' => ProjectStatus::ANGEBOT->value,
        ]);
        $second->assertStatus(201);
        $second->assertJsonPath('project.status', 'angebot');
        $second->assertJsonPath('project.position', 1);

        $other = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'C',
            'status' => ProjectStatus::ANFRAGE->value,
        ]);
        $other->assertStatus(201);
        $other->assertJsonPath('project.status', 'anfrage');
        $other->assertJsonPath('project.position', 0);
    }

    public function test_store_defaults_to_initial_status_without_status(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.status', ProjectStatus::initial()->value);
        $response->assertJsonPath('project.position', 0);
    }

    public function test_move_reindexes_both_columns_densely_and_stably(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        // Every row also carries a photo track with its own positions. A
        // project move must reindex only the project column.
        $p1 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 0]);
        $p2 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 1]);
        $p3 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 5, 'photo_position' => 2]);
        $p4 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'angebot', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 3]);
        $p5 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'angebot', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 4]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$p4->id}/move", [
            'status' => 'anfrage',
            'position' => 1,
        ])->assertStatus(200);

        $first = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $first->assertStatus(200);
        $second = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $second->assertStatus(200);

        $this->assertColumnDense($first->json('projects'), 'anfrage');
        $this->assertColumnDense($first->json('projects'), 'angebot');
        $this->assertSame($first->json('projects'), $second->json('projects'));
        $this->assertSame([0, 1, 2, 3, 4], $this->storedPositions('photo_position'));
    }

    public function test_move_to_end_with_large_position_creates_no_holes(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'project_position' => 0]);
        WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'project_position' => 1]);
        $target = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'project_position' => 2]);

        $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$target->id}/move", [
            'status' => 'anfrage',
            'position' => 99,
        ])->assertStatus(200);

        $response = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $response->assertStatus(200);

        $this->assertColumnDense($response->json('projects'), 'anfrage');
        $targetPosition = collect($response->json('projects'))->firstWhere('id', $target->id)['position'];
        $this->assertSame(2, $targetPosition);
    }

    public function test_update_accepts_status_and_records_workflow_event(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $response = $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'status' => 'bezahlt',
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath('project.status', 'bezahlt');
        $this->assertDatabaseHas('workflow_items', ['id' => $project->id, 'project_status' => 'bezahlt']);
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'project',
            'item_id' => $project->id,
            'from_status' => 'anfrage',
            'to_status' => 'bezahlt',
        ]);
    }

    public function test_update_status_change_reindexes_both_columns_densely(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        // Both tracks are set: the status update must leave the photo column
        // untouched while it reindexes the project column.
        $p1 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 0]);
        $p2 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 1]);
        $p3 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'anfrage', 'photo_status' => 'importiert', 'project_position' => 5, 'photo_position' => 2]);
        $p4 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'angebot', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 3]);
        $p5 = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'project_status' => 'angebot', 'photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 4]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$p2->id}", [
            'status' => 'angebot',
        ])->assertStatus(200);

        $first = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $first->assertStatus(200);
        $second = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $second->assertStatus(200);

        $this->assertColumnDense($first->json('projects'), 'anfrage');
        $this->assertColumnDense($first->json('projects'), 'angebot');
        $this->assertSame($first->json('projects'), $second->json('projects'));

        $angebotColumn = array_values(array_filter($first->json('projects'), fn ($project) => $project['status'] === 'angebot'));
        $this->assertSame($p2->id, end($angebotColumn)['id']);
        $this->assertSame(count($angebotColumn) - 1, end($angebotColumn)['position']);
        $this->assertSame([0, 1, 2, 3, 4], $this->storedPositions('photo_position'));
        $this->assertDatabaseHas('workflow_events', [
            'track' => 'project',
            'item_id' => $p2->id,
            'from_status' => 'anfrage',
            'to_status' => 'angebot',
        ]);
    }

    public function test_store_persists_payment_status(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
            'payment_status' => PaymentStatus::PAID->value,
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.payment_status', PaymentStatus::PAID->value);
        $this->assertDatabaseHas('workflow_items', [
            'client_name' => 'Testkunde',
            'payment_status' => PaymentStatus::PAID->value,
        ]);
    }

    public function test_store_defaults_payment_status_to_open_without_value(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $response = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.payment_status', PaymentStatus::OPEN->value);
        $this->assertDatabaseHas('workflow_items', [
            'client_name' => 'Testkunde',
            'payment_status' => PaymentStatus::OPEN->value,
        ]);
    }

    public function test_update_persists_and_overrides_payment_status(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id, 'payment_status' => 'open']);

        $response = $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'payment_status' => PaymentStatus::PARTLY_PAID->value,
        ]);
        $response->assertStatus(200);
        $response->assertJsonPath('project.payment_status', PaymentStatus::PARTLY_PAID->value);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'payment_status' => PaymentStatus::PARTLY_PAID->value,
        ]);

        $override = $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'payment_status' => PaymentStatus::PAID->value,
        ]);
        $override->assertStatus(200);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'payment_status' => PaymentStatus::PAID->value,
        ]);
    }

    public function test_update_rejects_invalid_payment_status_with_422(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'payment_status' => 'bezahlt',
        ])->assertStatus(422);
    }

    public function test_store_rejects_invalid_payment_status_with_422(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
            'payment_status' => 'bezahlt',
        ])->assertStatus(422);
    }

    public function test_update_rejects_null_payment_status_with_422(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);
        $project = WorkflowItem::factory()->create(['brand' => Brand::B2B, 'owner_id' => $admin->id]);

        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$project->id}", [
            'payment_status' => null,
        ])->assertStatus(422);
    }

    public function test_store_rejects_null_payment_status_with_422(): void
    {
        $admin = $this->createAdmin();
        $headers = $this->authHeaders($admin);

        $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Testkunde',
            'payment_status' => null,
        ])->assertStatus(422);
    }

    private function assertColumnDense(array $projects, string $status): void
    {
        $column = array_values(array_filter($projects, fn ($project) => $project['status'] === $status));
        $positions = array_map(fn ($project) => $project['position'], $column);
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
}
