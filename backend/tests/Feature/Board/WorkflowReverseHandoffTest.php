<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;

/**
 * Handoff Foto → Projekt (Test-Audit #500).
 *
 * Die gemeinsame Richtungs-Mechanik (nur Super-Admin, Brand-Scope, 401/403/404,
 * zweiter Handoff) liegt in {@see HandoffDirectionTestCase}; hier bleibt die
 * Aktivierung der Projekt-Spur, der optionale Zielstatus und das Leeren der
 * Foto-Spur bei Endstatus.
 */
class WorkflowReverseHandoffTest extends HandoffDirectionTestCase
{
    protected function handoffUrlForId(string $id): string
    {
        return "/api/management/workflow/photo-jobs/{$id}/handoff";
    }

    protected function handoffItem(User $owner, array $attributes = []): WorkflowItem
    {
        return WorkflowItem::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => PhotoJobStatus::IMPORTIERT->value,
            'photo_position' => 0,
        ], $attributes));
    }

    protected function handoffTargetColumn(): string
    {
        return 'project_status';
    }

    public function test_super_admin_handoff_activates_project_track_on_the_same_item(): void
    {
        $superAdmin = $this->createSuperAdmin();
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $superAdmin->id,
            'project_status' => ProjectStatus::initial()->value,
            'project_position' => 0,
        ]);
        $item = $this->handoffItem($superAdmin, ['name' => 'Hochzeit Sommer']);

        $response = $this->postHandoff($superAdmin, $item);

        $response->assertStatus(201);
        $response->assertJsonPath('project.id', $item->id);
        $response->assertJsonPath('project.status', ProjectStatus::initial()->value);
        $response->assertJsonPath('project.position', 1);
        $response->assertJsonPath('project.other_track_status', 'importiert');

        $this->assertDatabaseCount('workflow_items', 2);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => 'anfrage',
            'project_position' => 1,
            'photo_status' => 'importiert',
            'photo_position' => 0,
        ]);
        $this->assertSame(
            [[
                'track' => 'project',
                'from_status' => null,
                'to_status' => 'anfrage',
                'user_id' => $superAdmin->id,
            ]],
            WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')
                ->get(['track', 'from_status', 'to_status', 'user_id'])->toArray(),
        );
        $this->assertCount(1, $this->withHeaders($this->authHeaders($superAdmin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs'));
        $this->assertCount(2, $this->withHeaders($this->authHeaders($superAdmin))
            ->getJson('/api/management/workflow/projects')->json('projects'));
    }

    public function test_optional_status_is_honored_and_photo_status_stays_unchanged(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin, ['photo_status' => 'culling']);

        $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson($this->handoffUrl($item), ['status' => 'bezahlt'])
            ->assertStatus(201)
            ->assertJsonPath('project.status', 'bezahlt');

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => 'bezahlt',
            'photo_status' => 'culling',
        ]);
    }

    public function test_handoff_with_storniert_clears_the_photo_track(): void
    {
        $this->assert_final_project_status_clears_photo_track(ProjectStatus::STORNIERT);
    }

    public function test_handoff_with_abgeschlossen_clears_the_photo_track(): void
    {
        $this->assert_final_project_status_clears_photo_track(ProjectStatus::ABGESCHLOSSEN);
    }

    private function assert_final_project_status_clears_photo_track(ProjectStatus $status): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin, ['photo_status' => PhotoJobStatus::IMPORTIERT->value]);

        $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson($this->handoffUrl($item), ['status' => $status->value])
            ->assertStatus(201)
            ->assertJsonPath('project.status', $status->value)
            ->assertJsonPath('project.other_track_status', null);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => $status->value,
            'photo_status' => null,
        ]);
        $this->assertSame([
            ['track' => 'project', 'from_status' => null, 'to_status' => $status->value, 'user_id' => $superAdmin->id],
            ['track' => 'photo', 'from_status' => 'importiert', 'to_status' => null, 'user_id' => $superAdmin->id],
        ], WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')
            ->get(['track', 'from_status', 'to_status', 'user_id'])->toArray());

        $photoJobs = $this->withHeaders($this->authHeaders($superAdmin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');
        $this->assertNotContains($item->id, array_column($photoJobs, 'id'));
        $projects = $this->withHeaders($this->authHeaders($superAdmin))
            ->getJson('/api/management/workflow/projects')->json('projects');
        $this->assertContains($item->id, array_column($projects, 'id'));
    }

    public function test_payloads_keep_their_domain_fields_separate_after_handoff(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin, [
            'name' => 'Vertraulich',
            'client_name' => 'Vertraulich',
            'email' => 'geheim@example.com',
            'price_cents' => 12345,
            'payment_status' => 'open',
        ]);

        $project = $this->withHeaders($this->authHeaders($superAdmin))
            ->postJson($this->handoffUrl($item))
            ->json('project');

        foreach (['title', 'lightroom_catalog', 'total_count', 'selected_count', 'target_gallery_id'] as $key) {
            $this->assertArrayNotHasKey($key, $project);
        }
        $this->assertSame('Vertraulich', $project['name']);

        $jobs = $this->withHeaders($this->authHeaders($superAdmin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');

        foreach (['client_name', 'email', 'phone', 'package', 'price_cents', 'payment_status'] as $key) {
            $this->assertArrayNotHasKey($key, $jobs[0]);
        }
        $this->assertSame('anfrage', $jobs[0]['other_track_status']);
    }
}
