<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\CreatesWorkflowUsers;
use Tests\TestCase;

/**
 * Das gemeinsame Gerüst der beiden Workflow-Boards (Test-Audit #500).
 *
 * Projekt- und Foto-Board sind zwei Spuren desselben Modells: dieselben CRUD-,
 * Move- und Positions-Services, nur mit eigener Status-/Positions-Spalte,
 * eigenem Track-Namen, eigener Board-Rolle und anderem Response-Key. Die
 * gespiegelten Fälle stehen deshalb hier einmal; jede konkrete Klasse liefert
 * nur ihre Track-Konfiguration und behält ihre spur-spezifischen Tests.
 *
 * Die geerbten Assertions nennen Track und Rolle in ihren Meldungen; die
 * Fehlerausgabe zeigt weiterhin den konkreten Klassen- und Testnamen
 * (`ProjectBoardTest::test_move_...` bzw. `PhotoJobBoardTest::test_move_...`),
 * damit Track und Rolle erkennbar bleiben.
 */
abstract class BoardTrackTestCase extends TestCase
{
    use CreatesWorkflowUsers;
    use RefreshDatabase;

    /** Der Pfad des Boards, z. B. `/api/management/workflow/projects`. */
    abstract protected function boardPath(): string;

    /** Der Response-Key der Liste, z. B. `projects`. */
    abstract protected function boardResponseKey(): string;

    /** Der Response-Key eines einzelnen Eintrags, z. B. `project`. */
    abstract protected function boardItemResponseKey(): string;

    /** Der Track-Name in `workflow_events.track`, z. B. `project`. */
    abstract protected function boardTrack(): string;

    /** Die Status-Spalte des Boards, z. B. `project_status`. */
    abstract protected function boardStatusColumn(): string;

    /** Die Positions-Spalte des Boards, z. B. `project_position`. */
    abstract protected function boardPositionColumn(): string;

    /** Die Positions-Spalte der anderen Spur, die unberührt bleiben muss. */
    abstract protected function boardInversePositionColumn(): string;

    /** Die Status-Spalte der anderen Spur, nur zum Befüllen der Fixtur. */
    abstract protected function boardInverseStatusColumn(): string;

    /** Der Status, mit dem die andere Spur in den Positions-Tests belegt wird. */
    abstract protected function boardInverseStatus(): string;

    /** Die Rolle, die das Board bedienen darf (`admin` bzw. `photographer`). */
    abstract protected function boardRole(): string;

    abstract protected function boardInitialStatus(): string;

    abstract protected function boardSecondStatus(): string;

    abstract protected function boardUpdateStatus(): string;

    abstract protected function boardTerminalStatus(): string;

    /** @return array<string, mixed> */
    abstract protected function boardUpdatePayload(): array;

    abstract protected function assertBoardUpdateApplied(TestResponse $response, WorkflowItem $item): void;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    protected function createBoardUser(): User
    {
        return $this->createUserWithRole($this->boardRole());
    }

