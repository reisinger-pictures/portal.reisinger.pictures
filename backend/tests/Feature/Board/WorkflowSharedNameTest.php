<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * #349: both board views read and write the one `name` column of a workflow
 * item. The retired `client_name` / `title` fields are write aliases only.
 */
class WorkflowSharedNameTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function superAdmin(): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B->value]);
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return $user;
    }

    /** @return array<string, string> */
    private function headers(User $user): array
    {
        return ['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user), 'Accept' => 'application/json'];
    }

    /**
     * The backfill is the only data-changing, non-rollback step of V099, and
     * `RefreshDatabase` only runs it against empty tables. Run it explicitly
     * against legacy rows: a real `client_name` wins, a real `title` is the
     * fallback, whitespace is not a name, and an existing `name` is untouched.
     */
    public function test_the_backfill_copies_real_legacy_names_once_and_ignores_blank_values(): void
    {
        $owner = $this->superAdmin();
        $migration = require database_path('migrations/V099__shared_workflow_item_name.php');

        $onlyClient = $this->insertLegacyItem($owner, clientName: 'Nur Kunde');
        $onlyTitle = $this->insertLegacyItem($owner, title: 'Nur Titel');
        $both = $this->insertLegacyItem($owner, clientName: 'Beide', title: 'Verliert');
        $bothBlank = $this->insertLegacyItem($owner, clientName: '', title: '');
        $paddedClient = $this->insertLegacyItem($owner, clientName: '   ', title: 'Gewinnt');
        $paddedOnly = $this->insertLegacyItem($owner, clientName: '   ');
        $alreadyNamed = $this->insertLegacyItem($owner, clientName: 'Alt', title: 'Alt', name: 'Bleibt');

        $migration->up();

        $this->assertSame('Nur Kunde', $this->nameOf($onlyClient));
        $this->assertSame('Nur Titel', $this->nameOf($onlyTitle));
        $this->assertSame('Beide', $this->nameOf($both));
        $this->assertNull($this->nameOf($bothBlank));
        // A padded `client_name` is empty, so the real title is used and the
        // copied name is trimmed instead of being a name of spaces.
        $this->assertSame('Gewinnt', $this->nameOf($paddedClient));
        $this->assertNull($this->nameOf($paddedOnly));
        $this->assertSame('Bleibt', $this->nameOf($alreadyNamed));

        // A second run is a no-op: no name is derived a second time.
        $migration->up();

        $this->assertSame('Nur Kunde', $this->nameOf($onlyClient));
        $this->assertSame('Nur Titel', $this->nameOf($onlyTitle));
        $this->assertSame('Beide', $this->nameOf($both));
        $this->assertNull($this->nameOf($bothBlank));
        $this->assertSame('Gewinnt', $this->nameOf($paddedClient));
        $this->assertNull($this->nameOf($paddedOnly));
        $this->assertSame('Bleibt', $this->nameOf($alreadyNamed));
    }

    private function insertLegacyItem(
        User $owner,
        ?string $clientName = null,
        ?string $title = null,
        ?string $name = null,
    ): string {
        $id = (string) Str::uuid();
        DB::table('workflow_items')->insert([
            'id' => $id,
            'brand' => BrandRegistry::currentId(),
            'owner_id' => $owner->id,
            'project_status' => 'lead',
            'project_position' => 0,
            'client_name' => $clientName,
            'title' => $title,
            'name' => $name,
            'total_count' => 0,
            'selected_count' => 0,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        return $id;
    }

    private function nameOf(string $id): ?string
    {
        return DB::table('workflow_items')->where('id', $id)->value('name');
    }

    public function test_project_created_with_only_name_appears_in_the_photo_payload(): void
    {
        $headers = $this->headers($this->superAdmin());
        $created = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'name' => 'Gemeinsamer Projektname',
        ]);
        $created->assertStatus(201);
        $id = $created->json('project.id');

        $handoff = $this->withHeaders($headers)->postJson("/api/management/workflow/projects/{$id}/handoff");
        $handoff->assertStatus(201)
            ->assertJsonPath('photo_job.id', $id)
            ->assertJsonPath('photo_job.name', 'Gemeinsamer Projektname');
        $this->assertArrayNotHasKey('client_name', $handoff->json('photo_job'));

        $jobs = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');
        $job = collect($jobs)->firstWhere('id', $id);
        $this->assertNotNull($job);
        $this->assertSame('Gemeinsamer Projektname', $job['name']);
        $this->assertArrayNotHasKey('client_name', $job);
    }

    public function test_photo_job_created_with_only_name_appears_in_the_project_payload(): void
    {
        $headers = $this->headers($this->superAdmin());
        $created = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'name' => 'Gemeinsamer Auftragsname',
        ]);
        $created->assertStatus(201);
        $id = $created->json('photo_job.id');

        $handoff = $this->withHeaders($headers)->postJson("/api/management/workflow/photo-jobs/{$id}/handoff");
        $handoff->assertStatus(201)
            ->assertJsonPath('project.id', $id)
            ->assertJsonPath('project.name', 'Gemeinsamer Auftragsname');
        $this->assertArrayNotHasKey('title', $handoff->json('project'));

        $projects = $this->withHeaders($headers)->getJson('/api/management/workflow/projects')->json('projects');
        $project = collect($projects)->firstWhere('id', $id);
        $this->assertNotNull($project);
        $this->assertSame('Gemeinsamer Auftragsname', $project['name']);
    }

    public function test_both_handoff_directions_keep_the_name_and_leave_it_to_the_status_service(): void
    {
        $headers = $this->headers($this->superAdmin());
        $projectId = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'name' => 'Vorwärts',
        ])->json('project.id');

        $this->withHeaders($headers)->postJson("/api/management/workflow/projects/{$projectId}/handoff")->assertStatus(201);
        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$projectId}", [
            'name' => 'Vorwärts geändert',
        ])->assertStatus(200)
            ->assertJsonPath('photo_job.name', 'Vorwärts geändert');
        $this->assertDatabaseHas('workflow_items', [
            'id' => $projectId,
            'name' => 'Vorwärts geändert',
            'client_name' => null,
            'title' => null,
        ]);
        $projects = $this->withHeaders($headers)->getJson('/api/management/workflow/projects')->json('projects');
        $this->assertSame('Vorwärts geändert', collect($projects)->firstWhere('id', $projectId)['name']);

        $photoId = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'name' => 'Rückwärts',
        ])->json('photo_job.id');

        $this->withHeaders($headers)->postJson("/api/management/workflow/photo-jobs/{$photoId}/handoff")->assertStatus(201);
        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$photoId}", [
            'name' => 'Rückwärts geändert',
        ])->assertStatus(200)
            ->assertJsonPath('project.name', 'Rückwärts geändert');
        $this->assertDatabaseHas('workflow_items', [
            'id' => $photoId,
            'name' => 'Rückwärts geändert',
            'client_name' => null,
            'title' => null,
        ]);
        $jobs = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');
        $this->assertSame('Rückwärts geändert', collect($jobs)->firstWhere('id', $photoId)['name']);
    }

    public function test_legacy_name_aliases_are_mapped_to_name_without_writing_the_old_columns(): void
    {
        $headers = $this->headers($this->superAdmin());
        $project = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'client_name' => 'Alias Kunde',
        ]);
        $project->assertStatus(201)->assertJsonPath('project.name', 'Alias Kunde');
        $projectId = $project->json('project.id');

        $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$projectId}", [
            'client_name' => 'Alias Kunde geändert',
        ])->assertStatus(200)->assertJsonPath('project.name', 'Alias Kunde geändert');

        $photo = $this->withHeaders($headers)->postJson('/api/management/workflow/photo-jobs', [
            'title' => 'Alias Auftrag',
        ]);
        $photo->assertStatus(201)->assertJsonPath('photo_job.name', 'Alias Auftrag');
        $photoId = $photo->json('photo_job.id');

        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoId}", [
            'title' => 'Alias Auftrag geändert',
        ])->assertStatus(200)->assertJsonPath('photo_job.name', 'Alias Auftrag geändert');

        // A canonical name always wins over its alias, and neither write path
        // fills the retired columns.
        $this->withHeaders($headers)->putJson("/api/management/workflow/photo-jobs/{$photoId}", [
            'name' => 'Kanonisch', 'title' => 'Alias verliert',
        ])->assertStatus(200)->assertJsonPath('photo_job.name', 'Kanonisch');

        $this->assertDatabaseHas('workflow_items', [
            'id' => $projectId, 'name' => 'Alias Kunde geändert', 'client_name' => null,
        ]);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $photoId, 'name' => 'Kanonisch', 'title' => null,
        ]);
    }

    public function test_a_name_is_required_and_masking_survives_a_shared_name_change(): void
    {
        $headers = $this->headers($this->superAdmin());
        $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'email' => 'kunde@example.com',
        ])->assertStatus(422);

        $created = $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
            'name' => 'Maskierter Name',
            'email' => 'kunde@example.com',
            'phone' => '+43 1 234',
            'package' => 'Premium',
            'price_cents' => 14900,
            'payment_status' => 'paid',
        ]);
        $created->assertStatus(201);
        $id = $created->json('project.id');

        $photo = $this->withHeaders($headers)->postJson("/api/management/workflow/projects/{$id}/handoff")
            ->assertStatus(201)->json('photo_job');
        $this->assertSame('Maskierter Name', $photo['name']);
        foreach (['client_name', 'email', 'phone', 'package', 'price_cents', 'payment_status'] as $field) {
            $this->assertArrayNotHasKey($field, $photo, "photo payload leaked {$field}");
        }

        $project = $this->withHeaders($headers)->getJson('/api/management/workflow/projects')->json('projects.0');
        $this->assertSame('Maskierter Name', $project['name']);
        foreach (['title', 'lightroom_catalog', 'total_count', 'selected_count', 'target_gallery_id'] as $field) {
            $this->assertArrayNotHasKey($field, $project, "project payload leaked {$field}");
        }
    }
}
