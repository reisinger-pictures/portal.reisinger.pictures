<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\ProjectStatus;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class WorkflowCrossTrackTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function superAdmin(): User
    {
        $user = User::factory()->create(['brand' => null]);
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return $user;
    }

    private function headers(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];
    }

    private function item(User $owner, array $attributes = []): WorkflowItem
    {
        return WorkflowItem::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'owner_id' => $owner->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => 'importiert',
        ], $attributes));
    }

    public function test_storniert_clears_photo_track_and_logs_both_changes(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin);

        $response = $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'storniert',
                'position' => 0,
            ]);

        $response->assertStatus(200);
        $response->assertJsonPath('project.other_track_status', null);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => 'storniert',
            'photo_status' => null,
        ]);
        $this->assertSame(
            [
                ['track' => 'project', 'from_status' => 'beauftragt', 'to_status' => 'storniert'],
                ['track' => 'photo', 'from_status' => 'importiert', 'to_status' => null],
            ],
            WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')
                ->get(['track', 'from_status', 'to_status'])->toArray(),
        );
        $this->assertCount(0, $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs'));
    }

    public function test_abgeschlossen_clears_photo_track_and_disables_further_photo_moves(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin);

        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'abgeschlossen',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => 'abgeschlossen',
            'photo_status' => null,
        ]);

        // A legacy/inconsistent row can still carry both tracks. The photo
        // board sees it, but the transition guard refuses the photo move.
        $inconsistent = $this->item($admin, [
            'project_status' => 'abgeschlossen',
            'photo_status' => 'importiert',
        ]);
        $blocked = $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/photo-jobs/{$inconsistent->id}/move", [
                'status' => 'culling',
                'position' => 0,
            ]);
        $blocked->assertStatus(422);
        $blocked->assertJsonPath('message', 'photo_track_disabled');
        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'photo_status' => null]);
        $this->assertDatabaseHas('workflow_items', ['id' => $inconsistent->id, 'photo_status' => 'importiert']);
    }

    public function test_abgebrochen_clears_project_track_and_logs_both_changes(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin);

        $response = $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/photo-jobs/{$item->id}/move", [
                'status' => 'abgebrochen',
                'position' => 0,
            ]);

        $response->assertStatus(200);
        $response->assertJsonPath('photo_job.other_track_status', null);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => null,
            'photo_status' => 'abgebrochen',
        ]);
        $this->assertSame(
            [
                ['track' => 'photo', 'from_status' => 'importiert', 'to_status' => 'abgebrochen'],
                ['track' => 'project', 'from_status' => 'beauftragt', 'to_status' => null],
            ],
            WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')
                ->get(['track', 'from_status', 'to_status'])->toArray(),
        );
        $this->assertCount(0, $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')->json('projects'));
    }

    public function test_project_move_keeps_both_track_columns_dense_for_a_two_track_item(): void
    {
        $admin = $this->superAdmin();
        $this->item($admin, [
            'project_status' => null,
            'photo_status' => 'importiert',
            'photo_position' => 0,
        ]);
        $this->item($admin, [
            'project_status' => null,
            'photo_status' => 'importiert',
            'photo_position' => 1,
        ]);
        $this->item($admin, [
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => null,
            'project_position' => 0,
        ]);
        $twoTrack = $this->item($admin, ['project_position' => 4, 'photo_position' => 2]);
        $this->item($admin, [
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => null,
            'project_position' => 2,
        ]);

        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$twoTrack->id}/move", [
                'status' => ProjectStatus::BEAUFTRAGT->value,
                'position' => 1,
            ])
            ->assertStatus(200);

        $positions = static fn (string $statusColumn, string $positionColumn): array => WorkflowItem::query()
            ->where('brand', Brand::B2B->value)
            ->where('owner_id', $admin->id)
            ->whereNotNull($statusColumn)
            ->orderBy($positionColumn)
            ->pluck($positionColumn)
            ->map(static fn ($position): int => (int) $position)
            ->all();

        $this->assertSame([0, 1, 2], $positions('project_status', 'project_position'));
        $this->assertSame([0, 1, 2], $positions('photo_status', 'photo_position'));
        $this->assertDatabaseHas('workflow_items', [
            'id' => $twoTrack->id,
            'project_status' => ProjectStatus::BEAUFTRAGT->value,
            'photo_status' => 'importiert',
            'project_position' => 1,
            'photo_position' => 2,
        ]);
    }

    public function test_bezahlt_keeps_the_photo_track(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin);

        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'bezahlt',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => 'bezahlt',
            'photo_status' => 'importiert',
        ]);
    }

    public function test_delete_from_project_board_removes_both_tracks_and_reindexes_photo_column(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin, ['photo_status' => 'importiert', 'project_position' => 0, 'photo_position' => 0]);
        $other = $this->item($admin, [
            'project_status' => ProjectStatus::ANFRAGE->value,
            'photo_status' => 'importiert',
            'project_position' => 1,
            'photo_position' => 1,
        ]);
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'angebot',
                'position' => 0,
            ])
            ->assertStatus(200);

        $this->withHeaders($this->headers($admin))
            ->deleteJson("/api/management/workflow/projects/{$item->id}")
            ->assertStatus(200);

        $this->assertSoftDeleted('workflow_items', ['id' => $item->id]);
        $this->assertNull(WorkflowItem::query()->find($item->id));
        $this->assertDatabaseHas('workflow_items', ['id' => $other->id, 'photo_position' => 0]);
        $this->assertDatabaseHas('workflow_events', ['item_id' => $item->id, 'track' => 'project']);
    }

    public function test_delete_from_photo_board_removes_both_tracks_and_reindexes_project_column(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin, ['project_position' => 0, 'photo_position' => 0]);
        $other = $this->item($admin, ['project_status' => ProjectStatus::BEAUFTRAGT->value, 'project_position' => 1, 'photo_position' => 1]);

        $this->withHeaders($this->headers($admin))
            ->deleteJson("/api/management/workflow/photo-jobs/{$item->id}")
            ->assertStatus(200);

        $this->assertSoftDeleted('workflow_items', ['id' => $item->id]);
        $this->assertDatabaseHas('workflow_items', ['id' => $other->id, 'project_position' => 0]);
        $this->assertCount(1, $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')->json('projects'));
    }

    public function test_status_updates_via_put_write_events_but_position_only_moves_do_not(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin, ['photo_status' => null]);

        $this->withHeaders($this->headers($admin))
            ->putJson("/api/management/workflow/projects/{$item->id}", ['status' => 'angebot'])
            ->assertStatus(200);
        $this->withHeaders($this->headers($admin))
            ->putJson("/api/management/workflow/projects/{$item->id}", ['notes' => 'nur Notiz'])
            ->assertStatus(200);
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'angebot',
                'position' => 0,
            ])
            ->assertStatus(200);

        $events = WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')->get();
        $this->assertCount(1, $events);
        $this->assertSame('project', $events->first()->track);
        $this->assertSame('beauftragt', $events->first()->from_status);
        $this->assertSame('angebot', $events->first()->to_status);
        $this->assertSame($admin->id, $events->first()->user_id);
    }

    public function test_payload_exposes_only_the_events_of_its_track_in_id_order(): void
    {
        $admin = $this->superAdmin();
        $item = $this->item($admin);

        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'rechnung',
                'position' => 0,
            ])
            ->assertStatus(200);
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                'status' => 'bezahlt',
                'position' => 0,
            ])
            ->assertStatus(200);

        $projects = $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')->json('projects');
        $photoJobs = $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');

        $this->assertSame(
            [['beauftragt', 'rechnung'], ['rechnung', 'bezahlt']],
            array_map(static fn (array $event): array => [$event['from_status'], $event['to_status']], $projects[0]['events']),
        );
        $this->assertSame('project', $projects[0]['events'][0]['track']);
        $this->assertSame($admin->name, $projects[0]['events'][0]['user_name']);
        $this->assertSame(
            ['id', 'track', 'from_status', 'to_status', 'user_name', 'created_at'],
            array_keys($projects[0]['events'][0]),
        );

        // No project move wrote a photo event; the photo board still shows the
        // item and only its own (initially empty) event list.
        $this->assertCount(1, $photoJobs);
        $this->assertSame([], $photoJobs[0]['events']);
        $this->assertSame('bezahlt', $photoJobs[0]['other_track_status']);
    }

    public function test_a_move_in_one_track_leaves_positions_in_the_other_track_unchanged(): void
    {
        $admin = $this->superAdmin();
        $first = $this->item($admin, ['project_position' => 0, 'photo_position' => 0]);
        $second = $this->item($admin, ['project_position' => 1, 'photo_position' => 1]);
        $third = $this->item($admin, ['project_position' => 2, 'photo_position' => 2]);

        $photoBefore = $this->trackPositions('photo_position');
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/projects/{$third->id}/move", [
                'status' => ProjectStatus::BEAUFTRAGT->value,
                'position' => 0,
            ])
            ->assertStatus(200)
            ->assertJsonPath('project.position', 0);

        // Creation order is first, second, third: the pin moved third to 0,
        // pushing the other two one slot back. Photo positions are untouched.
        $this->assertSame([1, 2, 0], $this->trackPositions('project_position'));
        $this->assertSame($photoBefore, $this->trackPositions('photo_position'));
        $this->assertSame(2, (int) $third->fresh()->photo_position);

        $projectAfterMove = $this->trackPositions('project_position');
        $this->withHeaders($this->headers($admin))
            ->patchJson("/api/management/workflow/photo-jobs/{$first->id}/move", [
                'status' => 'importiert',
                'position' => 2,
            ])
            ->assertStatus(200)
            ->assertJsonPath('photo_job.position', 2);

        $this->assertSame($projectAfterMove, $this->trackPositions('project_position'));
        $this->assertSame(1, (int) $first->fresh()->project_position);
        $this->assertSame(2, (int) $second->fresh()->project_position);
        $this->assertSame(0, (int) $third->fresh()->project_position);
        $this->assertSame([2, 0, 1], $this->trackPositions('photo_position'));
    }

    /** @return list<int> */
    private function trackPositions(string $column): array
    {
        return WorkflowItem::query()
            ->where('brand', Brand::B2B->value)
            ->orderBy('id')
            ->pluck($column)
            ->map(static fn (mixed $position): int => (int) $position)
            ->all();
    }
}