    /** @param array<string, mixed> $attributes */
    protected function boardItem(User $owner, array $attributes = []): WorkflowItem
    {
        return WorkflowItem::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'owner_id' => $owner->id,
            $this->boardStatusColumn() => $this->boardInitialStatus(),
        ], $attributes));
    }

    protected function boardUrl(?string $id = null, string $suffix = ''): string
    {
        return $this->boardPath().($id === null ? '' : "/{$id}{$suffix}");
    }

    protected function boardIndex(User $user): TestResponse
    {
        return $this->withHeaders($this->authHeaders($user))->getJson($this->boardPath());
    }

    /**
     * Eine Meldung, die bei einem Fehlschlag sofort sagt, welche Spur und
     * welche Rolle betroffen sind.
     */
    protected function boardContext(string $detail): string
    {
        return "{$this->boardTrack()}-Track ({$this->boardRole()}): {$detail}";
    }

    public function test_super_admin_sees_all_items(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $otherUser = User::factory()->create();

        $this->boardItem($superAdmin);
        $this->boardItem($otherUser);

        $response = $this->boardIndex($superAdmin);

        $response->assertStatus(200);
        $this->assertCount(2, $response->json($this->boardResponseKey()), $this->boardContext('Super-Admin sieht alle Einträge.'));
    }

    public function test_role_scoped_user_sees_only_own_and_assignee_items(): void
    {
        $owner = $this->createBoardUser();
        $otherUser = User::factory()->create();

        $this->boardItem($owner);
        $this->boardItem($otherUser);
        $this->boardItem($otherUser, ['assignee_id' => $owner->id]);

        $response = $this->boardIndex($owner);

        $response->assertStatus(200);
        $this->assertCount(2, $response->json($this->boardResponseKey()), $this->boardContext('Nur eigene und zugewiesene Einträge.'));
    }

    public function test_store_sets_owner_and_initial_status_and_position(): void
    {
        $user = $this->createBoardUser();

        $response = $this->withHeaders($this->authHeaders($user))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
            'email' => 'kunde@example.com',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath($this->boardItemResponseKey().'.owner.id', $user->id);
        $response->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardInitialStatus());
        $this->assertDatabaseHas('workflow_items', [
            'brand' => Brand::B2B->value,
            'owner_id' => $user->id,
            $this->boardStatusColumn() => $this->boardInitialStatus(),
            $this->boardPositionColumn() => 0,
        ]);
    }

    public function test_store_persists_notes(): void
    {
        $user = $this->createBoardUser();

        $response = $this->withHeaders($this->authHeaders($user))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
            'notes' => 'Erste interne Notiz',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath($this->boardItemResponseKey().'.notes', 'Erste interne Notiz');
        $this->assertDatabaseHas('workflow_items', [
            'name' => 'Testkunde',
            'notes' => 'Erste interne Notiz',
        ]);
    }

    public function test_update_overwrites_and_clears_notes(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user, ['notes' => 'Alte Notiz']);

        $overwrite = $this->withHeaders($this->authHeaders($user))->putJson($this->boardUrl($item->id), [
            'notes' => 'Neue Notiz',
        ]);
        $overwrite->assertStatus(200);
        $overwrite->assertJsonPath($this->boardItemResponseKey().'.notes', 'Neue Notiz');
        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'notes' => 'Neue Notiz']);

        $clear = $this->withHeaders($this->authHeaders($user))->putJson($this->boardUrl($item->id), [
            'notes' => null,
        ]);
        $clear->assertStatus(200);
        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'notes' => null]);
    }

    public function test_move_changes_status_and_records_workflow_event(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $response = $this->withHeaders($this->authHeaders($user))->patchJson($this->boardUrl($item->id, '/move'), [
            'status' => $this->boardSecondStatus(),
            'position' => 1,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardSecondStatus());
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            $this->boardStatusColumn() => $this->boardSecondStatus(),
        ]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $item->id,
            'from_status' => $this->boardInitialStatus(),
            'to_status' => $this->boardSecondStatus(),
            'user_id' => $user->id,
        ]);
    }

    public function test_move_with_position_only_does_not_record_workflow_event(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $this->withHeaders($this->authHeaders($user))->patchJson($this->boardUrl($item->id, '/move'), [
            'status' => $this->boardInitialStatus(),
            'position' => 5,
        ])->assertStatus(200);

        $this->assertDatabaseMissing('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $item->id,
        ]);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            $this->boardPositionColumn() => 0,
        ]);
    }

    public function test_brand_isolation_excludes_other_brand_items(): void
    {
        $superAdmin = $this->createSuperAdmin();

        $this->boardItem($superAdmin);
        $this->boardItem($superAdmin, ['brand' => 'othr']);

        $response = $this->boardIndex($superAdmin);

        $response->assertStatus(200);
        $this->assertCount(1, $response->json($this->boardResponseKey()), $this->boardContext('Fremde Brand bleibt ausgeblendet.'));
    }

    public function test_update_changes_fields_and_keeps_owner_without_workflow_event(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $payload = $this->boardUpdatePayload();

        $response = $this->withHeaders($this->authHeaders($user))->putJson($this->boardUrl($item->id), $payload);

        $response->assertStatus(200);
        $response->assertJsonPath($this->boardItemResponseKey().'.name', $payload['name']);
        $response->assertJsonPath($this->boardItemResponseKey().'.owner.id', $user->id);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'name' => $payload['name'],
            'owner_id' => $user->id,
        ]);
        $this->assertDatabaseMissing('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $item->id,
        ]);

        $this->assertBoardUpdateApplied($response, $item);
    }

    public function test_destroy_removes_item_but_keeps_workflow_event(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $this->withHeaders($this->authHeaders($user))->patchJson($this->boardUrl($item->id, '/move'), [
            'status' => $this->boardSecondStatus(),
            'position' => 0,
        ])->assertStatus(200);

        $this->withHeaders($this->authHeaders($user))->deleteJson($this->boardUrl($item->id))->assertStatus(200);

        $this->assertSoftDeleted('workflow_items', ['id' => $item->id]);
        $this->assertNull(WorkflowItem::query()->find($item->id));
        $this->boardIndex($user)
            ->assertOk()
            ->assertJsonMissing(['id' => $item->id]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $item->id,
            'to_status' => $this->boardSecondStatus(),
        ]);
    }

    public function test_assignee_can_move_item_owned_by_other_user(): void
    {
        $user = $this->createBoardUser();
        $otherUser = User::factory()->create();
        $item = $this->boardItem($otherUser, ['assignee_id' => $user->id]);

        $this->withHeaders($this->authHeaders($user))->patchJson($this->boardUrl($item->id, '/move'), [
            'status' => $this->boardSecondStatus(),
            'position' => 0,
        ])->assertStatus(200);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            $this->boardStatusColumn() => $this->boardSecondStatus(),
            'owner_id' => $otherUser->id,
        ]);
    }

    public function test_move_to_terminal_status_is_accepted_and_recorded(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $response = $this->withHeaders($this->authHeaders($user))->patchJson($this->boardUrl($item->id, '/move'), [
            'status' => $this->boardTerminalStatus(),
            'position' => 3,
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardTerminalStatus());
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            $this->boardStatusColumn() => $this->boardTerminalStatus(),
        ]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $item->id,
            'from_status' => $this->boardInitialStatus(),
            'to_status' => $this->boardTerminalStatus(),
            'user_id' => $user->id,
        ]);
    }

    public function test_move_rejects_invalid_status_with_422(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $this->withHeaders($this->authHeaders($user))->patchJson($this->boardUrl($item->id, '/move'), [
            'status' => 'garbage',
            'position' => 0,
        ])->assertStatus(422);
    }

    public function test_unauthenticated_gets_401_on_all_endpoints(): void
    {
        $id = (string) Str::uuid();

        $this->getJson($this->boardPath())->assertStatus(401);
        $this->postJson($this->boardPath(), ['name' => 'X'])->assertStatus(401);
        $this->putJson($this->boardUrl($id), ['name' => 'X'])->assertStatus(401);
        $this->patchJson($this->boardUrl($id, '/move'), [
            'status' => $this->boardInitialStatus(),
            'position' => 0,
        ])->assertStatus(401);
        $this->deleteJson($this->boardUrl($id))->assertStatus(401);
    }

    public function test_store_accepts_custom_status_and_positions_per_status_column(): void
    {
        $user = $this->createBoardUser();
        $headers = $this->authHeaders($user);

        $first = $this->withHeaders($headers)->postJson($this->boardPath(), [
            'name' => 'A',
            'status' => $this->boardSecondStatus(),
        ]);
        $first->assertStatus(201);
        $first->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardSecondStatus());
        $first->assertJsonPath($this->boardItemResponseKey().'.position', 0);

        $second = $this->withHeaders($headers)->postJson($this->boardPath(), [
            'name' => 'B',
            'status' => $this->boardSecondStatus(),
        ]);
        $second->assertStatus(201);
        $second->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardSecondStatus());
        $second->assertJsonPath($this->boardItemResponseKey().'.position', 1);

        $other = $this->withHeaders($headers)->postJson($this->boardPath(), [
            'name' => 'C',
            'status' => $this->boardInitialStatus(),
        ]);
        $other->assertStatus(201);
        $other->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardInitialStatus());
        $other->assertJsonPath($this->boardItemResponseKey().'.position', 0);
    }

    public function test_store_defaults_to_initial_status_without_status(): void
    {
        $user = $this->createBoardUser();

        $response = $this->withHeaders($this->authHeaders($user))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardInitialStatus());
        $response->assertJsonPath($this->boardItemResponseKey().'.position', 0);
    }

    public function test_move_reindexes_both_columns_densely_and_stably(): void
    {
        $user = $this->createBoardUser();
        $headers = $this->authHeaders($user);

        // Jede Zeile trägt beide Spuren mit eigenen Positionen: ein Move darf
        // nur die eigene Spalte neu indizieren, die inverse bleibt unberührt.
        $items = [];
        foreach ([0, 0, 5] as $index => $position) {
            $items[] = $this->boardItem($user, [
                $this->boardStatusColumn() => $this->boardInitialStatus(),
                $this->boardInverseStatusColumn() => $this->boardInverseStatus(),
                $this->boardPositionColumn() => $position,
                $this->boardInversePositionColumn() => $index,
            ]);
        }
        foreach ([3, 4] as $index) {
            $items[] = $this->boardItem($user, [
                $this->boardStatusColumn() => $this->boardSecondStatus(),
                $this->boardInverseStatusColumn() => $this->boardInverseStatus(),
                $this->boardPositionColumn() => 0,
                $this->boardInversePositionColumn() => $index,
            ]);
        }

        $this->withHeaders($headers)->patchJson($this->boardUrl($items[3]->id, '/move'), [
            'status' => $this->boardInitialStatus(),
            'position' => 1,
        ])->assertStatus(200);

        $first = $this->boardIndex($user);
        $first->assertStatus(200);
        $second = $this->boardIndex($user);
        $second->assertStatus(200);

        $this->assertColumnDense($first->json($this->boardResponseKey()), $this->boardInitialStatus());
        $this->assertColumnDense($first->json($this->boardResponseKey()), $this->boardSecondStatus());
        $this->assertSame($first->json($this->boardResponseKey()), $second->json($this->boardResponseKey()));
        $this->assertSame(
            [0, 1, 2, 3, 4],
            $this->storedPositions($this->boardInversePositionColumn()),
            $this->boardContext('Die inverse Spur darf nicht neu indiziert werden.'),
        );
    }

    public function test_move_to_end_with_large_position_creates_no_holes(): void
    {
        $user = $this->createBoardUser();
        $headers = $this->authHeaders($user);

        foreach ([0, 1] as $position) {
            $this->boardItem($user, [$this->boardPositionColumn() => $position]);
        }
        $target = $this->boardItem($user, [$this->boardPositionColumn() => 2]);

        $this->withHeaders($headers)->patchJson($this->boardUrl($target->id, '/move'), [
            'status' => $this->boardInitialStatus(),
            'position' => 99,
        ])->assertStatus(200);

        $response = $this->boardIndex($user);
        $response->assertStatus(200);

        $this->assertColumnDense($response->json($this->boardResponseKey()), $this->boardInitialStatus());
        $targetPosition = collect($response->json($this->boardResponseKey()))->firstWhere('id', $target->id)['position'];
        $this->assertSame(2, $targetPosition);
    }

    public function test_update_accepts_status_and_records_workflow_event(): void
    {
        $user = $this->createBoardUser();
        $item = $this->boardItem($user);

        $response = $this->withHeaders($this->authHeaders($user))->putJson($this->boardUrl($item->id), [
            'status' => $this->boardUpdateStatus(),
        ]);

        $response->assertStatus(200);
        $response->assertJsonPath($this->boardItemResponseKey().'.status', $this->boardUpdateStatus());
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            $this->boardStatusColumn() => $this->boardUpdateStatus(),
        ]);
        $this->assertDatabaseHas('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $item->id,
            'from_status' => $this->boardInitialStatus(),
            'to_status' => $this->boardUpdateStatus(),
        ]);
    }

    public function test_update_status_change_reindexes_both_columns_densely(): void
    {
        $user = $this->createBoardUser();
        $headers = $this->authHeaders($user);

        // Beide Spuren gesetzt: das Status-Update darf die inverse Spalte
        // unberührt lassen, während es die eigene neu indiziert.
        $items = [];
        foreach ([0, 0, 5] as $index => $position) {
            $items[] = $this->boardItem($user, [
                $this->boardStatusColumn() => $this->boardInitialStatus(),
                $this->boardInverseStatusColumn() => $this->boardInverseStatus(),
                $this->boardPositionColumn() => $position,
                $this->boardInversePositionColumn() => $index,
            ]);
        }
        foreach ([3, 4] as $index) {
            $items[] = $this->boardItem($user, [
                $this->boardStatusColumn() => $this->boardSecondStatus(),
                $this->boardInverseStatusColumn() => $this->boardInverseStatus(),
                $this->boardPositionColumn() => 0,
                $this->boardInversePositionColumn() => $index,
            ]);
        }

        $this->withHeaders($headers)->putJson($this->boardUrl($items[1]->id), [
            'status' => $this->boardSecondStatus(),
        ])->assertStatus(200);

        $first = $this->boardIndex($user);
        $first->assertStatus(200);
        $second = $this->boardIndex($user);
        $second->assertStatus(200);

        $this->assertColumnDense($first->json($this->boardResponseKey()), $this->boardInitialStatus());
        $this->assertColumnDense($first->json($this->boardResponseKey()), $this->boardSecondStatus());
        $this->assertSame($first->json($this->boardResponseKey()), $second->json($this->boardResponseKey()));

        $secondColumn = array_values(array_filter(
            $first->json($this->boardResponseKey()),
            fn ($row) => $row['status'] === $this->boardSecondStatus(),
        ));
        $this->assertSame($items[1]->id, end($secondColumn)['id']);
        $this->assertSame(count($secondColumn) - 1, end($secondColumn)['position']);
        $this->assertSame(
            [0, 1, 2, 3, 4],
            $this->storedPositions($this->boardInversePositionColumn()),
            $this->boardContext('Die inverse Spur darf nicht neu indiziert werden.'),
        );
        $this->assertDatabaseHas('workflow_events', [
            'track' => $this->boardTrack(),
            'item_id' => $items[1]->id,
            'from_status' => $this->boardInitialStatus(),
            'to_status' => $this->boardSecondStatus(),
        ]);
    }

    private function assertColumnDense(array $rows, string $status): void
    {
        $column = array_values(array_filter($rows, fn ($row) => $row['status'] === $status));
        $positions = array_map(fn ($row) => $row['position'], $column);
        $this->assertSame(range(0, count($positions) - 1), $positions, $this->boardContext("Spalte {$status} ist lückenlos."));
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
