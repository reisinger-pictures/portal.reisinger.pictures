<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class CrmAndSnippetTest extends TestCase
{
    use RefreshDatabase;

    public function test_super_admin_can_manage_customers_and_snippets()
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $meilisearch = $this->bindBoundedMeilisearchClient();
        [$res, $res2] = $meilisearch->withinBudget(
            5000,
            'CRM and snippet creation Scout indexing',
            function () use ($token): array {
                $this->ensureScoutIndexSettingsSynced();

                // Test Customer Creation
                $res = $this->withHeaders(['Authorization' => "Bearer $token"])
                    ->postJson('/api/management/customers', ['name' => 'Test Kunde', 'email' => 'test@kunde.de']);

                // Test Snippet Creation
                $res2 = $this->withHeaders(['Authorization' => "Bearer $token"])
                    ->postJson('/api/management/text-snippets', ['title' => 'Test Snippet', 'content_html' => '<p>Hello</p>']);

                return [$res, $res2];
            },
        );

        $res->assertStatus(200);
        $this->assertDatabaseHas('customers', ['email' => 'test@kunde.de']);

        $res2->assertStatus(200);
        $this->assertDatabaseHas('text_snippets', ['title' => 'Test Snippet']);
    }

    public function test_normal_admin_cannot_access_crm_and_snippets()
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));
        $token = AuthTokenFactory::forUser($admin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/customers')
            ->assertStatus(403);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/text-snippets', [
                'title' => 'Hacked',
                'content_html' => '<p>Hacked</p>',
            ])
            ->assertStatus(403);
    }
}
