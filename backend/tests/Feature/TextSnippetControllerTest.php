<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\Role;
use App\Models\TextSnippet;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Meilisearch\Client;
use Meilisearch\Contracts\TasksQuery;
use Tests\TestCase;

class TextSnippetControllerTest extends TestCase
{
    use RefreshDatabase;

    private User $superAdmin;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);

        $this->superAdmin = User::factory()->create(['brand' => Brand::B2B]);
        $this->superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));

        $this->admin = User::factory()->create(['brand' => Brand::B2B]);
        $this->admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));
    }

    public function test_super_admin_can_list_snippets()
    {
        TextSnippet::factory()->count(3)->create(['brand' => Brand::B2B]);

        $response = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/management/text-snippets');

        $response->assertStatus(200);
        $response->assertJsonCount(3);
    }

    public function test_super_admin_can_search_snippets()
    {
        // Der Suchindex ist asynchron und kann Altbestand enthalten; ein
        // eindeutiger Suchbegriff macht die Trefferzahl unabhängig davon.
        $unique = 'WellenAuditSnippet'.uniqid();
        TextSnippet::factory()->create(['title' => $unique.' Treffer', 'brand' => Brand::B2B]);
        TextSnippet::factory()->create(['title' => 'Impressum', 'brand' => Brand::B2B]);
        $this->waitForMeilisearchTasks();

        $response = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/management/text-snippets?q='.$unique);

        $response->assertStatus(200);
        // Ein Filter, der alles oder nichts liefert, war mit dem 200-Orakel unsichtbar.
        $response->assertJsonCount(1);
        $response->assertJsonFragment(['title' => $unique.' Treffer']);
    }

    private function waitForMeilisearchTasks(): void
    {
        $client = app(Client::class);
        $query = (new TasksQuery)->setStatuses(['enqueued', 'processing']);
        foreach ($client->getTasks($query) as $task) {
            $uid = is_array($task) ? $task['uid'] : $task->getUid();
            $client->waitForTask($uid, 5000, 50);
        }
    }

    public function test_super_admin_can_create_snippet()
    {
        $payload = [
            'title' => 'Impressum',
            'shortcut' => 'impressum',
            'content_html' => '<p>Test GmbH, Musterstr. 1</p>',
        ];

        $response = $this->actingAs($this->superAdmin, 'api')
            ->postJson('/api/management/text-snippets', $payload);

        $response->assertStatus(200);
        $response->assertJsonPath('success', true);
        $response->assertJsonPath('snippet.title', 'Impressum');
        $response->assertJsonPath('snippet.shortcut', 'impressum');
        $this->assertDatabaseHas('text_snippets', ['shortcut' => 'impressum']);
    }

    public function test_snippet_sanitizer_preserves_supported_headings_and_ordered_lists(): void
    {
        $response = $this->actingAs($this->superAdmin, 'api')->postJson('/api/management/text-snippets', [
            'title' => 'Formatierung',
            'content_html' => '<h1>Head</h1><h2>Sub</h2><h3>Sub3</h3><h4>Sub4</h4><ol><li>Eins</li></ol><p>Text</p>',
        ]);

        $response->assertOk();
        $content = TextSnippet::query()->latest('id')->value('content_html');
        $this->assertStringContainsString('<h1>Head</h1>', $content);
        $this->assertStringContainsString('<h2>Sub</h2>', $content);
        $this->assertStringContainsString('<h3>Sub3</h3>', $content);
        $this->assertStringContainsString('<h4>Sub4</h4>', $content);
        $this->assertStringContainsString('<ol><li>Eins</li></ol>', $content);
    }

    public function test_snippet_sanitizer_removes_unsupported_headings_and_scripts(): void
    {
        $response = $this->actingAs($this->superAdmin, 'api')->postJson('/api/management/text-snippets', [
            'title' => 'Unsicher',
            'content_html' => '<h5>Gone</h5><script>alert(1)</script><p>Safe</p>',
        ]);

        $response->assertOk();
        $content = TextSnippet::query()->latest('id')->value('content_html');
        $this->assertStringNotContainsString('<h5', $content);
        $this->assertStringNotContainsString('<script', $content);
        $this->assertStringContainsString('<p>Safe</p>', $content);
    }

    public function test_snippet_create_validates_required_fields()
    {
        $response = $this->actingAs($this->superAdmin, 'api')
            ->postJson('/api/management/text-snippets', []);

        $response->assertStatus(422);
    }

    public function test_snippet_create_validates_unique_shortcut_per_brand()
    {
        TextSnippet::factory()->create(['shortcut' => 'test', 'brand' => Brand::B2B]);

        $response = $this->actingAs($this->superAdmin, 'api')
            ->postJson('/api/management/text-snippets', [
                'title' => 'Duplicate',
                'shortcut' => 'test',
                'content_html' => '<p>Test</p>',
            ]);

        $response->assertStatus(422);
    }

    public function test_non_super_admin_cannot_access_snippets()
    {
        $response = $this->actingAs($this->admin, 'api')
            ->getJson('/api/management/text-snippets');

        $response->assertStatus(403);
    }

    public function test_snippets_are_brand_scoped()
    {
        TextSnippet::factory()->count(2)->create(['brand' => Brand::B2B]);
        TextSnippet::factory()->count(1)->create(['brand' => 'test-brand']);

        $response = $this->actingAs($this->superAdmin, 'api')
            ->getJson('/api/management/text-snippets');

        $response->assertStatus(200);
        $response->assertJsonCount(2);
    }

    public function test_super_admin_can_update_snippet()
    {
        $snippet = TextSnippet::factory()->create(['brand' => Brand::B2B]);

        $response = $this->actingAs($this->superAdmin, 'api')
            ->putJson('/api/management/text-snippets/'.$snippet->id, [
                'title' => 'Updated Title',
                'content_html' => '<p>Updated</p>',
            ]);

        $response->assertStatus(200);
        $response->assertJsonPath('success', true);
        $response->assertJsonPath('snippet.title', 'Updated Title');
        $this->assertDatabaseHas('text_snippets', ['id' => $snippet->id, 'title' => 'Updated Title']);
    }

    public function test_super_admin_can_delete_snippet()
    {
        $snippet = TextSnippet::factory()->create(['brand' => Brand::B2B]);

        $response = $this->actingAs($this->superAdmin, 'api')
            ->deleteJson('/api/management/text-snippets/'.$snippet->id);

        $response->assertStatus(200);
        $response->assertJsonPath('success', true);
        $this->assertSoftDeleted('text_snippets', ['id' => $snippet->id]);
        $this->assertNull(TextSnippet::query()->find($snippet->id));
        $this->actingAs($this->superAdmin, 'api')->getJson('/api/management/text-snippets')
            ->assertOk()
            ->assertJsonMissing(['id' => $snippet->id]);
    }

    public function test_snippet_shortcut_is_globally_unique()
    {
        TextSnippet::factory()->create(['shortcut' => 'global-unique', 'brand' => Brand::B2B]);
        $this->expectException(QueryException::class);
        TextSnippet::factory()->create(['shortcut' => 'global-unique', 'brand' => 'test-brand']);
    }
}
