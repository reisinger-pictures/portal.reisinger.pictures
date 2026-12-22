<?php

namespace Tests\Feature;

use App\Http\Controllers\PhotoDownloadController;
use App\Models\DownloadLog;
use App\Models\Gallery;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Models\Photo;
use App\Models\User;
use App\Services\ImageProcessor;
use App\Services\MediaVisibilityService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\Process\Exception\ProcessTimedOutException;
use Symfony\Component\Process\Process;
use Tests\Support\AuthTokenFactory;
use Tests\Support\UsesIsolatedTempDirectory;
use Tests\TestCase;
use ZipArchive;

class PhotoDownloadControllerTest extends TestCase
{
    use RefreshDatabase;
    use UsesIsolatedTempDirectory;

    /**
     * Wall-clock budget for the exiftool read-back that verifies a download.
     *
     * A healthy `exiftool` invocation needs roughly 0.1 s and measured process
     * lifetimes stay far below one second even at high host concurrency, so
     * Symfony's 60 s default is not a safety limit for the binary: it is a
     * limit on how long the *test process* may be starved by the host. On an
     * oversubscribed runner that budget expires while exiftool has long
     * finished, which turned a slow-but-successful verification into a hard
     * failure. The bound below only keeps a genuinely stuck process from
     * hanging the suite; the production timeout is deliberately untouched.
     */
    private const EXIFTOOL_VERIFICATION_TIMEOUT = 300.0;

