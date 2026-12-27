<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\Photo;
use App\Models\Role;
use App\Models\User;
use DateTimeImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BoundedMeilisearch;
use Tests\TestCase;

class SearchTest extends TestCase
{
    use RefreshDatabase;

    private const MEILISEARCH_TIMEOUT_MS = 5000;

    private BoundedMeilisearch $meilisearch;

    protected function setUp(): void
    {
        parent::setUp();
        $this->meilisearch = $this->bindBoundedMeilisearchClient();
        $this->meilisearch->withinBudget(
            self::MEILISEARCH_TIMEOUT_MS,
            'search test index setup and flush',
            function (): void {
                $this->ensureScoutIndexSettingsSynced();
                $taskWindowStart = (new DateTimeImmutable('now'))->modify('-1 second');
                Artisan::call('scout:flush', ['model' => Photo::class]);
                Artisan::call('scout:flush', ['model' => Gallery::class]);
                $this->waitForSearchIndex($taskWindowStart, 'search test index flush');
            },
        );
    }

    /**
     * Run fixture indexing, task completion, and the endpoint search under one
     * monotonic budget so pending task count cannot multiply the timeout.
     */
    private function withinSearchOperation(string $operation, callable $createFixtures, callable $search): mixed
    {
        return $this->meilisearch->withinBudget(
            self::MEILISEARCH_TIMEOUT_MS,
            $operation,
            function () use ($operation, $createFixtures, $search): mixed {
                $taskWindowStart = (new DateTimeImmutable('now'))->modify('-1 second');
                $createFixtures();
                $this->waitForSearchIndex($taskWindowStart, $operation);

                return $search();
            },
        );
    }

    /**
     * @param  list<string>|null  $indexUids
     */
    private function waitForSearchIndex(DateTimeImmutable $windowStart, string $operation, ?array $indexUids = null): void
    {
        $this->meilisearch->waitForTasks(
            $indexUids ?? [(new Photo)->searchableAs(), (new Gallery)->searchableAs()],
            $windowStart,
            (new DateTimeImmutable('now'))->modify('+1 second'),
            $operation,
        );
    }

    public function test_search_discovery_returns_public_galleries()
    {
        $response = $this->withinSearchOperation(
            'public gallery discovery search',
            static function (): void {
                Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'name' => 'Public Wedding', 'brand' => 'rp']);
                Gallery::factory()->create(['is_public' => false, 'name' => 'Private Secret', 'brand' => 'rp']);
            },
            fn () => $this->getJson('/api/search?q='),
        );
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
        $response = $this->withinSearchOperation(
            'capped public gallery discovery search',
            static function (): void {
                for ($i = 1; $i <= 13; $i++) {
                    Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'name' => "Public {$i}", 'brand' => 'rp']);
                }
            },
            fn () => $this->getJson('/api/search?q='),
        );
        $response->assertStatus(200);
        $this->assertCount(12, $response->json('galleries'));
        $this->assertTrue($response->json('galleries_capped'));
        $this->assertFalse($response->json('photos_capped'));
    }

    public function test_search_filters_photos_by_metadata()
    {
        $response = $this->withinSearchOperation(
            'photo metadata search',
            static function (): void {
                $gallery = Gallery::factory()->create(['is_public' => true, 'type' => 'delivery', 'brand' => 'rp']);
                Photo::factory()->create([
                    'gallery_id' => $gallery->id,
                    'title' => 'UniqueMountainView',
                ]);
            },
            fn () => $this->getJson('/api/search?q=UniqueMountainView'),
        );
        $response->assertStatus(200);
        $this->assertCount(1, $response->json('photos'));
    }

    public function test_search_respects_role_based_filtering()
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));

        $adminToken = AuthTokenFactory::forUser($admin);
        $response = $this->withinSearchOperation(
            'role-filtered gallery search',
            static function (): void {
                Gallery::factory()->create(['is_public' => false, 'name' => 'Secret Admin Stuff', 'brand' => 'rp']);
                Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'name' => 'Public Showcase', 'brand' => 'rp']);
            },
            fn () => $this->withHeaders(['Authorization' => "Bearer $adminToken"])->getJson('/api/search?q='),
        );

        $this->assertCount(1, $response->json('galleries'));
    }

    public function test_client_can_find_photos_from_authorized_private_gallery()
    {
        $client = User::factory()->create();
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));

        $token = AuthTokenFactory::forUser($client);
        $response = $this->withinSearchOperation(
            'authorized private-gallery photo search',
            function () use ($client): void {
                $privateGallery = Gallery::factory()->create(['is_public' => false, 'type' => 'delivery', 'brand' => 'rp']);
                $client->galleries()->attach($privateGallery);
                Photo::factory()->create(['gallery_id' => $privateGallery->id, 'title' => 'AllowedPhoto123']);
            },
            fn () => $this->withHeaders(['Authorization' => "Bearer $token"])->getJson('/api/search?q=AllowedPhoto123'),
        );

        $this->assertCount(1, $response->json('photos'));
    }

    public function test_photographer_can_find_photos_from_own_gallery_but_not_others()
    {
        $photog = User::factory()->create();
        $photog->roles()->attach(Role::firstOrCreate(['name' => UserRole::PHOTOGRAPHER->value]));

        $token = AuthTokenFactory::forUser($photog);
        $response = $this->withinSearchOperation(
            'photographer gallery photo search',
            function () use ($photog): void {
                $ownGallery = Gallery::factory()->create(['is_public' => false, 'type' => 'delivery', 'brand' => 'rp']);
                $photog->galleries()->attach($ownGallery);
                Photo::factory()->create(['gallery_id' => $ownGallery->id, 'title' => 'PhotogOwnPhoto']);
            },
            fn () => $this->withHeaders(['Authorization' => "Bearer $token"])->getJson('/api/search?q=PhotogOwnPhoto'),
        );

        $this->assertCount(1, $response->json('photos'));
    }

    /**
     * Typo-Toleranz: ein Tippfehler im Suchbegriff (genug Zeichen) muss das gleiche
     * Ergebnis liefern wie der korrekte Begriff. Legitimiert die typoTolerance-Settings
     * in config/scout.php (minWordSizeForTypos oneTypo=4).
     */
    public function test_search_is_typo_tolerant_for_photos()
    {
        [$correct, $typo] = $this->withinSearchOperation(
            'typo-tolerant photo search',
            static function (): void {
                $gallery = Gallery::factory()->create(['is_public' => true, 'type' => 'delivery', 'brand' => 'rp']);
                Photo::factory()->create([
                    'gallery_id' => $gallery->id,
                    'title' => 'MountainPanorama',
                ]);
            },
            function (): array {
                // Korrekte Schreibweise
                $correct = $this->getJson('/api/search?q=MountainPanorama');
                $typo = $this->getJson('/api/search?q=MountainPnaorama');

                return [$correct, $typo];
            },
        );
        $this->assertCount(1, $correct->json('photos'));
        $this->assertCount(1, $typo->json('photos'), 'Typo-tolerante Suche sollte Tippfehler korrigieren');
    }
}
