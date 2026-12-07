<?php

namespace Tests\Feature\Board;

use App\Enums\Brand;
use App\Models\LightroomCatalog;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class WorkflowFieldMaskingTest extends TestCase
{
    use RefreshDatabase;

    private const CUSTOMER_FIELDS = [
        'client_name', 'email', 'phone', 'package', 'price_cents', 'payment_status',
    ];

    private const PHOTO_FIELDS = [
        'title', 'lightroom_catalog', 'lightroom_catalog_is_mine',
        'total_count', 'selected_count', 'target_gallery_id',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function photographer(): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B->value]);
        $user->roles()->attach(Role::firstOrCreate(['name' => 'photographer']));

        return $user;
    }

    private function admin(): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B->value]);
        $user->roles()->attach(Role::firstOrCreate(['name' => 'admin']));

        return $user;
    }

    private function headers(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];
    }

    public function test_photo_responses_never_expose_customer_fields(): void
    {
        $photographer = $this->photographer();
        $headers = $this->headers($photographer);
        LightroomCatalog::factory()->create(['user_id' => $photographer->id, 'name' => '2026-12']);

        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $photographer->id,
            'project_status' => 'beauftragt',
            'photo_status' => 'importiert',
            'name' => 'Hochzeit',
            'title' => 'Hochzeit',
            'lightroom_catalog' => '2026-12',
            'client_name' => 'Geheimer Kunde',
            'email' => 'geheim@example.com',
            'phone' => '+43 1 234',
            'package' => 'Premium',
            'price_cents' => 14900,
            'payment_status' => 'paid',
        ]);

        $index = $this->withHeaders($headers)->getJson('/api/management/workflow/photo-jobs');
        $index->assertStatus(200);
        foreach (self::CUSTOMER_FIELDS as $field) {
            $this->assertArrayNotHasKey($field, $index->json('photo_jobs.0'), "index leaked {$field}");
        }
        $this->assertTrue($index->json('photo_jobs.0.lightroom_catalog_is_mine'));
        $this->assertSame('beauftragt', $index->json('photo_jobs.0.other_track_status'));
        $this->assertSame('Hochzeit', $index->json('photo_jobs.0.name'));

        $update = $this->withHeaders($headers)
            ->putJson("/api/management/workflow/photo-jobs/{$item->id}", ['name' => 'Neuer Titel']);
        $update->assertStatus(200);
        $this->assertSame('Neuer Titel', $update->json('photo_job.name'));
        foreach (self::CUSTOMER_FIELDS as $field) {
            $this->assertArrayNotHasKey($field, $update->json('photo_job'), "update leaked {$field}");
        }

        $move = $this->withHeaders($headers)
            ->patchJson("/api/management/workflow/photo-jobs/{$item->id}/move", [
                'status' => 'culling',
                'position' => 0,
            ]);
        $move->assertStatus(200);
        foreach (self::CUSTOMER_FIELDS as $field) {
            $this->assertArrayNotHasKey($field, $move->json('photo_job'), "move leaked {$field}");
        }

        $this->assertDatabaseHas('workflow_items', [
            'id' => $item->id,
            'client_name' => 'Geheimer Kunde',
            'email' => 'geheim@example.com',
        ]);
    }

    public function test_photo_store_ignores_customer_fields_sent_by_the_client(): void
    {
        $photographer = $this->photographer();

        $response = $this->withHeaders($this->headers($photographer))
            ->postJson('/api/management/workflow/photo-jobs', [
                'name' => 'Hochzeit',
                'title' => 'Eingeschmuggelt',
                'client_name' => 'Eingeschmuggelt',
                'email' => 'einschmuggeln@example.com',
                'price_cents' => 999999,
                'project_status' => 'abgeschlossen',
            ]);

        $response->assertStatus(201);
        foreach (self::CUSTOMER_FIELDS as $field) {
            $this->assertArrayNotHasKey($field, $response->json('photo_job'), "store leaked {$field}");
        }
        $this->assertSame('Hochzeit', $response->json('photo_job.name'));
        $this->assertDatabaseHas('workflow_items', [
            'id' => $response->json('photo_job.id'),
            'name' => 'Hochzeit',
            'client_name' => null,
            'title' => null,
            'email' => null,
            'price_cents' => null,
            'project_status' => null,
            'photo_status' => 'nicht_importiert',
        ]);
    }

    public function test_project_responses_never_expose_photo_domain_fields(): void
    {
        $admin = $this->admin();
        $headers = $this->headers($admin);

        $item = WorkflowItem::factory()->create([
            'brand' => Brand::B2B,
            'owner_id' => $admin->id,
            'project_status' => 'anfrage',
            'photo_status' => 'importiert',
            'name' => 'Geheimer Auftrag',
            'title' => 'Geheimer Auftrag',
            'lightroom_catalog' => '2026-12',
            'total_count' => 500,
            'selected_count' => 50,
        ]);

        $index = $this->withHeaders($headers)->getJson('/api/management/workflow/projects');
        $index->assertStatus(200);
        foreach (self::PHOTO_FIELDS as $field) {
            $this->assertArrayNotHasKey($field, $index->json('projects.0'), "index leaked {$field}");
        }
        $this->assertSame('importiert', $index->json('projects.0.other_track_status'));
        $this->assertSame('Geheimer Auftrag', $index->json('projects.0.name'));

        foreach (['store', 'update', 'move'] as $case) {
            $response = match ($case) {
                'store' => $this->withHeaders($headers)->postJson('/api/management/workflow/projects', [
                    'name' => 'Neuer Kunde',
                ]),
                'update' => $this->withHeaders($headers)->putJson("/api/management/workflow/projects/{$item->id}", [
                    'notes' => 'Notiz',
                ]),
                'move' => $this->withHeaders($headers)->patchJson("/api/management/workflow/projects/{$item->id}/move", [
                    'status' => 'angebot',
                    'position' => 0,
                ]),
            };

            $response->assertStatus($case === 'store' ? 201 : 200);
            foreach (self::PHOTO_FIELDS as $field) {
                $this->assertArrayNotHasKey($field, $response->json('project'), "{$case} leaked {$field}");
            }
        }
    }
}
