<?php

namespace Tests\Feature;

use App\Jobs\DeletePhotoFilesJob;
use App\Models\Gallery;
use App\Models\Photo;
use App\Services\ImageProcessor;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression: watermarked derivatives carry a `{dest}.watermark.json`
 * provenance marker. The photo-delete job and the derivative cleanup command
 * used to remove only the images, so every manual delete left the marker
 * siblings behind as a permanent disk leak.
 *
 * AIS-2: the same delete must stay a no-op when the files are already gone, so
 * each test runs the delete twice and asserts the disk state after the second
 * run instead of trusting a bare exit code.
 */
class WatermarkMarkerCleanupTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->useTemporaryStorageDisk('photos');
    }

    public function test_delete_photo_files_job_removes_watermark_markers_alongside_images(): void
    {
        $galleryId = (string) Str::uuid();
        $filename = 'photo.jpg';
        $photoId = (string) Str::uuid();

        $imagePaths = [
            "{$galleryId}/{$filename}",
            "{$galleryId}/_watermarked/{$filename}",
        ];
        foreach (Photo::DERIVATIVE_SIZES as $size) {
            $imagePaths[] = "{$galleryId}/_thumbs/{$size}/{$photoId}.webp";
            $imagePaths[] = "{$galleryId}/_thumbs/_watermarked/{$size}/{$photoId}.webp";
        }

        $paths = $this->withMarkers($imagePaths);
        foreach ($paths as $path) {
            Storage::disk('photos')->put($path, 'derivative-bytes');
        }

        $job = new DeletePhotoFilesJob($galleryId, $filename, $photoId);
        $job->handle();

        foreach ($paths as $path) {
            Storage::disk('photos')->assertMissing($path);
        }

        // Second run over already-deleted paths: must not throw and must leave
        // no image or marker behind.
        $job->handle();

        $this->assertSame([], Storage::disk('photos')->allFiles());
    }

    public function test_cleanup_derivatives_removes_watermark_markers_of_stale_photos(): void
    {
        $gallery = Gallery::factory()->create();
        $photo = Photo::factory()->create([
            'gallery_id' => $gallery->id,
            'last_accessed_at' => Carbon::now()->subDays(15),
        ]);

        $imagePaths = [
            $gallery->id.'/_thumbs/800/'.$photo->id.'.webp',
            $gallery->id.'/_thumbs/_watermarked/800/'.$photo->id.'.webp',
        ];
        $paths = $this->withMarkers($imagePaths);
        foreach ($paths as $path) {
            Storage::disk('photos')->put($path, 'derivative-bytes');
        }

        $this->artisan('app:cleanup-derivatives')->assertExitCode(0);

        foreach ($paths as $path) {
            Storage::disk('photos')->assertMissing($path);
        }

        // Second sweep over the same stale photo: nothing left to delete.
        $this->artisan('app:cleanup-derivatives')->assertExitCode(0);

        $this->assertSame([], Storage::disk('photos')->allFiles());
    }

    /**
     * @param  array<int, string>  $imagePaths
     * @return array<int, string>
     */
    private function withMarkers(array $imagePaths): array
    {
        $paths = $imagePaths;
        foreach ($imagePaths as $imagePath) {
            $paths[] = $imagePath.ImageProcessor::WATERMARK_MARKER_SUFFIX;
        }

        return $paths;
    }
}
