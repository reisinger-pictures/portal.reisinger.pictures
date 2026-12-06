<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class CleanupBoardItemsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function backdate(Model $model, int $days): void
    {
        $model->updated_at = now()->subDays($days);
        $model->saveQuietly();
    }

    public function test_old_completed_project_is_deleted(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
        ]);
        $this->backdate($item, 40);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
    }

    public function test_old_storniert_project_is_deleted(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::STORNIERT->value,
        ]);
        $this->backdate($item, 40);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
    }

    public function test_bezahlt_is_not_a_cleanup_candidate(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::BEZAHLT->value,
        ]);
        $this->backdate($item, 100);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id]);
    }

    public function test_old_exportiert_photo_track_is_deleted(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'exportiert',
        ]);
        $this->backdate($item, 40);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
    }

    public function test_old_abgebrochen_photo_track_is_deleted(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'abgebrochen',
        ]);
        $this->backdate($item, 40);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
    }

    public function test_item_final_on_both_tracks_is_deleted_once(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'photo_status' => 'exportiert',
        ]);
        $this->backdate($item, 40);

        $this->artisan('app:cleanup-board-items')
            ->expectsOutputToContain('1 Workflow-Einträge')
            ->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
    }

    public function test_cleanup_keeps_workflow_events_after_hard_delete(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ANFRAGE->value,
        ]);
        WorkflowEvent::create([
            'track' => 'project',
            'item_id' => $item->id,
            'from_status' => null,
            'to_status' => ProjectStatus::ANFRAGE->value,
            'user_id' => null,
        ]);
        $item->project_status = ProjectStatus::ABGESCHLOSSEN->value;
        $item->saveQuietly();
        $this->backdate($item, 40);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
        $this->assertDatabaseHas('workflow_events', [
            'item_id' => $item->id,
            'track' => 'project',
            'to_status' => ProjectStatus::ANFRAGE->value,
        ]);
    }

    public function test_cleanup_reindexes_remaining_rows_after_deleting_holes(): void
    {
        $owner = User::factory()->create();

        $deletedProject = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 4,
        ]);
        $this->backdate($deletedProject, 40);

        $remainingProject = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 9,
        ]);

        $deletedPhoto = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 7,
        ]);
        $this->backdate($deletedPhoto, 40);

        $remainingPhoto = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 12,
        ]);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $deletedProject->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingProject->id, 'project_position' => 0]);
        $this->assertDatabaseMissing('workflow_items', ['id' => $deletedPhoto->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingPhoto->id, 'photo_position' => 0]);
    }

    public function test_cleanup_keeps_an_item_that_is_final_on_only_one_of_two_tracks(): void
    {
        $owner = User::factory()->create();
        $mixed = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => 'exportiert',
            'project_position' => 1,
            'photo_position' => 1,
        ]);
        $this->backdate($mixed, 40);

        $remainingProject = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => null,
            'project_position' => 6,
        ]);
        $remainingPhoto = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 9,
        ]);

        $this->artisan('app:cleanup-board-items')
            ->expectsOutputToContain('0 Workflow-Einträge')
            ->assertSuccessful();

        $this->assertDatabaseHas('workflow_items', [
            'id' => $mixed->id,
            'project_position' => 1,
            'photo_position' => 1,
        ]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingProject->id, 'project_position' => 6]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingPhoto->id, 'photo_position' => 9]);
    }

    public function test_cleanup_deletes_a_photo_only_exportiert_item_and_reindexes_its_column(): void
    {
        $owner = User::factory()->create();
        $deleted = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 5,
        ]);
        $this->backdate($deleted, 40);

        $remaining = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 9,
        ]);

        $this->artisan('app:cleanup-board-items')
            ->expectsOutputToContain('1 Workflow-Einträge')
            ->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $deleted->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remaining->id, 'photo_position' => 0]);
    }

    public function test_cleanup_deletes_a_final_on_both_tracks_item_once_and_reindexes_both_columns(): void
    {
        $owner = User::factory()->create();
        $deleted = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'photo_status' => 'exportiert',
            'project_position' => 4,
            'photo_position' => 7,
        ]);
        $this->backdate($deleted, 40);

        $remainingProject = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 11,
        ]);
        $remainingPhoto = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 13,
        ]);

        $this->artisan('app:cleanup-board-items')
            ->expectsOutputToContain('1 Workflow-Einträge')
            ->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $deleted->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingProject->id, 'project_position' => 0]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingPhoto->id, 'photo_position' => 0]);
    }

    public function test_cleanup_does_not_renumber_another_owner_s_board(): void
    {
        $owner = User::factory()->create();
        $otherOwner = User::factory()->create();
        $assignee = User::factory()->create();

        $deleted = WorkflowItem::factory()->create([
            'owner_id' => $owner->id,
            'assignee_id' => $assignee->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 4,
        ]);
        $this->backdate($deleted, 40);

        $otherRemaining = WorkflowItem::factory()->create([
            'owner_id' => $otherOwner->id,
            'assignee_id' => $assignee->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 9,
        ]);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $deleted->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $otherRemaining->id, 'project_position' => 9]);
    }

    public function test_cleanup_reindexes_only_deleted_owner_status_pairs(): void
    {
        $ownerA = User::factory()->create();
        $ownerB = User::factory()->create();

        $deletedACompleted = WorkflowItem::factory()->create([
            'owner_id' => $ownerA->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 4,
        ]);
        $this->backdate($deletedACompleted, 40);

        $deletedBCancelled = WorkflowItem::factory()->create([
            'owner_id' => $ownerB->id,
            'project_status' => ProjectStatus::STORNIERT->value,
            'project_position' => 8,
        ]);
        $this->backdate($deletedBCancelled, 40);

        $crossTimestamp = now()->subDays(2)->startOfSecond();
        $ownerACancelled = WorkflowItem::factory()->create([
            'owner_id' => $ownerA->id,
            'project_status' => ProjectStatus::STORNIERT->value,
            'project_position' => 11,
        ]);
        $ownerBCompleted = WorkflowItem::factory()->create([
            'owner_id' => $ownerB->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 13,
        ]);
        $ownerACancelled->updated_at = $crossTimestamp;
        $ownerACancelled->saveQuietly();
        $ownerBCompleted->updated_at = $crossTimestamp;
        $ownerBCompleted->saveQuietly();
        $ownerACancelledTimestamp = $ownerACancelled->fresh()->updated_at->toDateTimeString();
        $ownerBCompletedTimestamp = $ownerBCompleted->fresh()->updated_at->toDateTimeString();

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $deletedACompleted->id]);
        $this->assertDatabaseMissing('workflow_items', ['id' => $deletedBCancelled->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $ownerACancelled->id, 'project_position' => 11]);
        $this->assertDatabaseHas('workflow_items', ['id' => $ownerBCompleted->id, 'project_position' => 13]);
        $this->assertSame(
            $ownerACancelledTimestamp,
            $ownerACancelled->fresh()->updated_at->toDateTimeString(),
        );
        $this->assertSame(
            $ownerBCompletedTimestamp,
            $ownerBCompleted->fresh()->updated_at->toDateTimeString(),
        );
    }

    public function test_cleanup_handles_legacy_null_brand_rows_without_widening_the_active_board(): void
    {
        $owner = User::factory()->create();
        $deleted = WorkflowItem::factory()->create([
            'brand' => null,
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 5,
        ]);
        $this->backdate($deleted, 40);
        $remaining = WorkflowItem::factory()->create([
            'brand' => null,
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 9,
        ]);
        $deletedPhoto = WorkflowItem::factory()->create([
            'brand' => null,
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 7,
        ]);
        $this->backdate($deletedPhoto, 40);
        $remainingPhoto = WorkflowItem::factory()->create([
            'brand' => null,
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'exportiert',
            'photo_position' => 12,
        ]);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $deleted->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remaining->id, 'project_position' => 0]);
        $this->assertDatabaseMissing('workflow_items', ['id' => $deletedPhoto->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingPhoto->id, 'photo_position' => 0]);
    }

    public function test_cleanup_reindexes_only_the_affected_brand(): void
    {
        $activeProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 8,
        ]);
        $this->backdate($activeProject, 40);
        $remainingProject = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 11,
        ]);

        $foreignProject = WorkflowItem::factory()->create([
            'brand' => 'othr',
            'project_status' => ProjectStatus::ANFRAGE->value,
            'project_position' => 8,
        ]);
        $foreignRemainingProject = WorkflowItem::factory()->create([
            'brand' => 'othr',
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
            'project_position' => 11,
        ]);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $activeProject->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $remainingProject->id, 'project_position' => 11]);
        $this->assertDatabaseHas('workflow_items', ['id' => $foreignProject->id, 'project_position' => 8]);
        $this->assertDatabaseHas('workflow_items', ['id' => $foreignRemainingProject->id, 'project_position' => 11]);
    }

    public function test_young_terminal_item_is_kept(): void
    {
        $project = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
        ]);
        $this->backdate($project, 5);

        $photo = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'exportiert',
        ]);
        $this->backdate($photo, 5);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseHas('workflow_items', ['id' => $project->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $photo->id]);
    }

    public function test_exportiert_photo_job_older_than_grace_is_deleted(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'exportiert',
        ]);
        $this->backdate($item, 10);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseMissing('workflow_items', ['id' => $item->id]);
    }

    public function test_young_exportiert_photo_job_is_kept(): void
    {
        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'exportiert',
        ]);
        $this->backdate($item, 5);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id]);
    }

    public function test_old_active_status_item_is_kept(): void
    {
        $project = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ANFRAGE->value,
        ]);
        $this->backdate($project, 100);

        $photo = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'nicht_importiert',
        ]);
        $this->backdate($photo, 100);

        $this->artisan('app:cleanup-board-items')->assertSuccessful();

        $this->assertDatabaseHas('workflow_items', ['id' => $project->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $photo->id]);
    }

    public function test_command_prints_correct_counts(): void
    {
        $completed = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
        ]);
        $this->backdate($completed, 40);
        $cancelled = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => ProjectStatus::STORNIERT->value,
        ]);
        $this->backdate($cancelled, 40);
        $exported = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'exportiert',
        ]);
        $this->backdate($exported, 40);
        $active = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'project_status' => null,
            'photo_status' => 'nicht_importiert',
        ]);
        $this->backdate($active, 40);

        $this->artisan('app:cleanup-board-items')
            ->expectsOutputToContain('3 Workflow-Einträge')
            ->assertSuccessful();
    }

    public function test_command_runs_successfully_with_no_data(): void
    {
        $this->artisan('app:cleanup-board-items')
            ->expectsOutputToContain('0 Workflow-Einträge')
            ->assertSuccessful();
    }
}
