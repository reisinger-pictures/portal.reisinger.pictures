<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\PhotoJob;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class BoardRelationshipIsolationTest extends TestCase
{
    use RefreshDatabase;

    private const OTHER_BRAND = 'othr';

    protected function setUp(): void
    {
        parent::setUp();
        config(['scout.driver' => 'null']);
        BrandRegistry::set(Brand::B2B);
    }

    public function test_project_assignee_is_brand_scoped(): void
    {
        $admin = $this->userWithRole('admin', Brand::B2B->value);
        $foreignAssignee = User::factory()->create(['brand' => self::OTHER_BRAND]);
        $brandlessAssignee = User::factory()->create(['brand' => null]);

        foreach ([$foreignAssignee->id, $brandlessAssignee->id] as $assigneeId) {
            $this->withHeaders($this->headers($admin))
                ->postJson('/api/management/workflow/projects', [
                    'client_name' => 'Nicht erlaubt',
                    'assignee_id' => $assigneeId,
                ])
                ->assertStatus(422)
                ->assertJsonValidationErrors('assignee_id');
        }

        $this->assertDatabaseCount('workflow_items', 0);
    }

    public function test_photo_job_assignee_and_target_gallery_are_brand_and_access_scoped(): void
    {
        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        $foreignAssignee = User::factory()->create(['brand' => self::OTHER_BRAND]);
        $brandlessAssignee = User::factory()->create(['brand' => null]);

        foreach ([$foreignAssignee->id, $brandlessAssignee->id] as $assigneeId) {
            $this->withHeaders($this->headers($photographer))
                ->postJson('/api/management/workflow/photo-jobs', [
                    'title' => 'Nicht erlaubt',
                    'assignee_id' => $assigneeId,
                ])
                ->assertStatus(422)
                ->assertJsonValidationErrors('assignee_id');
        }

        $foreignGallery = Gallery::factory()->create(['brand' => self::OTHER_BRAND]);
        $brandlessGallery = Gallery::factory()->create(['brand' => null]);
        $restrictedGallery = Gallery::factory()->create([
            'brand' => Brand::B2B->value,
            'restricted_photographers' => true,
        ]);

        foreach ([$foreignGallery->id, $brandlessGallery->id, $restrictedGallery->id] as $galleryId) {
            $this->withHeaders($this->headers($photographer))
                ->postJson('/api/management/workflow/photo-jobs', [
                    'title' => 'Nicht erlaubt',
                    'target_gallery_id' => $galleryId,
                ])
                ->assertStatus(422)
                ->assertJsonValidationErrors('target_gallery_id');
        }

        $this->assertDatabaseCount('workflow_items', 0);

        $sameBrandAssignee = User::factory()->create(['brand' => Brand::B2B->value]);
        $sameBrandGallery = Gallery::factory()->create(['brand' => Brand::B2B->value]);
        $response = $this->withHeaders($this->headers($photographer))
            ->postJson('/api/management/workflow/photo-jobs', [
                'title' => 'Erlaubt',
                'assignee_id' => $sameBrandAssignee->id,
                'target_gallery_id' => $sameBrandGallery->id,
            ]);

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.assignee.id', $sameBrandAssignee->id);
        $response->assertJsonPath('photo_job.target_gallery_id', $sameBrandGallery->id);
    }

    public function test_target_gallery_rejects_a_same_brand_gallery_under_a_foreign_or_null_parent(): void
    {
        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        $foreignParent = GalleryGroup::factory()->create(['brand' => self::OTHER_BRAND]);
        $nullParent = GalleryGroup::factory()->create(['brand' => null]);

        foreach ([$foreignParent, $nullParent] as $parent) {
            $gallery = Gallery::factory()->create([
                'brand' => Brand::B2B->value,
                'gallery_group_id' => $parent->id,
            ]);

            $this->withHeaders($this->headers($photographer))
                ->postJson('/api/management/workflow/photo-jobs', [
                    'title' => 'Fremder Galeriebaum',
                    'target_gallery_id' => $gallery->id,
                ])
                ->assertStatus(422)
                ->assertJsonValidationErrors('target_gallery_id');
        }

        $this->assertDatabaseCount('workflow_items', 0);
    }

    public function test_photo_job_count_null_is_rejected_but_explicit_zero_and_relationship_clearing_work(): void
    {
        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        $assignee = User::factory()->create(['brand' => Brand::B2B->value]);
        $gallery = Gallery::factory()->create(['brand' => Brand::B2B->value]);

        $this->withHeaders($this->headers($photographer))
            ->postJson('/api/management/workflow/photo-jobs', [
                'title' => 'Null zählt nicht',
                'total_count' => null,
                'selected_count' => null,
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['total_count', 'selected_count']);

        $created = $this->withHeaders($this->headers($photographer))
            ->postJson('/api/management/workflow/photo-jobs', [
                'title' => 'Null wird zu null',
                'total_count' => 0,
                'selected_count' => 0,
                'assignee_id' => $assignee->id,
                'target_gallery_id' => $gallery->id,
                'lightroom_catalog' => '2026-09',
                'notes' => 'wird gelöscht',
            ]);

        $created->assertStatus(201);
        $created->assertJsonPath('photo_job.total_count', 0);
        $created->assertJsonPath('photo_job.selected_count', 0);
        $id = $created->json('photo_job.id');

        $this->withHeaders($this->headers($photographer))
            ->putJson("/api/management/workflow/photo-jobs/{$id}", [
                'total_count' => 10,
                'selected_count' => 5,
            ])
            ->assertStatus(200)
            ->assertJsonPath('photo_job.total_count', 10)
            ->assertJsonPath('photo_job.selected_count', 5);

        $this->withHeaders($this->headers($photographer))
            ->putJson("/api/management/workflow/photo-jobs/{$id}", [
                'total_count' => null,
                'selected_count' => null,
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['total_count', 'selected_count']);

        $cleared = $this->withHeaders($this->headers($photographer))
            ->putJson("/api/management/workflow/photo-jobs/{$id}", [
                'total_count' => 0,
                'selected_count' => 0,
                'assignee_id' => null,
                'target_gallery_id' => null,
                'lightroom_catalog' => null,
                'notes' => null,
            ]);

        $cleared->assertStatus(200);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $id,
            'total_count' => 0,
            'selected_count' => 0,
            'assignee_id' => null,
            'target_gallery_id' => null,
            'lightroom_catalog' => null,
            'notes' => null,
        ]);
    }

    public function test_legacy_photo_job_model_still_rejects_null_counters_outside_http_validation(): void
    {
        $owner = $this->userWithRole('photographer', Brand::B2B->value);

        $this->expectException(\InvalidArgumentException::class);
        PhotoJob::create([
            'brand' => Brand::B2B,
            'owner_id' => $owner->id,
            'title' => 'Direkter Null-Write',
            'total_count' => null,
        ]);
    }

    public function test_relationship_updates_are_scoped_without_blocking_explicit_null_clearing(): void
    {
        $admin = $this->userWithRole('admin', Brand::B2B->value);
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
        ]);
        $foreignAssignee = User::factory()->create(['brand' => self::OTHER_BRAND]);

        $this->withHeaders($this->headers($admin))
            ->putJson("/api/management/workflow/projects/{$item->id}", [
                'assignee_id' => $foreignAssignee->id,
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors('assignee_id');

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'assignee_id' => null]);

        $this->withHeaders($this->headers($admin))
            ->putJson("/api/management/workflow/projects/{$item->id}", [
                'assignee_id' => null,
            ])
            ->assertStatus(200);

        $photographer = $this->userWithRole('photographer', Brand::B2B->value);
        $photoItem = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'photo_status' => 'importiert',
        ]);
        $foreignGallery = Gallery::factory()->create(['brand' => self::OTHER_BRAND]);

        $this->withHeaders($this->headers($photographer))
            ->putJson("/api/management/workflow/photo-jobs/{$photoItem->id}", [
                'target_gallery_id' => $foreignGallery->id,
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors('target_gallery_id');

        $this->assertNull($photoItem->fresh()->target_gallery_id);
    }

    public function test_handoff_rejects_an_already_handed_off_item_without_creating_another(): void
    {
        $superAdmin = $this->userWithRole('super_admin', null);
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'photo_status' => 'importiert',
        ]);

        $this->withHeaders($this->headers($superAdmin))
            ->postJson("/api/management/workflow/projects/{$item->id}/handoff")
            ->assertStatus(422);

        $this->assertDatabaseCount('workflow_items', 1);
    }

    public function test_boards_exclude_foreign_and_null_brand_items_from_cross_brand_reads(): void
    {
        $superAdmin = $this->userWithRole('super_admin', null);
        $activeProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
        ]);
        WorkflowItem::factory()->create([
            'brand' => self::OTHER_BRAND,
            'owner_id' => $superAdmin->id,
        ]);
        WorkflowItem::factory()->create([
            'brand' => null,
            'owner_id' => $superAdmin->id,
        ]);

        $activeJob = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => null,
            'photo_status' => 'importiert',
        ]);
        WorkflowItem::factory()->create([
            'brand' => self::OTHER_BRAND,
            'owner_id' => $superAdmin->id,
            'project_status' => null,
            'photo_status' => 'importiert',
        ]);
        WorkflowItem::factory()->create([
            'brand' => null,
            'owner_id' => $superAdmin->id,
            'project_status' => null,
            'photo_status' => 'importiert',
        ]);

        $projects = $this->withHeaders($this->headers($superAdmin))
            ->getJson('/api/management/workflow/projects')
            ->assertOk()
            ->json('projects');
        $photoJobs = $this->withHeaders($this->headers($superAdmin))
            ->getJson('/api/management/workflow/photo-jobs')
            ->assertOk()
            ->json('photo_jobs');

        $this->assertSame([$activeProject->id], array_column($projects, 'id'));
        $this->assertSame([$activeJob->id], array_column($photoJobs, 'id'));
    }

    public function test_null_brand_non_super_admin_cannot_enter_a_board(): void
    {
        $admin = $this->userWithRole('admin', null);

        // JWT's login() leaves the reserved null-brand actor cached on the
        // guard, so legacy reaches the middleware (403). Sanctum resolves from
        // the token and refuses the actor at guard level (401). Both deny.
        $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')
            ->assertStatus(config('auth.migration.driver') === 'sanctum' ? 401 : 403);
    }

    public function test_brand_bound_actor_cannot_use_a_board_for_another_brand(): void
    {
        $admin = $this->userWithRole('admin', self::OTHER_BRAND);
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
        ]);

        $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')
            ->assertStatus(403);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id]);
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
