<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Illuminate\Testing\TestResponse;
use Tests\Support\CreatesWorkflowUsers;
use Tests\TestCase;

/**
 * Der gemeinsame Rahmen der beiden Handoff-Richtungen (Test-Audit #500).
 *
 * Projekt → Foto und Foto → Projekt sind derselbe Übergang mit vertauschten
 * Spalten: nur der Super-Admin darf ihn auslösen, der Brand-Scope gilt in beide
 * Richtungen (404), und ein zweiter Handoff ist ein Konflikt (422). Die
 * richtungsspezifische Aktivierung (Positionen, Endstatus, Payload-Trennung)
 * bleibt in den konkreten Klassen.
 */
abstract class HandoffDirectionTestCase extends TestCase
{
    use CreatesWorkflowUsers;
    use RefreshDatabase;

    /** Die URL des Handoffs für einen Eintrag. */
    abstract protected function handoffUrlForId(string $id): string;

    /** Ein Eintrag, der für diese Richtung handoff-fähig ist. */
    abstract protected function handoffItem(User $owner, array $attributes = []): WorkflowItem;

    /** Die Spalte, die der Handoff in dieser Richtung befüllt. */
    abstract protected function handoffTargetColumn(): string;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    protected function handoffUrl(WorkflowItem $item): string
    {
        return $this->handoffUrlForId((string) $item->id);
    }

    protected function postHandoff(User $user, WorkflowItem $item): TestResponse
    {
        return $this->withHeaders($this->authHeaders($user))->postJson($this->handoffUrl($item));
    }

    public function test_a_second_handoff_returns_422(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin);

        $this->postHandoff($superAdmin, $item)->assertStatus(201);

        $itemsBefore = WorkflowItem::query()->count();
        $eventsBefore = WorkflowEvent::query()->count();

        $response = $this->postHandoff($superAdmin, $item);

        $response->assertStatus(422);
        $this->assertSame('already_handed_off', $response->json('message'));
        $this->assertSame($itemsBefore, WorkflowItem::query()->count());
        $this->assertSame($eventsBefore, WorkflowEvent::query()->count(), 'Ein abgelehnter Handoff darf kein Event schreiben.');
    }

    public function test_admin_cannot_handoff(): void
    {
        $admin = $this->createUserWithRole('admin');
        $item = $this->handoffItem($admin);

        $this->postHandoff($admin, $item)->assertStatus(403);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, $this->handoffTargetColumn() => null]);
    }

    public function test_photographer_cannot_handoff(): void
    {
        $photographer = $this->createUserWithRole('photographer');
        $item = $this->handoffItem($photographer);

        $this->postHandoff($photographer, $item)->assertStatus(403);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, $this->handoffTargetColumn() => null]);
    }

    public function test_handoff_respects_brand_isolation(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $otherBrandItem = $this->handoffItem($superAdmin, ['brand' => 'othr']);

        $this->postHandoff($superAdmin, $otherBrandItem)->assertStatus(404);

        $this->assertDatabaseHas('workflow_items', ['id' => $otherBrandItem->id, $this->handoffTargetColumn() => null]);
    }

    public function test_handoff_rejects_a_null_brand_item(): void
    {
        $superAdmin = $this->createSuperAdmin();
        $item = $this->handoffItem($superAdmin, ['brand' => null]);

        $this->postHandoff($superAdmin, $item)->assertStatus(404);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, $this->handoffTargetColumn() => null]);
    }

    public function test_unauthenticated_gets_401_on_handoff(): void
    {
        $this->postJson($this->handoffUrlForId((string) Str::uuid()))->assertStatus(401);
    }
}
