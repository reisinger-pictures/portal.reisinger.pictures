<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class BoardPositionConcurrencyTest extends TestCase
{
    use RefreshDatabase;

    private const OTHER_BRAND = 'othr';

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_project_mutations_reindex_legacy_holes_and_keep_positions_dense(): void
    {
        $admin = $this->userWithRole('admin', Brand::B2B->value);
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'project_position' => 0,
        ]);
        $second = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'project_position' => 5,
        ]);

        // Store used to calculate max(project_position) + 1, which preserved
        // the hole and could collide with a concurrent store. The serialized
        // append path must normalize the column before inserting.
        $created = $this->withHeaders($this->headers($admin))
            ->postJson('/api/management/workflow/projects', [
                'client_name' => 'Neuer Eintrag',
                'status' => 'anfrage',
            ]);
        $created->assertStatus(201);

        $this->assertDensePositions(WorkflowItem::query()->where('brand', Brand::B2B->value)->where('project_status', 'anfrage'), 'project_position', 3);

        // Two independent move requests model the ordering that previously
        // interleaved between the read/count and reindex phases.
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$created->json('project.id')}/move", [
                'status' => 'anfrage',
                'position' => 1,
            ])
            ->assertStatus(200);
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$second->id}/move", [
                'status' => 'anfrage',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->assertDensePositions(WorkflowItem::query()->where('brand', Brand::B2B->value)->where('project_status', 'anfrage'), 'project_position', 3);

        $removed = WorkflowItem::query()
            ->where('brand', Brand::B2B->value)
            ->where('project_status', 'anfrage')
            ->orderBy('id')
            ->firstOrFail();
        $this->withHeaders($this->headers($admin))
            ->deleteJson("/api/management/workflow/projects/{$removed->id}")
            ->assertStatus(200);
        $this->assertDensePositions(WorkflowItem::query()->where('brand', Brand::B2B->value)->where('project_status', 'anfrage'), 'project_position', 2);
    }

    public function test_photo_job_mutations_reindex_legacy_holes_and_keep_positions_dense(): void
    {
        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'photo_status' => 'importiert',
            'photo_position' => 0,
        ]);
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'photo_status' => 'importiert',
            'photo_position' => 9,
        ]);

        $created = $this->withHeaders($this->headers($photographer))
            ->postJson('/api/management/workflow/photo-jobs', [
                'title' => 'Neuer Auftrag',
                'status' => 'importiert',
            ]);
        $created->assertStatus(201);

        $this->assertDensePositions(WorkflowItem::query()->where('brand', Brand::B2B->value)->where('photo_status', 'importiert'), 'photo_position', 3);

        $this->withHeaders($this->headers($photographer))
            ->patchJson("/api/management/workflow/photo-jobs/{$created->json('photo_job.id')}/move", [
                'status' => 'importiert',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->assertDensePositions(WorkflowItem::query()->where('brand', Brand::B2B->value)->where('photo_status', 'importiert'), 'photo_position', 3);
    }

    public function test_reindex_does_not_change_positions_in_another_brand(): void
    {
        $admin = $this->userWithRole('admin', Brand::B2B->value);
        $active = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'project_position' => 0,
        ]);
        $foreign = WorkflowItem::factory()->create([
            'brand' => self::OTHER_BRAND,
            'project_status' => 'anfrage',
            'project_position' => 7,
        ]);

        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$active->id}/move", [
                'status' => 'anfrage',
                'position' => 99,
            ])
            ->assertStatus(200);

        $this->assertSame(7, (int) $foreign->fresh()->project_position);
        $this->assertDensePositions(WorkflowItem::query()->where('brand', Brand::B2B->value)->where('project_status', 'anfrage'), 'project_position', 1);

        $foreignPhotoJob = WorkflowItem::factory()->create([
            'brand' => self::OTHER_BRAND,
            'photo_status' => 'importiert',
            'photo_position' => 8,
        ]);
        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        $activePhotoJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'photo_status' => 'importiert',
            'photo_position' => 0,
        ]);

        $this->withHeaders($this->headers($photographer))
            ->patchJson("/api/management/workflow/photo-jobs/{$activePhotoJob->id}/move", [
                'status' => 'importiert',
                'position' => 99,
            ])
            ->assertStatus(200);

        $this->assertSame(8, (int) $foreignPhotoJob->fresh()->photo_position);
    }

    public function test_reindex_does_not_rewrite_positions_owned_by_another_user(): void
    {
        $admin = $this->userWithRole('admin', Brand::B2B->value);
        $otherOwner = $this->userWithRole('admin', Brand::B2B->value);

        $otherProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherOwner->id,
            'project_status' => 'anfrage',
            'project_position' => 7,
        ]);
        $ownProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'project_position' => 9,
        ]);

        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$ownProject->id}/move", [
                'status' => 'anfrage',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->assertSame(7, (int) $otherProject->fresh()->project_position);
        $this->assertSame(0, (int) $ownProject->fresh()->project_position);

        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        $otherPhotographer = $this->userWithRole('photographer', Brand::B2B->value);
        $otherJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherPhotographer->id,
            'photo_status' => 'importiert',
            'photo_position' => 8,
        ]);
        $ownPhotoJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'photo_status' => 'importiert',
            'photo_position' => 10,
        ]);

        $this->withHeaders($this->headers($photographer))
            ->patchJson("/api/management/workflow/photo-jobs/{$ownPhotoJob->id}/move", [
                'status' => 'importiert',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->assertSame(8, (int) $otherJob->fresh()->photo_position);
        $this->assertSame(0, (int) $ownPhotoJob->fresh()->photo_position);
    }

    public function test_super_admin_position_mutations_do_not_renumber_other_owners(): void
    {
        $superAdmin = $this->userWithRole('super_admin', null);
        $otherOwner = $this->userWithRole('admin', Brand::B2B->value);

        $otherProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherOwner->id,
            'project_status' => 'anfrage',
            'project_position' => 7,
        ]);
        $project = $this->withHeaders($this->headers($superAdmin))
            ->postJson('/api/management/workflow/projects', [
                'client_name' => 'Super-Admin-Projekt',
                'status' => 'anfrage',
            ]);
        $project->assertStatus(201);
        $project->assertJsonPath('project.position', 0);
        $this->assertSame(7, (int) $otherProject->fresh()->project_position);

        $otherJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $otherOwner->id,
            'photo_status' => 'importiert',
            'photo_position' => 8,
        ]);
        $photoJob = $this->withHeaders($this->headers($superAdmin))
            ->postJson('/api/management/workflow/photo-jobs', [
                'title' => 'Super-Admin-Auftrag',
                'status' => 'importiert',
            ]);
        $photoJob->assertStatus(201);
        $photoJob->assertJsonPath('photo_job.position', 0);
        $this->assertSame(8, (int) $otherJob->fresh()->photo_position);
    }

    public function test_handoff_positions_are_serialized_and_dense_for_multiple_projects(): void
    {
        $superAdmin = $this->userWithRole('super_admin', null);
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'photo_status' => 'nicht_importiert',
            'photo_position' => 4,
        ]);
        $firstProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
        ]);
        $secondProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
        ]);

        $first = $this->withHeaders($this->headers($superAdmin))
            ->postJson("/api/management/workflow/projects/{$firstProject->id}/handoff");
        $first->assertStatus(201);
        $second = $this->withHeaders($this->headers($superAdmin))
            ->postJson("/api/management/workflow/projects/{$secondProject->id}/handoff");
        $second->assertStatus(201);

        $this->assertSame(1, $first->json('photo_job.position'));
        $this->assertSame(2, $second->json('photo_job.position'));
        $this->assertSame(
            [0, 1, 2],
            WorkflowItem::query()->where('brand', Brand::B2B->value)->where('photo_status', 'nicht_importiert')->orderBy('photo_position')->pluck('photo_position')->map(static fn ($position): int => (int) $position)->all(),
        );
    }

    private function assertDensePositions(Builder $query, string $positionColumn, int $expectedCount): void
    {
        $positions = $query->orderBy($positionColumn)->pluck($positionColumn)->map(static fn ($position): int => (int) $position)->all();
        $this->assertCount($expectedCount, $positions);
        $this->assertSame(range(0, $expectedCount - 1), $positions);
    }

    private function userWithRole(string $role, ?string $brand): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    private function headers(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return [
            'Authorization' => "Bearer {$token}",
            'Accept' => 'application/json',
        ];
    }
}
