<?php

namespace Tests\Feature;

use App\Services\ImageProcessor;
use App\Services\PhotoProcessingService;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Mockery;
use Symfony\Component\Process\Process;
use Tests\TestCase;

/**
 * Regression coverage for the GD hardening of {@see ImageProcessor::generateThumbnail()}
 * and the residual-file logging of its cleanup helpers.
 *
 * A false `imagecreatetruecolor()` used to be passed to `imagecopyresampled()`,
 * which throws an uncaught TypeError (a 500 with an internal type error), and a
 * partial `imagewebp()` output was left behind for FileDeliveryController to
 * choke on.
 */
class ImageProcessorHardeningTest extends TestCase
{
    public function test_supported_raster_formats_remain_valid(): void
    {
        if (! function_exists('imagecreatetruecolor')
            || ! function_exists('imagejpeg')
            || ! function_exists('imagepng')) {
            $this->markTestSkipped('GD JPEG/PNG encoders are required for raster-format coverage.');
        }

        $directory = $this->makeTempDirectory();
        $image = imagecreatetruecolor(8, 8);
        $color = imagecolorallocate($image, 20, 40, 60);
        imagefill($image, 0, 0, $color);

        try {
            $paths = [
                $directory.'/sample.jpg' => 'image/jpeg',
                $directory.'/sample.png' => 'image/png',
            ];
            imagejpeg($image, $directory.'/sample.jpg', 80);
            imagepng($image, $directory.'/sample.png');

            if (function_exists('imagewebp')) {
                $paths[$directory.'/sample.webp'] = 'image/webp';
                imagewebp($image, $directory.'/sample.webp');
            }

            $processor = new ImageProcessor;
            foreach ($paths as $path => $expectedMime) {
                $this->assertSame($expectedMime, $processor->detectMimeType($path));
                $this->assertTrue($processor->isValidImageFile($path));
            }
        } finally {
            imagedestroy($image);
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_generate_thumbnail_fails_closed_when_gd_cannot_allocate_the_resized_image(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')) {
            $this->markTestSkipped('GD extension not available');
        }

        $directory = $this->makeTempDirectory();
        $source = $directory.'/source.jpg';
        $dest = $directory.'/dest.webp';
        $marker = $dest.ImageProcessor::WATERMARK_MARKER_SUFFIX;

        try {
            $this->writeJpeg($source, 200, 100);
            // A failed generation must not leave a stale image or a marker that
            // points at it.
            file_put_contents($dest, 'stale-partial-output');
            file_put_contents($marker, '{"version":1}');

            $processor = $this->processorWithFailedTrueColor();

            $this->assertFalse($processor->generateThumbnail($source, $dest, 100));

            $this->assertFileExists($source);
            $this->assertFileDoesNotExist($dest);
            $this->assertFileDoesNotExist($marker);
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_residual_failed_output_and_marker_are_logged_when_unlink_fails(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')) {
            $this->markTestSkipped('GD extension not available');
        }

        $directory = $this->makeTempDirectory();
        $source = $directory.'/source.jpg';
        $dest = $directory.'/dest.webp';
        $marker = $dest.ImageProcessor::WATERMARK_MARKER_SUFFIX;

        try {
            $this->writeJpeg($source, 200, 100);
            file_put_contents($dest, 'residual-output');
            file_put_contents($marker, 'residual-marker');
            Log::spy();

            $processor = $this->processorWithFailedTrueColor(unlinkFails: true);

            $this->assertFalse($processor->generateThumbnail($source, $dest, 100));

            // The `photos` disk uses throw => false, so the residual paths must
            // be surfaced instead of silently assumed gone.
            Log::shouldHaveReceived('warning')
                ->with('image_processor.failed_output_unlink_failed', Mockery::on(
                    static fn (array $context): bool => $context['path'] === $dest
                ))
                ->once();
            Log::shouldHaveReceived('warning')
                ->with('image_processor.watermark_marker_unlink_failed', Mockery::on(
                    static fn (array $context): bool => $context['path'] === $marker
                ))
                ->once();

            $this->assertFileExists($dest);
            $this->assertFileExists($marker);
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_oversized_side_dimension_is_rejected_before_gd_decode(): void
    {
        $directory = $this->makeTempDirectory();
        $source = $directory.'/oversized.png';
        $dest = $directory.'/thumbnail.webp';

        try {
            $this->writePngHeader($source, PhotoProcessingService::MAX_IMAGE_DIMENSION + 1, 1);
            $processor = $this->processorWithDecodeSpy();

            $this->assertFalse($processor->generateThumbnail($source, $dest, 800));
            $this->assertSame(0, $processor->decodeCalls);
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_oversized_total_pixels_are_rejected_before_gd_decode(): void
    {
        $directory = $this->makeTempDirectory();
        $source = $directory.'/oversized.png';
        $dest = $directory.'/thumbnail.webp';

        try {
            $this->writePngHeader($source, 10_000, 4_001);
            $processor = $this->processorWithDecodeSpy();

            $this->assertFalse($processor->generateThumbnail($source, $dest, 800));
            $this->assertSame(0, $processor->decodeCalls);
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_oversized_source_bytes_are_rejected_before_gd_decode(): void
    {
        $directory = $this->makeTempDirectory();
        $source = $directory.'/oversized.png';
        $dest = $directory.'/thumbnail.webp';
        $handle = fopen($source, 'wb');
        $this->assertIsResource($handle);

        try {
            fwrite($handle, $this->pngHeader(1, 1));
            $this->assertTrue(ftruncate($handle, PhotoProcessingService::MAX_IMAGE_BYTES + 1));
            fclose($handle);
            $processor = $this->processorWithDecodeSpy();

            $this->assertFalse($processor->generateThumbnail($source, $dest, 800));
            $this->assertSame(0, $processor->decodeCalls);
        } finally {
            if (is_resource($handle)) {
                fclose($handle);
            }
            $this->deleteTempDirectory($directory);
        }
    }

    /**
     * F4: JPEG derivatives must not copy the source metadata. The old
     * `-TagsFromFile … -All:All` invocation copied every tag, GPS included,
     * into the delivered watermarked/scaled file. The exiftool call is a
     * protected seam (like PhotoProcessingService::runExifTool), so the
     * subclass captures the argument list instead of running the binary.
     */
    public function test_scaled_jpeg_derivative_strips_metadata_instead_of_copying_source_tags(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')) {
            $this->markTestSkipped('GD extension not available');
        }

        $directory = $this->makeTempDirectory();
        $source = $directory.'/source.jpg';
        $dest = $directory.'/scaled.jpg';

        try {
            $this->writeJpeg($source, 200, 100);
            $processor = $this->processorCapturingMetadataStrip();

            $this->assertTrue($processor->scaleImage($source, $dest, 100));
            $this->assertFileExists($dest);

            $this->assertSame(
                ['exiftool', '-all=', '-Orientation=1', '-n', '-overwrite_original', $dest],
                $processor->capturedStripArguments,
            );
            $this->assertNotContains('-TagsFromFile', $processor->capturedStripArguments);
            $this->assertNotContains('-All:All', $processor->capturedStripArguments);
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_unscaled_jpeg_derivative_is_reencoded_and_stripped_instead_of_copied_verbatim(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')) {
            $this->markTestSkipped('GD extension not available');
        }

        $directory = $this->makeTempDirectory();
        $source = $directory.'/source.jpg';
        $dest = $directory.'/copy.jpg';

        try {
            $this->writeJpeg($source, 200, 100);
            $processor = $this->processorCapturingMetadataStrip();

            // No max width: the JPEG copy shortcut would have delivered the
            // source bytes (EXIF/GPS included) unchanged.
            $this->assertTrue($processor->scaleImage($source, $dest, null));
            $this->assertFileExists($dest);
            $this->assertSame(
                ['exiftool', '-all=', '-Orientation=1', '-n', '-overwrite_original', $dest],
                $processor->capturedStripArguments,
            );
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_unscaled_jpeg_to_png_is_reencoded_instead_of_copied_verbatim(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')
            || ! function_exists('imagepng')) {
            $this->markTestSkipped('GD extension not available');
        }

        $directory = $this->makeTempDirectory();
        $source = $directory.'/source.jpg';
        $dest = $directory.'/copy.png';

        try {
            $this->writeJpeg($source, 200, 100);
            $processor = $this->processorWithCountingDecode();

            // No max width and a .png destination: the copy shortcut used to
            // key only on the destination extension, so it would have
            // delivered the JPEG source bytes verbatim (EXIF/GPS included)
            // under a .png name. The sniffed source format must gate it.
            $this->assertTrue($processor->scaleImage($source, $dest, null));
            $this->assertFileExists($dest);
            $this->assertGreaterThan(
                0,
                $processor->decodeCalls,
                'A jpg->png unscaled call must take the GD re-encode path, not the copy shortcut.',
            );
            $this->assertSame('image/png', $processor->detectMimeType($dest));
            $this->assertNotSame(hash_file('sha256', $source), hash_file('sha256', $dest));
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_watermarked_jpeg_derivative_strips_metadata_instead_of_copying_source_tags(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')
            || ! function_exists('imagepng') || ! function_exists('imagecopy')) {
            $this->markTestSkipped('GD extension not available');
        }

        $directory = $this->makeTempDirectory();
        Storage::fake('photos');
        $disk = Storage::disk('photos');

        $source = $directory.'/source.jpg';
        $dest = $directory.'/watermarked.jpg';

        try {
            $this->writeJpeg($source, 300, 300);

            // Smallest watermark bucket (300/3 <= 500); a real PNG so the
            // processor decodes it instead of failing closed.
            $watermark = imagecreatetruecolor(10, 10);
            $colour = imagecolorallocatealpha($watermark, 255, 255, 255, 64);
            imagefill($watermark, 0, 0, $colour);
            $watermarkPath = $directory.'/master_500.png';
            imagepng($watermark, $watermarkPath);
            imagedestroy($watermark);
            $disk->put('_watermarks/master_500.png', file_get_contents($watermarkPath));

            $processor = $this->processorCapturingMetadataStrip();

            $this->assertTrue($processor->applyCenteredWatermark($source, $dest, null, 'delivery'));
            $this->assertFileExists($dest);
            $this->assertSame(
                ['exiftool', '-all=', '-Orientation=1', '-n', '-overwrite_original', $dest],
                $processor->capturedStripArguments,
            );
            $this->assertNotContains('-TagsFromFile', $processor->capturedStripArguments);
            $this->assertNotContains('-All:All', $processor->capturedStripArguments);
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    public function test_real_exiftool_strip_removes_gps_from_the_derivative(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagejpeg')
            || ! function_exists('exif_read_data')) {
            $this->markTestSkipped('GD/exif support not available');
        }
        try {
            $exiftoolAvailable = (new Process(['exiftool', '-ver']))->run() === 0;
        } catch (\Throwable) {
            $exiftoolAvailable = false;
        }
        if (! $exiftoolAvailable) {
            $this->markTestSkipped('exiftool binary not available');
        }

        $directory = $this->makeTempDirectory();
        $source = $directory.'/source.jpg';
        $dest = $directory.'/scaled.jpg';

        try {
            $this->writeJpeg($source, 200, 100);
            (new Process(['exiftool', '-GPSLatitude=48.2082', '-GPSLongitude=16.3738', '-ImageDescription=secret-place', '-overwrite_original', $source]))->run();
            $sourceExif = exif_read_data($source) ?: [];
            $this->assertArrayHasKey('GPSLatitude', $sourceExif, 'Fixture source must carry GPS before scaling.');

            $this->assertTrue((new ImageProcessor)->scaleImage($source, $dest, 100));

            $destExif = exif_read_data($dest) ?: [];
            $this->assertArrayNotHasKey('GPSLatitude', $destExif);
            $this->assertArrayNotHasKey('GPSLongitude', $destExif);
            $this->assertArrayNotHasKey('ImageDescription', $destExif);
            $this->assertSame(1, (int) ($destExif['Orientation'] ?? 0));
        } finally {
            $this->deleteTempDirectory($directory);
        }
    }

    /**
     * @return ImageProcessor&object{capturedStripArguments: ?array}
     */
    private function processorCapturingMetadataStrip(): ImageProcessor
    {
        return new class extends ImageProcessor
        {
            /** @var list<string>|null */
            public ?array $capturedStripArguments = null;

            protected function stripJpegMetadata(string $destPath): void
            {
                $this->capturedStripArguments = $this->jpegMetadataStripArguments($destPath);
            }
        };
    }

    private function processorWithFailedTrueColor(bool $unlinkFails = false): ImageProcessor
    {
        return new class($unlinkFails) extends ImageProcessor
        {
            public function __construct(private readonly bool $unlinkFails) {}

            protected function createTrueColorImage(int $width, int $height): \GdImage|false
            {
                return false;
            }

            protected function unlinkPath(string $path): bool
            {
                if ($this->unlinkFails && (is_file($path) || is_link($path))) {
                    return false;
                }

                return parent::unlinkPath($path);
            }
        };
    }

    /**
     * @return ImageProcessor&object{decodeCalls:int}
     */
    private function processorWithCountingDecode(): ImageProcessor
    {
        return new class extends ImageProcessor
        {
            public int $decodeCalls = 0;

            protected function decodeImage(string $path, string $mime): \GdImage|false
            {
                $this->decodeCalls++;

                return parent::decodeImage($path, $mime);
            }
        };
    }

    private function processorWithDecodeSpy(): ImageProcessor
    {
        return new class extends ImageProcessor
        {
            public int $decodeCalls = 0;

            protected function decodeImage(string $path, string $mime): \GdImage|false
            {
                $this->decodeCalls++;

                return false;
            }
        };
    }

    private function writePngHeader(string $path, int $width, int $height): void
    {
        file_put_contents($path, $this->pngHeader($width, $height));
    }

    private function pngHeader(int $width, int $height): string
    {
        return "\x89PNG\r\n\x1a\n"
            .pack('N', 13)
            .'IHDR'
            .pack('NNCCCCC', $width, $height, 8, 2, 0, 0, 0)
            .pack('N', 0);
    }

    private function writeJpeg(string $path, int $width, int $height): void
    {
        $image = imagecreatetruecolor($width, $height);
        $color = imagecolorallocate($image, 10, 20, 30);
        imagefill($image, 0, 0, $color);
        imagejpeg($image, $path, 80);
        imagedestroy($image);
    }

    private function makeTempDirectory(): string
    {
        $directory = sys_get_temp_dir().'/image-processor-hardening-'.bin2hex(random_bytes(8));
        if (! mkdir($directory, 0700, true) && ! is_dir($directory)) {
            throw new \RuntimeException("Unable to create temporary directory [{$directory}].");
        }

        return $directory;
    }

    private function deleteTempDirectory(string $directory): void
    {
        foreach (glob($directory.'/*') ?: [] as $path) {
            @unlink($path);
        }
        @rmdir($directory);
    }
}