    /**
     * One retry absorbs a single starved poll. exiftool only reads the
     * delivered file here, so a retry is side-effect free and cannot mask a
     * metadata mismatch: the assertions run on the output of whichever attempt
     * completed.
     */
    private const EXIFTOOL_VERIFICATION_ATTEMPTS = 2;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpIsolatedTempDirectory();
        $this->useTemporaryStorageDisk('photos');
    }

    protected function tearDown(): void
    {
        $this->tearDownIsolatedTempDirectory();

        parent::tearDown();
    }

    private function useArchiveControllerWithoutExifTool(): void
    {
        $this->app->instance(PhotoDownloadController::class, new ArchiveAuditPhotoDownloadController(
            app(ImageProcessor::class),
            app(MediaVisibilityService::class),
        ));
    }

    private function publicZipLockKey(): string
    {
        return 'zip_public_'.hash('sha256', '127.0.0.1');
    }

    public function test_authorized_user_can_download_single_image_and_metadata_is_injected()
    {
        $user = User::factory()->create(['name' => 'Max Mustermann', 'flatrate_level' => 'original', 'brand' => 'rp']);
        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);

        $photographer = User::factory()->create(['name' => 'Test Fotograf']);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id, 'user_id' => $photographer->id]);

        $fixturePath = base_path('tests/Fixtures/sample.jpg');
        $this->assertTrue(file_exists($fixturePath), 'Fixture sample.jpg fehlt!');

        $content = file_get_contents($fixturePath);
        Storage::disk('photos')->put($gallery->id.'/'.$photo->filename, $content);

        $token = AuthTokenFactory::forUser($user);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->get('/api/photos/'.$photo->id.'/download');

        $response->assertStatus(200);
        $response->assertDownload();

        $this->assertDatabaseHas('download_logs', [
            'user_id' => $user->id,
            'item_type' => 'single_image',
            'resolution_tier' => 'original',
        ]);

        $downloadedFilePath = $response->getFile()->getPathname();

        $imageSize = @getimagesize($downloadedFilePath);
        $this->assertNotFalse($imageSize, 'Die heruntergeladene Datei ist kein valides Bild.');

        $metaData = $this->readExifMetadata($downloadedFilePath, 'single download with injected metadata');

        $this->assertArrayHasKey('SpecialInstructions', $metaData, 'SpecialInstructions fehlen in den Metadaten.');
        $this->assertStringContainsString('Max Mustermann', $metaData['SpecialInstructions']);

        $this->assertTrue(
            isset($metaData['Creator']) || isset($metaData['By-line']) || isset($metaData['Artist']),
            'Urheber (Creator/By-line/Artist) fehlt in den Metadaten.'
        );
    }

    public function test_editorial_only_flag_is_injected_into_metadata()
    {
        $user = User::factory()->create(['name' => 'Editorial Tester', 'flatrate_level' => 'original', 'brand' => 'rp']);
        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false, 'is_editorial_only' => true]);
        $user->galleries()->attach($gallery);

        $photographer = User::factory()->create(['name' => 'Test Fotograf']);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id, 'user_id' => $photographer->id]);

        $fixturePath = base_path('tests/Fixtures/sample.jpg');
        $content = file_get_contents($fixturePath);
        Storage::disk('photos')->put($gallery->id.'/'.$photo->filename, $content);

        $token = AuthTokenFactory::forUser($user);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->get('/api/photos/'.$photo->id.'/download');

        $response->assertStatus(200);

        $downloadedFilePath = $response->getFile()->getPathname();

        $metaData = $this->readExifMetadata($downloadedFilePath, 'editorial-only single download');

        $this->assertArrayHasKey('SpecialInstructions', $metaData);
        $this->assertStringContainsString('EDITORIAL USE ONLY', $metaData['SpecialInstructions']);
    }

    public function test_guest_can_download_public_gallery_zip_and_structure_is_valid()
    {
        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => true, 'is_free_download' => true, 'slug' => 'test-zip']);
        $p1 = Photo::factory()->create(['gallery_id' => $gallery->id]);
        $p2 = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $fixturePath = base_path('tests/Fixtures/sample.jpg');
        $content = file_get_contents($fixturePath);
        Storage::disk('photos')->put($gallery->id.'/'.$p1->filename, $content);
        Storage::disk('photos')->put($gallery->id.'/'.$p2->filename, $content);

        Storage::disk('photos')->makeDirectory($gallery->id.'/_watermarked');
        Storage::disk('photos')->put($gallery->id.'/_watermarked/'.$p1->filename, $content);
        Storage::disk('photos')->put($gallery->id.'/_watermarked/'.$p2->filename, $content);

        $response = $this->get('/api/galleries/'.$gallery->id.'/download-zip');
        $response->assertStatus(200);

        $tempZipPath = $this->isolatedTempPath('test_dl_'.uniqid().'.zip');
        if (! is_dir(dirname($tempZipPath))) {
            mkdir(dirname($tempZipPath), 0755, true);
        }

        ob_start();
        $response->sendContent();
        $zipContent = ob_get_clean();
        file_put_contents($tempZipPath, $zipContent);

        $zip = new ZipArchive;
        $res = $zip->open($tempZipPath);
        $this->assertTrue($res === true, 'Das generierte ZIP-Archiv ist korrupt.');

        $this->assertNotFalse($zip->locateName($p1->id.'_ORIGINAL.jpg'), 'pic1_ORIGINAL.jpg fehlt im ZIP');
        $this->assertNotFalse($zip->locateName($p2->id.'_ORIGINAL.jpg'), 'pic2_ORIGINAL.jpg fehlt im ZIP');
        $zip->close();

        unlink($tempZipPath);

        $this->assertDatabaseHas('download_logs', [
            'user_id' => null,
            'user_name_snapshot' => 'Gast',
            'item_type' => 'full_zip',
            'gallery_id' => $gallery->id,
            'photo_count' => 2,
        ]);
    }

    public function test_gallery_zip_preparations_use_distinct_scratch_files_for_the_same_photo(): void
    {
        config(['scout.driver' => 'null']);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
        ]);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);
        Storage::disk('photos')->put(
            $gallery->id.'/'.$photo->filename,
            file_get_contents(base_path('tests/Fixtures/sample.jpg')),
        );
        $this->actingAs(User::factory()->create(), 'api');
        $this->useArchiveControllerWithoutExifTool();

        $this->get("/api/galleries/{$gallery->id}/download-zip")->assertStatus(200);
        $this->get("/api/galleries/{$gallery->id}/download-zip")->assertStatus(200);

        $scratchFiles = glob($this->isolatedTempDir('photo_download').'/base_scale_'.$photo->id.'_original_*.jpg');
        $this->assertIsArray($scratchFiles);
        $this->assertCount(2, $scratchFiles);
        $this->assertNotSame($scratchFiles[0], $scratchFiles[1]);
    }

    public function test_public_guest_zip_is_limited_by_an_ip_lock_until_stream_completion(): void
    {
        config(['scout.driver' => 'null']);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
        ]);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);
        Storage::disk('photos')->put(
            $gallery->id.'/'.$photo->filename,
            file_get_contents(base_path('tests/Fixtures/sample.jpg')),
        );
        $this->useArchiveControllerWithoutExifTool();
        $lockKey = $this->publicZipLockKey();

        $response = $this->get("/api/galleries/{$gallery->id}/download-zip");
        $response->assertStatus(200);
        $this->assertFalse(Cache::lock($lockKey, 3600)->get());

        ob_start();
        try {
            $response->sendContent();
        } finally {
            ob_end_clean();
        }

        $probe = Cache::lock($lockKey, 3600);
        $this->assertTrue($probe->get());
        $probe->release();
    }

    public function test_public_guest_zip_shutdown_fallback_releases_lock_when_stream_never_runs(): void
    {
        $lockKey = $this->publicZipLockKey();
        $lock = Cache::lock($lockKey, 3600);
        $this->assertTrue($lock->get());

        $method = new \ReflectionMethod(PhotoDownloadController::class, 'registerPublicDownloadLockCleanup');
        $release = $method->invoke(app(PhotoDownloadController::class), $lock);
        $probe = null;

        try {
            // PHP does not expose a way to run queued shutdown handlers during
            // a test without ending the process; invoke the registered callback
            // directly to cover the case where the stream callback never runs.
            $release();

            $probe = Cache::lock($lockKey, 3600);
            $this->assertTrue($probe->get(), 'The shutdown callback should release the public ZIP lock.');

            // Calling the normal cleanup path after shutdown cleanup is a no-op
            // and must not release a lock acquired by another request.
            $release();
            $this->assertFalse(Cache::lock($lockKey, 3600)->get());
        } finally {
            $probe?->release();
            $release();
        }
    }

    public function test_second_public_guest_zip_from_the_same_ip_gets_429_when_the_lock_is_held(): void
    {
        config(['scout.driver' => 'null']);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
        ]);
        $lock = Cache::lock($this->publicZipLockKey(), 3600);
        $this->assertTrue($lock->get());

        $this->getJson("/api/galleries/{$gallery->id}/download-zip")
            ->assertStatus(429)
            ->assertJson(['error' => 'Es läuft bereits ein ZIP-Download von dieser Adresse. Bitte warten Sie, bis dieser abgeschlossen ist.']);

        $lock->release();
    }

    public function test_authenticated_gallery_zip_is_not_blocked_by_a_public_guest_lock(): void
    {
        config(['scout.driver' => 'null']);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
        ]);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);
        Storage::disk('photos')->put(
            $gallery->id.'/'.$photo->filename,
            file_get_contents(base_path('tests/Fixtures/sample.jpg')),
        );
        $this->useArchiveControllerWithoutExifTool();
        $lock = Cache::lock($this->publicZipLockKey(), 3600);
        $this->assertTrue($lock->get());

        $response = $this->actingAs(User::factory()->create(), 'api')
            ->get("/api/galleries/{$gallery->id}/download-zip");
        $response->assertStatus(200);
        ob_start();
        try {
            $response->sendContent();
        } finally {
            ob_end_clean();
        }

        $this->assertFalse(Cache::lock($this->publicZipLockKey(), 3600)->get());
        $lock->release();
    }

    public function test_public_guest_zip_releases_its_ip_lock_when_preparation_fails(): void
    {
        config(['scout.driver' => 'null']);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
        ]);
        $this->useArchiveControllerWithoutExifTool();

        $this->getJson("/api/galleries/{$gallery->id}/download-zip")
            ->assertStatus(422)
            ->assertJson(['error' => 'Der ZIP-Download enthält keine Bilder.']);

        $probe = Cache::lock($this->publicZipLockKey(), 3600);
        $this->assertTrue($probe->get());
        $probe->release();
    }

    public function test_empty_public_gallery_zip_returns_422_without_a_download_log(): void
    {
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
            'slug' => 'empty-zip',
        ]);

        $this->get("/api/galleries/{$gallery->id}/download-zip")
            ->assertStatus(422)
            ->assertJson(['error' => 'Der ZIP-Download enthält keine Bilder.']);

        $this->assertDatabaseCount('download_logs', 0);
    }

    /**
     * The audit payload of a large archive is bounded, the count is not.
     *
     * `PhotoDownloadController::MAX_AUDIT_IDS` caps the diagnostic identifier
     * list at 500 entries so that a huge archive cannot turn the JSON column
     * into a data dump. The prepared count stays truthful: it is the number of
     * distinct photos that were actually prepared, and it is what the payout
     * calculation and the archive itself are based on.
     *
     * Regression proof: dropping the `count($bounded) >= self::MAX_AUDIT_IDS`
     * break in `PhotoDownloadController::boundedAuditIds()` stores all 501
     * identities, and the `assertCount(500, ...)` on `payload.photo_ids`
     * fails with "Failed asserting that actual size 501 matches expected size
     * 500". The count assertions stay green either way — `payload.photo_count`
     * and the `photo_count` column hold 501 with and without the cap — which
     * is the point of the contract.
     */
    public function test_gallery_zip_audit_payload_caps_photo_ids_and_keeps_the_full_photo_count(): void
    {
        // The search index is not part of the contract under test, and 501
        // indexed photos would turn this test into a Meilisearch load test.
        config(['scout.driver' => 'null']);

        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
            'is_free_download' => true,
            'slug' => 'large-zip',
        ]);
        $photographer = User::factory()->create();
        $content = (string) file_get_contents(base_path('tests/Fixtures/sample.jpg'));

        // One more photo than the audit payload may carry.
        foreach (range(1, 501) as $index) {
            $photo = Photo::factory()->create([
                'gallery_id' => $gallery->id,
                'user_id' => $photographer->id,
                'title' => 'Archive photo '.$index,
                'description' => 'Archive photo '.$index,
            ]);
            Storage::disk('photos')->put($gallery->id.'/'.$photo->filename, $content);
        }

        // Preparing an archive writes the metadata of every single file
        // through exiftool, which would dominate the runtime of this test.
        // The audit payload is derived from the prepared file list, not from
        // the metadata, so the metadata write is the only part that is
        // skipped.
        $this->app->instance(PhotoDownloadController::class, new ArchiveAuditPhotoDownloadController(
            app(ImageProcessor::class),
            app(MediaVisibilityService::class),
        ));

        $this->get("/api/galleries/{$gallery->id}/download-zip")
            ->assertStatus(200);

        $log = DownloadLog::sole();

        // The archive is prepared in the gallery's photo order, so the stored
        // identities are the first 500 of exactly that order.
        $preparedPhotoIds = $gallery->photos()->pluck('id')->all();
        $this->assertCount(501, $preparedPhotoIds);

        $this->assertCount(500, $log->payload['photo_ids']);
        $this->assertSame(array_slice($preparedPhotoIds, 0, 500), $log->payload['photo_ids']);

        // The count is the number of prepared files, not the number of
        // identities the payload could carry.
        $this->assertSame(501, $log->payload['photo_count']);
        $this->assertSame(501, $log->photo_count);
    }

    public function test_user_cannot_download_private_photo_from_unauthorized_gallery()
    {
        $user1 = User::factory()->create();
        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $token1 = AuthTokenFactory::forUser($user1);

        $this->withHeaders(['Authorization' => "Bearer $token1"])
            ->get("/api/photos/{$photo->id}/download")
            ->assertStatus(403);

        $this->withHeaders(['Authorization' => "Bearer $token1"])
            ->get("/api/galleries/{$gallery->id}/download-zip")
            ->assertStatus(403);
    }

    public function test_disputed_or_refunded_order_blocks_download()
    {
        $user = User::factory()->create(['flatrate_level' => 'none', 'brand' => 'rp']);
        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $fixturePath = base_path('tests/Fixtures/sample.jpg');
        Storage::disk('photos')->put($gallery->id.'/'.$photo->filename, file_get_contents($fixturePath));

        $order = Order::create([
            'user_id' => $user->id,
            'status' => 'disputed',
            'brand' => 'rp',
            'total_amount' => 3500,
        ]);

        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'RE-DISPUTE',
            'brand' => 'rp',
            'customer_details' => [
                'name' => 'Test Kunde',
                'items' => [
                    ['photoId' => $photo->id, 'tier' => 'original', 'price' => 3500],
                ],
            ],
            'total_net' => 3500,
            'total_gross' => 3500,
            'tax_rate' => 0,
        ]);

        $token = AuthTokenFactory::forUser($user);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->get("/api/photos/{$photo->id}/download?tier=original")
            ->assertStatus(403);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->get("/api/orders/{$order->id}/download-zip")
            ->assertStatus(403);

        $order->update(['status' => 'paid']);

        // Positional throttle middleware uses the authenticated user ID as its
        // key, so the requests above and below share one counter. This test is
        // about the disputed-to-paid transition, not rate limiting.
        RateLimiter::clear(sha1((string) $user->getAuthIdentifier()));

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->get("/api/photos/{$photo->id}/download?tier=original")
            ->assertStatus(200);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->get("/api/orders/{$order->id}/download-zip")
            ->assertStatus(200);
    }

    public function test_paid_order_zip_log_links_order_and_gallery(): void
    {
        $user = User::factory()->create();
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
        ]);
        $photos = Photo::factory()->count(2)->create(['gallery_id' => $gallery->id]);

        // The prepared archive is derived from real files on the photos disk, so
        // the fixture has to write the source images just like the production
        // import does. Without them the ZIP branch prepares nothing and returns
        // the documented 422 instead of a download log.
        $content = (string) file_get_contents(base_path('tests/Fixtures/sample.jpg'));
        foreach ($photos as $photo) {
            Storage::disk('photos')->put($gallery->id.'/'.$photo->filename, $content);
        }

        $order = Order::factory()->paid()->create([
            'user_id' => $user->id,
            'brand' => 'rp',
        ]);

        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-DOWNLOAD-LOG',
            'brand' => 'rp',
            'customer_details' => [
                'items' => $photos->map(fn (Photo $photo): array => [
                    'photoId' => $photo->id,
                    'tier' => 'original',
                    'price' => 1750,
                ])->all(),
            ],
            'total_net' => 3500,
            'total_gross' => 3500,
            'tax_rate' => 0,
        ]);

        $this->actingAs($user, 'api')
            ->get("/api/orders/{$order->id}/download-zip")
            ->assertStatus(200);

        $log = DownloadLog::sole();
        $this->assertSame($order->id, $log->order_id);
        $this->assertSame($gallery->id, $log->gallery_id);
        // photo_count is derived from the two prepared files, not from the
        // number of persisted Photo rows and not from the legacy default of 1.
        $this->assertSame(2, $log->photo_count);
    }

    public function test_paid_order_zip_without_source_file_returns_422_without_a_download_log(): void
    {
        $user = User::factory()->create();
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
        ]);
        // Orderable and visible, but the source file never reached the photos
        // disk. Preparation therefore yields zero files and the archive branch
        // must fail closed instead of logging a zero-count ZIP.
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $order = Order::factory()->paid()->create([
            'user_id' => $user->id,
            'brand' => 'rp',
        ]);

        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-EMPTY-ZIP',
            'brand' => 'rp',
            'customer_details' => [
                'items' => [
                    ['photoId' => $photo->id, 'tier' => 'original', 'price' => 3500],
                ],
            ],
            'total_net' => 3500,
            'total_gross' => 3500,
            'tax_rate' => 0,
        ]);

        $this->actingAs($user, 'api')
            ->getJson("/api/orders/{$order->id}/download-zip")
            ->assertStatus(422)
            ->assertJson(['message' => 'Der ZIP-Download enthält keine Bilder.']);

        $this->assertDatabaseCount('download_logs', 0);
    }

    public function test_paid_order_zip_counts_only_prepared_files_when_one_source_is_missing(): void
    {
        $user = User::factory()->create();
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => true,
        ]);
        $present = Photo::factory()->create(['gallery_id' => $gallery->id]);
        $missing = Photo::factory()->create(['gallery_id' => $gallery->id]);

        // Only the first ordered item has a source file. The derivation must
        // report one prepared file, not the two ordered items.
        Storage::disk('photos')->put(
            $gallery->id.'/'.$present->filename,
            (string) file_get_contents(base_path('tests/Fixtures/sample.jpg')),
        );

        $order = Order::factory()->paid()->create([
            'user_id' => $user->id,
            'brand' => 'rp',
        ]);

        InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'P-PARTIAL-ZIP-COUNT',
            'brand' => 'rp',
            'customer_details' => [
                'items' => [
                    ['photoId' => $present->id, 'tier' => 'original', 'price' => 1750],
                    ['photoId' => $missing->id, 'tier' => 'original', 'price' => 1750],
                ],
            ],
            'total_net' => 3500,
            'total_gross' => 3500,
            'tax_rate' => 0,
        ]);

        $this->actingAs($user, 'api')
            ->get("/api/orders/{$order->id}/download-zip")
            ->assertStatus(200);

        $log = DownloadLog::sole();
        $this->assertSame(1, $log->photo_count);
        $this->assertSame(1, $log->payload['photo_count']);
        $this->assertSame([(string) $present->id], $log->payload['photo_ids']);
    }

    public function test_gallery_zip_fails_closed_when_watermark_bucket_is_missing(): void
    {
        $user = User::factory()->create(['flatrate_level' => 'web', 'brand' => 'rp']);
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'is_public' => false,
            'is_free_download' => false,
            'brand' => 'rp',
        ]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);
        Storage::disk('photos')->put(
            $gallery->id.'/'.$photo->filename,
            file_get_contents(base_path('tests/Fixtures/sample.jpg')),
        );
        $token = AuthTokenFactory::forUser($user);

        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->get('/api/galleries/'.$gallery->id.'/download-zip?tier=web')
            ->assertStatus(500)
            ->assertJson(['error' => 'SECURITY: Watermark-Fail.']);

        $this->assertDatabaseCount('download_logs', 0);
    }

    public function test_flatrate_user_can_view_original_without_watermark()
    {
        $user = User::factory()->create(['flatrate_level' => 'web', 'brand' => 'rp']);
        $gallery = Gallery::factory()->create(['type' => 'delivery', 'is_public' => false]);
        $user->galleries()->attach($gallery);
        $photo = Photo::factory()->create(['gallery_id' => $gallery->id]);

        $fixturePath = base_path('tests/Fixtures/sample.jpg');
        Storage::disk('photos')->put($gallery->id.'/'.$photo->filename, file_get_contents($fixturePath));

        $token = AuthTokenFactory::forUser($user);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->get('/api/media/'.$gallery->slug.'/'.$photo->id.'.jpg');

        $response->assertStatus(200);
        $response->assertHeader('Content-Type', 'image/jpeg');
        $this->assertStringContainsString(
            'immutable',
            (string) $response->headers->get('Cache-Control'),
            'Original-Auslieferung ohne immutable Cache-Header.'
        );

        // Ein leeres oder watermarked Ergebnis wäre mit dem reinen 200-Orakel grün geblieben.
        $delivered = file_get_contents($response->getFile()->getPathname());
        $this->assertSame(file_get_contents($fixturePath), $delivered, 'Die Flatrate-Auslieferung liefert nicht die Originalbytes.');
    }

    /**
     * Read back the metadata the download pipeline actually wrote.
     *
     * The assertions stay on the real exiftool output; only the wall-clock
     * budget of this verification process is decoupled from the host load that
     * the production path inherits.
     *
     * @return array<string, mixed>
     */
    private function readExifMetadata(string $path, string $context): array
    {
        $this->assertFileExists($path, "Die heruntergeladene Datei [{$context}] fehlt auf der Platte.");

        $process = null;
        $failure = null;

        for ($attempt = 1; $attempt <= self::EXIFTOOL_VERIFICATION_ATTEMPTS; $attempt++) {
            $process = new Process(['exiftool', '-json', $path]);
            $process->setTimeout(self::EXIFTOOL_VERIFICATION_TIMEOUT);

            try {
                $process->run();
                $failure = null;

                break;
            } catch (ProcessTimedOutException $exception) {
                // A timeout already stopped the child, and this invocation only
                // reads the delivered file, so retrying cannot double-apply a
                // side effect.
                $failure = $exception;
            }
        }

        $this->assertNull(
            $failure,
            sprintf(
                'exiftool did not finish within %.1fs for [%s] after %d attempts on this host.',
                self::EXIFTOOL_VERIFICATION_TIMEOUT,
                $context,
                self::EXIFTOOL_VERIFICATION_ATTEMPTS,
            ),
        );

        $this->assertInstanceOf(Process::class, $process);
        $this->assertTrue(
            $process->isSuccessful(),
            "ExifTool konnte nicht ausgeführt werden [{$context}] (exit {$process->getExitCode()}): ".$process->getErrorOutput(),
        );

        $decoded = json_decode($process->getOutput(), true);
        $this->assertIsArray($decoded, "ExifTool lieferte kein JSON [{$context}]: ".$process->getOutput());
        $this->assertArrayHasKey(0, $decoded, "ExifTool lieferte kein Metadaten-Objekt [{$context}].");

        return $decoded[0];
    }
}

/**
 * Prepares an archive without writing the metadata of every single file.
 *
 * The metadata injection runs `exiftool` once per prepared file, which would
 * take minutes for an archive of 501 files. The audit payload under test is
 * derived from the prepared file list — the photo and gallery identities and
 * their count — and not from the metadata, so only the metadata write is
 * skipped here. Every other boundary of the archive preparation stays the
 * production one.
 */
class ArchiveAuditPhotoDownloadController extends PhotoDownloadController
{
    protected function injectMetadata($sourcePath, $photo, $userName, $customConditions = null)
    {
        return $sourcePath;
    }
}
