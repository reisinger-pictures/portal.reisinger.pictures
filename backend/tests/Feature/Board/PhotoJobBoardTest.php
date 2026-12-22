<?php

namespace Tests\Feature\Board;

use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\LightroomCatalog;
use App\Models\User;
use App\Models\WorkflowItem;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;

/**
 * Foto-Board: die Spur-spezifischen Fälle (Test-Audit #500).
 *
 * Die gespiegelten CRUD-/Move-/Positions-/Transitions-Fälle liegen im
 * gemeinsamen Gerüst {@see BoardTrackTestCase}; hier bleibt, was nur das
 * Foto-Board entscheidet: das Rollen-Gate (Admin darf nicht), die
 * Legacy-Status des in:-Orakels und die Lightroom-Katalog-Sichtbarkeit.
 */
class PhotoJobBoardTest extends BoardTrackTestCase
{
    protected function boardPath(): string
    {
        return '/api/management/workflow/photo-jobs';
    }

    protected function boardResponseKey(): string
    {
        return 'photo_jobs';
    }

    protected function boardItemResponseKey(): string
    {
        return 'photo_job';
    }

    protected function boardTrack(): string
    {
        return 'photo';
    }

    protected function boardStatusColumn(): string
    {
        return 'photo_status';
    }

    protected function boardPositionColumn(): string
    {
        return 'photo_position';
    }

    protected function boardInversePositionColumn(): string
    {
        return 'project_position';
    }

    protected function boardInverseStatusColumn(): string
    {
        return 'project_status';
    }

    protected function boardInverseStatus(): string
    {
        return ProjectStatus::initial()->value;
    }

    protected function boardRole(): string
    {
        return 'photographer';
    }

    protected function boardInitialStatus(): string
    {
        return PhotoJobStatus::initial()->value;
    }

    protected function boardSecondStatus(): string
    {
        return PhotoJobStatus::CULLING->value;
    }

    protected function boardUpdateStatus(): string
    {
        return PhotoJobStatus::EXPORTIERT->value;
    }

    protected function boardTerminalStatus(): string
    {
        return PhotoJobStatus::ABGEBROCHEN->value;
    }

    protected function boardUpdatePayload(): array
    {
        return ['name' => 'Neuer Titel', 'total_count' => 1200, 'lightroom_catalog' => '2026-08'];
    }

