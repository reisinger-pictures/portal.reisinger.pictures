<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class WorkflowReverseHandoffTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function userWithRole(string $roleName): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B->value]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $roleName]));

        return $user;
    }

    private function headers(User $user): array
    {
        return ['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user), 'Accept' => 'application/json'];
    }

    private function photoItem(User $owner, array $attributes = []): WorkflowItem
    {
        return WorkflowItem::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'owner_id' => $owner->id,
            'project_status' => null,
            'photo_status' => 'importiert',
            'photo_position' => 0,
        ], $attributes));
    }

    public function test_super_admin_handoff_activates_project_track_on_the_same_item(): void
    {
        $admin = $this->userWithRole('super_admin');
        WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => ProjectStatus::initial()->value,
            'project_position' => 0,
        ]);
        $item = $this->photoItem($admin, ['name' => 'Hochzeit Sommer']);

        $response = $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff");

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
                'user_id' => $admin->id,
            ]],
            WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')
                ->get(['track', 'from_status', 'to_status', 'user_id'])->toArray(),
        );
        $this->assertCount(1, $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs'));
        $this->assertCount(2, $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')->json('projects'));
    }

    public function test_optional_status_is_honored_and_photo_status_stays_unchanged(): void
    {
        $admin = $this->userWithRole('super_admin');
        $item = $this->photoItem($admin, ['photo_status' => 'culling']);

        $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff", ['status' => 'bezahlt'])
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
        $admin = $this->userWithRole('super_admin');
        $item = $this->photoItem($admin, ['photo_status' => PhotoJobStatus::IMPORTIERT->value]);

        $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff", ['status' => $status->value])
            ->assertStatus(201)
            ->assertJsonPath('project.status', $status->value)
            ->assertJsonPath('project.other_track_status', null);

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'project_status' => $status->value,
            'photo_status' => null,
        ]);
        $this->assertSame([
            ['track' => 'project', 'from_status' => null, 'to_status' => $status->value, 'user_id' => $admin->id],
            ['track' => 'photo', 'from_status' => 'importiert', 'to_status' => null, 'user_id' => $admin->id],
        ], WorkflowEvent::query()->where('item_id', $item->id)->orderBy('id')
            ->get(['track', 'from_status', 'to_status', 'user_id'])->toArray());

        $photoJobs = $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');
        $this->assertNotContains($item->id, array_column($photoJobs, 'id'));
        $projects = $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/projects')->json('projects');
        $this->assertContains($item->id, array_column($projects, 'id'));
    }

    public function test_second_handoff_returns_422_without_a_second_item(): void
    {
        $admin = $this->userWithRole('super_admin');
        $item = $this->photoItem($admin);

        $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff")
            ->assertStatus(201);

        $response = $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff");

        $response->assertStatus(422);
        $this->assertSame('already_handed_off', $response->json('message'));
        $this->assertDatabaseCount('workflow_items', 1);
        $this->assertCount(1, WorkflowEvent::query()->where('item_id', $item->id)->get());
    }

    public function test_admin_cannot_handoff(): void
    {
        $admin = $this->userWithRole('admin');
        $item = $this->photoItem($admin);

        $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff")
            ->assertStatus(403);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'project_status' => null]);
    }

    public function test_photographer_cannot_handoff(): void
    {
        $photographer = $this->userWithRole('photographer');
        $item = $this->photoItem($photographer);

        $this->withHeaders($this->headers($photographer))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff")
            ->assertStatus(403);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'project_status' => null]);
    }

    public function test_payloads_keep_their_domain_fields_separate_after_handoff(): void
    {
        $admin = $this->userWithRole('super_admin');
        $item = $this->photoItem($admin, [
            'name' => 'Vertraulich',
            'client_name' => 'Vertraulich',
            'email' => 'geheim@example.com',
            'price_cents' => 12345,
            'payment_status' => 'open',
        ]);

        $photo = $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff")
            ->json('project');

        foreach (['title', 'lightroom_catalog', 'total_count', 'selected_count', 'target_gallery_id'] as $key) {
            $this->assertArrayNotHasKey($key, $photo);
        }
        $this->assertSame('Vertraulich', $photo['name']);

        $jobs = $this->withHeaders($this->headers($admin))
            ->getJson('/api/management/workflow/photo-jobs')->json('photo_jobs');

        foreach (['client_name', 'email', 'phone', 'package', 'price_cents', 'payment_status'] as $key) {
            $this->assertArrayNotHasKey($key, $jobs[0]);
        }
        $this->assertSame('anfrage', $jobs[0]['other_track_status']);
    }

    public function test_handoff_respects_brand_isolation(): void
    {
        $admin = $this->userWithRole('super_admin');
        $item = $this->photoItem($admin, ['brand' => 'othr']);

        $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff")
            ->assertStatus(404);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'project_status' => null]);
    }

    public function test_handoff_rejects_a_null_brand_item(): void
    {
        $admin = $this->userWithRole('super_admin');
        $item = $this->photoItem($admin, ['brand' => null]);

        $this->withHeaders($this->headers($admin))
            ->postJson("/api/management/workflow/photo-jobs/{$item->id}/handoff")
            ->assertStatus(404);

        $this->assertDatabaseHas('workflow_items', ['id' => $item->id, 'project_status' => null]);
    }

    public function test_unauthenticated_gets_401_on_handoff(): void
    {
        $this->postJson('/api/management/workflow/photo-jobs/'.Str::uuid().'/handoff')
            ->assertStatus(401);
    }

    public function test_canonical_and_alias_handoff_routes_are_named(): void
    {
        $this->assertSame(
            '/api/management/workflow/photo-jobs/abc/handoff',
            route('api.management.workflow.photo-jobs.handoff', ['id' => 'abc'], false),
        );
        $this->assertSame(
            '/api/management/photo-jobs/abc/handoff',
            route('api.management.photo-jobs.handoff', ['id' => 'abc'], false),
        );
    }
}
