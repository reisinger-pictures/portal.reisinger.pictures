<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowItem;

/**
 * Handoff Projekt → Foto (Test-Audit #500).
 *
 * Die gemeinsame Richtungs-Mechanik (nur Super-Admin, Brand-Scope, 401/403/404,
 * zweiter Handoff) liegt in {@see HandoffDirectionTestCase}; hier bleibt die
 * Aktivierung der Foto-Spur samt Positions-Normalisierung.
 */
class ProjectHandoffTest extends HandoffDirectionTestCase
{
    protected function handoffUrlForId(string $id): string
    {
        return "/api/management/workflow/projects/{$id}/handoff";
    }

    protected function handoffItem(User $owner, array $attributes = []): WorkflowItem
    {
        return WorkflowItem::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'owner_id' => $owner->id,
            'name' => 'Testkunde',
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
        ], $attributes));
    }

    protected function handoffTargetColumn(): string
    {
        return 'photo_status';
    }

    public function test_super_admin_handoff_activates_photo_track_on_the_same_item(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin);

        $response = $this->postHandoff($superAdmin, $item);

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.name', $item->name);
        $response->assertJsonPath('photo_job.status', PhotoJobStatus::initial()->value);
        $response->assertJsonPath('photo_job.owner.id', $superAdmin->id);
        $response->assertJsonPath('photo_job.id', $item->id);
        $response->assertJsonPath('photo_job.other_track_status', ProjectStatus::BEAUFTRAGT->value);

        $this->assertDatabaseCount('workflow_items', 1);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'brand' => Brand::B2B->value,
            'name' => 'Testkunde',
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
        $project = $this->handoffItem($superAdmin);

        $response = $this->postHandoff($superAdmin, $project);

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

        $this->postHandoff($superAdmin, $handoff)->assertStatus(201);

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
        $project = $this->handoffItem($superAdmin);

        $response = $this->postHandoff($superAdmin, $project);

        $response->assertStatus(201);
        $response->assertJsonPath('photo_job.position', 0);
        $this->assertDatabaseHas('workflow_items', ['id' => $otherJob->id, 'photo_position' => 7]);
    }

    public function test_handoff_does_not_change_project_status(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $project = $this->handoffItem($superAdmin);

        $this->postHandoff($superAdmin, $project)->assertStatus(201);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
        ]);
    }

    public function test_handoff_rejects_a_completed_project(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin, [
            'project_status' => ProjectStatus::ABGESCHLOSSEN->value,
        ]);

        $response = $this->postHandoff($superAdmin, $item);

        $response->assertStatus(422);
        $this->assertSame('photo_track_disabled', $response->json('message'));
        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'photo_status' => null]);
    }
}