    protected function assertBoardUpdateApplied(TestResponse $response, WorkflowItem $item): void
    {
        $response->assertJsonPath('photo_job.total_count', 1200);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'total_count' => 1200,
        ]);
    }

    public function test_admin_cannot_access_photo_jobs(): void
    {
        $admin = $this->createUserWithRole('admin');

        $this->boardIndex($admin)->assertStatus(403);
    }

    public function test_admin_cannot_update_photo_jobs(): void
    {
        $admin = $this->createUserWithRole('admin');
        $photoJob = $this->boardItem($admin);

        $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($photoJob->id), [
            'name' => 'Hijack',
        ])->assertStatus(403);
    }

    /**
     * Ein Test für das in:-Orakel der Legacy-Status: `shooting`, `export` und
     * `veroeffentlicht` sind weder speicherbar noch per Move/Update setzbar.
     *
     * @return array<string, array{0: string, 1: string}>
     */
    public static function legacyStatusCases(): array
    {
        $cases = [];

        foreach (['shooting', 'export', 'veroeffentlicht'] as $legacy) {
            foreach (['move', 'store', 'update'] as $endpoint) {
                $cases["{$endpoint}: {$legacy}"] = [$endpoint, $legacy];
            }
        }

        return $cases;
    }

    #[DataProvider('legacyStatusCases')]
    public function test_legacy_statuses_are_rejected_with_422(string $endpoint, string $legacy): void
    {
        $photographer = $this->createBoardUser();
        $headers = $this->authHeaders($photographer);
        $item = $this->boardItem($photographer);

        $response = match ($endpoint) {
            'move' => $this->withHeaders($headers)->patchJson($this->boardUrl($item->id, '/move'), [
                'status' => $legacy,
                'position' => 0,
            ]),
            'store' => $this->withHeaders($headers)->postJson($this->boardPath(), [
                'name' => 'Legacy',
                'status' => $legacy,
            ]),
            'update' => $this->withHeaders($headers)->putJson($this->boardUrl($item->id), [
                'status' => $legacy,
            ]),
        };

        $response->assertStatus(422);
    }

    public function test_index_flags_catalog_as_mine_when_in_viewers_own_catalogs(): void
    {
        $superAdmin = $this->createSuperAdmin();

        LightroomCatalog::factory()->create(['user_id' => $superAdmin->id, 'name' => '2026-08']);
        $this->boardItem($superAdmin, ['lightroom_catalog' => '2026-08']);

        $response = $this->boardIndex($superAdmin);
        $response->assertStatus(200);
        $this->assertTrue($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
        $this->assertSame('2026-08', $response->json('photo_jobs.0.lightroom_catalog'));
    }

    public function test_index_flags_catalog_as_not_mine_when_foreign(): void
    {
        $photographer = $this->createBoardUser();

        LightroomCatalog::factory()->create(['user_id' => $photographer->id, 'name' => '2026-07']);
        $this->boardItem($photographer, ['lightroom_catalog' => '2026-08']);

        $response = $this->boardIndex($photographer);
        $response->assertStatus(200);
        $this->assertFalse($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
    }

    public function test_super_admin_without_own_catalogs_gets_flag_false_and_raw_name_kept(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $otherUser = User::factory()->create();

        LightroomCatalog::factory()->create(['user_id' => $otherUser->id, 'name' => '2026-08']);
        $this->boardItem($otherUser, ['lightroom_catalog' => '2026-08']);

        $response = $this->boardIndex($superAdmin);
        $response->assertStatus(200);

        $this->assertFalse($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
        $this->assertSame('2026-08', $response->json('photo_jobs.0.lightroom_catalog'));
    }

    public function test_index_flags_null_catalog_as_not_mine(): void
    {
        $photographer = $this->createBoardUser();

        $this->boardItem($photographer, ['lightroom_catalog' => null]);

        $response = $this->boardIndex($photographer);
        $response->assertStatus(200);
        $this->assertFalse($response->json('photo_jobs.0.lightroom_catalog_is_mine'));
    }

    public function test_store_and_update_set_privacy_flag_on_single_job(): void
    {
        $photographer = $this->createBoardUser();

        LightroomCatalog::factory()->create(['user_id' => $photographer->id, 'name' => '2026-08']);

        $store = $this->withHeaders($this->authHeaders($photographer))->postJson($this->boardPath(), [
            'name' => 'Hochzeit Paar',
            'lightroom_catalog' => '2026-08',
        ]);
        $store->assertStatus(201);
        $store->assertJsonPath('photo_job.lightroom_catalog_is_mine', true);

        $id = $store->json('photo_job.id');

        $update = $this->withHeaders($this->authHeaders($photographer))->putJson($this->boardUrl($id), [
            'lightroom_catalog' => 'fremder-katalog',
        ]);
        $update->assertStatus(200);
        $update->assertJsonPath('photo_job.lightroom_catalog_is_mine', false);
        $update->assertJsonPath('photo_job.lightroom_catalog', 'fremder-katalog');
    }

    public function test_move_sets_privacy_flag_on_single_job(): void
    {
        $photographer = $this->createBoardUser();

        $photoJob = $this->boardItem($photographer, ['lightroom_catalog' => '2026-08']);

        $response = $this->withHeaders($this->authHeaders($photographer))->patchJson($this->boardUrl($photoJob->id, '/move'), [
            'status' => $this->boardSecondStatus(),
            'position' => 0,
        ]);

        $response->assertStatus(200);
        $this->assertFalse($response->json('photo_job.lightroom_catalog_is_mine'));
    }
}
