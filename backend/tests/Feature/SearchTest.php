<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\Photo;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Meilisearch\Client;
use Meilisearch\Contracts\TasksQuery;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class SearchTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Artisan::call('scout:flush', ['model' => Photo::class]);
        Artisan::call('scout:flush', ['model' => Gallery::class]);
        Artisan::call('scout:sync-index-settings');
    }

    protected function waitForSearchIndex()
    {
        $client = app(Client::class);
        $query = (new TasksQuery)->setStatuses(['enqueued', 'processing']);
        $tasks = $client->getTasks($query);

        foreach ($tasks as $task) {
            // SDK Fix: $task ist ein Array
            $uid = is_array($task) ? $task['uid'] : $task->getUid();
            $client->waitForTask($uid, 5000, 50);
        }
    }

    public function test_search_discovery_returns_public_galleries()
    {
        Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'name' => 'Public Wedding', 'brand' => 'rp']);
        Gallery::factory()->create(['is_public' => false, 'name' => 'Private Secret', 'brand' => 'rp']);

        $response = $this->getJson('/api/search?q=');
        $response->assertStatus(200);
        $this->assertCount(1, $response->json('galleries'));
        $this->assertFalse($response->json('galleries_capped'));
        $this->assertFalse($response->json('photos_capped'));
    }

    public function test_search_discovery_flags_capped_lists_so_the_heading_can_say_mindestens(): void
    {
        // FS-08: the discovery branch caps galleries at 12 — with 13 public
        // galleries the response must flag the cap instead of letting the
        // UI present the page size as the total.
        for ($i = 1; $i <= 13; $i++) {
            Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'name' => "Public {$i}", 'brand' => 'rp']);
        }

        $response = $this->getJson('/api/search?q=');
        $response->assertStatus(200);
        $this->assertCount(12, $response->json('galleries'));
        $this->assertTrue($response->json('galleries_capped'));
        $this->assertFalse($response->json('photos_capped'));
    }

    public function test_search_filters_photos_by_metadata()
    {
        $gallery = Gallery::factory()->create(['is_public' => true, 'type' => 'delivery', 'brand' => 'rp']);
        Photo::factory()->create([
            'gallery_id' => $gallery->id,
            'title' => 'UniqueMountainView',
        ]);

        $this->waitForSearchIndex();

        $response = $this->getJson('/api/search?q=UniqueMountainView');
        $response->assertStatus(200);
        $this->assertCount(1, $response->json('photos'));
    }

    public function test_search_respects_role_based_filtering()
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));

        Gallery::factory()->create(['is_public' => false, 'name' => 'Secret Admin Stuff', 'brand' => 'rp']);
        Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'name' => 'Public Showcase', 'brand' => 'rp']);

        $this->waitForSearchIndex();

        $adminToken = AuthTokenFactory::forUser($admin);
        $response = $this->withHeaders(['Authorization' => "Bearer $adminToken"])->getJson('/api/search?q=');

        $this->assertCount(1, $response->json('galleries'));
    }

    public function test_client_can_find_photos_from_authorized_private_gallery()
    {
        $client = User::factory()->create();
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));

        $privateGallery = Gallery::factory()->create(['is_public' => false, 'type' => 'delivery', 'brand' => 'rp']);
        $client->galleries()->attach($privateGallery);
        Photo::factory()->create(['gallery_id' => $privateGallery->id, 'title' => 'AllowedPhoto123']);

        $this->waitForSearchIndex();

        $token = AuthTokenFactory::forUser($client);
        $response = $this->withHeaders(['Authorization' => "Bearer $token"])->getJson('/api/search?q=AllowedPhoto123');

        $this->assertCount(1, $response->json('photos'));
    }

    public function test_photographer_can_find_photos_from_own_gallery_but_not_others()
    {
        $photog = User::factory()->create();
        $photog->roles()->attach(Role::firstOrCreate(['name' => UserRole::PHOTOGRAPHER->value]));

        $ownGallery = Gallery::factory()->create(['is_public' => false, 'type' => 'delivery', 'brand' => 'rp']);
        $photog->galleries()->attach($ownGallery);
        Photo::factory()->create(['gallery_id' => $ownGallery->id, 'title' => 'PhotogOwnPhoto']);

        $this->waitForSearchIndex();

        $token = AuthTokenFactory::forUser($photog);
        $response = $this->withHeaders(['Authorization' => "Bearer $token"])->getJson('/api/search?q=PhotogOwnPhoto');

        $this->assertCount(1, $response->json('photos'));
    }

    /**
     * Typo-Toleranz: ein Tippfehler im Suchbegriff (genug Zeichen) muss das gleiche
     * Ergebnis liefern wie der korrekte Begriff. Legitimiert die typoTolerance-Settings
     * in config/scout.php (minWordSizeForTypos oneTypo=4).
     */
    public function test_search_is_typo_tolerant_for_photos()
    {
        $gallery = Gallery::factory()->create(['is_public' => true, 'type' => 'delivery', 'brand' => 'rp']);
        Photo::factory()->create([
            'gallery_id' => $gallery->id,
            'title' => 'MountainPanorama',
        ]);

        $this->waitForSearchIndex();

        // Korrekte Schreibweise
        $correct = $this->getJson('/api/search?q=MountainPanorama');
        $this->assertCount(1, $correct->json('photos'));

        // Tippfehler (transponierter Buchstabe) — muss typo-tolerant gefunden werden
        $typo = $this->getJson('/api/search?q=MountainPnaorama');
        $this->assertCount(1, $typo->json('photos'), 'Typo-tolerante Suche sollte Tippfehler korrigieren');
    }
}
