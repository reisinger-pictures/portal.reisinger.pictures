<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class WorkflowRouteAliasTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_old_paths_still_keep_their_route_names(): void
    {
        $this->assertSame('/api/management/projects', route('api.management.projects.index', absolute: false));
        $this->assertSame('/api/management/projects', route('api.management.projects.store', absolute: false));
        $this->assertSame('/api/management/projects/abc/move', route('api.management.projects.move', ['id' => 'abc'], false));
        $this->assertSame('/api/management/projects/abc/handoff', route('api.management.projects.handoff', ['id' => 'abc'], false));
        $this->assertSame('/api/management/photo-jobs', route('api.management.photo-jobs.index', absolute: false));
        $this->assertSame('/api/management/photo-jobs/abc/move', route('api.management.photo-jobs.move', ['id' => 'abc'], false));
        $this->assertSame('/api/management/photo-jobs/abc/handoff', route('api.management.photo-jobs.handoff', ['id' => 'abc'], false));
    }

    public function test_new_paths_have_their_own_route_names(): void
    {
        $this->assertSame('/api/management/workflow/projects', route('api.management.workflow.projects.index', absolute: false));
        $this->assertSame('/api/management/workflow/projects/abc/handoff', route('api.management.workflow.projects.handoff', ['id' => 'abc'], false));
        $this->assertSame('/api/management/workflow/photo-jobs', route('api.management.workflow.photo-jobs.index', absolute: false));
        $this->assertSame('/api/management/workflow/photo-jobs/abc/move', route('api.management.workflow.photo-jobs.move', ['id' => 'abc'], false));
        $this->assertSame('/api/management/workflow/photo-jobs/abc/handoff', route('api.management.workflow.photo-jobs.handoff', ['id' => 'abc'], false));
    }

    public function test_old_paths_are_aliases_of_the_unified_boards(): void
    {
        $admin = User::factory()->create(['brand' => null]);
        $admin->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));
        $headers = [
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($admin),
            'Accept' => 'application/json',
        ];

        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'photo_status' => 'importiert',
        ]);
        $this->withHeaders($headers)
            ->patchJson("/api/management/projects/{$item->id}/move", ['status' => 'angebot', 'position' => 0])
            ->assertStatus(200);
        $this->withHeaders($headers)
            ->patchJson("/api/management/photo-jobs/{$item->id}/move", ['status' => 'culling', 'position' => 0])
            ->assertStatus(200);

        $projects = $this->withHeaders($headers)->getJson('/api/management/projects')->assertOk()->json('projects');
        $photoJobs = $this->withHeaders($headers)->getJson('/api/management/photo-jobs')->assertOk()->json('photo_jobs');

        $this->assertSame($item->id, $projects[0]['id']);
        $this->assertSame('angebot', $projects[0]['status']);
        $this->assertSame('culling', $projects[0]['other_track_status']);
        $this->assertSame($item->id, $photoJobs[0]['id']);
        $this->assertSame('culling', $photoJobs[0]['status']);
        $this->assertSame('angebot', $photoJobs[0]['other_track_status']);
    }
}
