<?php

namespace Tests\Feature\Board;

use App\Enums\PaymentStatus;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowItem;
use Illuminate\Testing\TestResponse;

/**
 * Projekt-Board: die Spur-spezifischen Fälle (Test-Audit #500).
 *
 * Die gespiegelten CRUD-/Move-/Positions-/Transitions-Fälle liegen
 * im gemeinsamen Gerüst {@see BoardTrackTestCase}; hier bleibt, was nur das
 * Projekt-Board entscheidet: das Rollen-Gate (Fotograf darf nicht), die
 * Projekt-Felder und die Zahlungs-Status der Projekt-Spalte.
 */
class ProjectBoardTest extends BoardTrackTestCase
{
    protected function boardPath(): string
    {
        return '/api/management/workflow/projects';
    }

    protected function boardResponseKey(): string
    {
        return 'projects';
    }

    protected function boardItemResponseKey(): string
    {
        return 'project';
    }

    protected function boardTrack(): string
    {
        return 'project';
    }

    protected function boardStatusColumn(): string
    {
        return 'project_status';
    }

    protected function boardPositionColumn(): string
    {
        return 'project_position';
    }

    protected function boardInversePositionColumn(): string
    {
        return 'photo_position';
    }

    protected function boardInverseStatusColumn(): string
    {
        return 'photo_status';
    }

    protected function boardInverseStatus(): string
    {
        return PhotoJobStatus::IMPORTIERT->value;
    }

    protected function boardRole(): string
    {
        return 'admin';
    }

    protected function boardInitialStatus(): string
    {
        return ProjectStatus::initial()->value;
    }

    protected function boardSecondStatus(): string
    {
        return ProjectStatus::ANGEBOT->value;
    }

    protected function boardUpdateStatus(): string
    {
        return ProjectStatus::BEZAHLT->value;
    }

    protected function boardTerminalStatus(): string
    {
        return ProjectStatus::STORNIERT->value;
    }

    protected function boardUpdatePayload(): array
    {
        return ['name' => 'Neuer Kunde', 'price_cents' => 99900];
    }

    protected function assertBoardUpdateApplied(TestResponse $response, WorkflowItem $item): void
    {
        $response->assertJsonPath('project.price_cents', 99900);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'price_cents' => 99900,
        ]);
    }

    public function test_photographer_cannot_access_projects(): void
    {
        $photographer = $this->createUserWithRole('photographer');

        $this->boardIndex($photographer)->assertStatus(403);
    }

    public function test_update_rejects_unrelated_item_with_404(): void
    {
        $admin = $this->createBoardUser();
        $otherUser = User::factory()->create();
        $project = $this->boardItem($otherUser);

        $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($project->id), [
            'name' => 'Hijack',
        ])->assertStatus(404);
    }

    public function test_update_rejects_negative_price_with_422(): void
    {
        $admin = $this->createBoardUser();
        $project = $this->boardItem($admin);

        $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($project->id), [
            'price_cents' => -5,
        ])->assertStatus(422);
    }

    public function test_move_requires_position(): void
    {
        $admin = $this->createBoardUser();
        $project = $this->boardItem($admin);

        $this->withHeaders($this->authHeaders($admin))->patchJson($this->boardUrl($project->id, '/move'), [
            'status' => $this->boardSecondStatus(),
        ])->assertStatus(422);
    }

    public function test_store_persists_payment_status(): void
    {
        $admin = $this->createBoardUser();

        $response = $this->withHeaders($this->authHeaders($admin))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
            'payment_status' => PaymentStatus::PAID->value,
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.payment_status', PaymentStatus::PAID->value);
        $this->assertDatabaseHas('workflow_items', [
            'name' => 'Testkunde',
            'payment_status' => PaymentStatus::PAID->value,
        ]);
    }

    public function test_store_defaults_payment_status_to_open_without_value(): void
    {
        $admin = $this->createBoardUser();

        $response = $this->withHeaders($this->authHeaders($admin))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('project.payment_status', PaymentStatus::OPEN->value);
        $this->assertDatabaseHas('workflow_items', [
            'name' => 'Testkunde',
            'payment_status' => PaymentStatus::OPEN->value,
        ]);
    }

    public function test_update_persists_and_overrides_payment_status(): void
    {
        $admin = $this->createBoardUser();
        $project = $this->boardItem($admin, ['payment_status' => 'open']);

        $response = $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($project->id), [
            'payment_status' => PaymentStatus::PARTLY_PAID->value,
        ]);
        $response->assertStatus(200);
        $response->assertJsonPath('project.payment_status', PaymentStatus::PARTLY_PAID->value);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->id,
            'payment_status' => PaymentStatus::PARTLY_PAID->value,
        ]);

        $override = $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($project->id), [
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
        $admin = $this->createBoardUser();
        $project = $this->boardItem($admin);

        $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($project->id), [
            'payment_status' => 'bezahlt',
        ])->assertStatus(422);
    }

    public function test_store_rejects_invalid_payment_status_with_422(): void
    {
        $admin = $this->createBoardUser();

        $this->withHeaders($this->authHeaders($admin))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
            'payment_status' => 'bezahlt',
        ])->assertStatus(422);
    }

    public function test_update_rejects_null_payment_status_with_422(): void
    {
        $admin = $this->createBoardUser();
        $project = $this->boardItem($admin);

        $this->withHeaders($this->authHeaders($admin))->putJson($this->boardUrl($project->id), [
            'payment_status' => null,
        ])->assertStatus(422);
    }

    public function test_store_rejects_null_payment_status_with_422(): void
    {
        $admin = $this->createBoardUser();

        $this->withHeaders($this->authHeaders($admin))->postJson($this->boardPath(), [
            'name' => 'Testkunde',
            'payment_status' => null,
        ])->assertStatus(422);
    }
}
