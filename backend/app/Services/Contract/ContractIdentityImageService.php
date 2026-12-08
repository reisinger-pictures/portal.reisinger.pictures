<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\ContractIdentityDocument;
use App\Services\ModelFileStore;
use App\Support\BoundFileEncryption;
use App\Support\TempDirectory;
use GdImage;
use Illuminate\Support\Facades\Log;
use RuntimeException;
use Symfony\Component\Process\Process;
use Throwable;

/**
 * Builds the compressed raster embedded on the contract PDF's own
 * "Ausweisdokument" page (#355).
 *
 * The encrypted original is never changed and no plaintext copy is persisted:
 * the document is decrypted in memory, rasterised and re-encoded as JPEG. The
 * returned data URI is the only representation that leaves this process.
 */
final class ContractIdentityImageService
{
    /** Longest edge of the embedded raster. */
    public const MAX_EDGE = 1600;

    public const JPEG_QUALITY = 80;

    /** Bounds the bytes read into memory for one document. */
    private const MAX_SOURCE_BYTES = 12 * 1024 * 1024;

    /** Bounds the decoded pixel budget before any resampling. */
    private const MAX_PIXELS = 40_000_000;

    private const TIMEOUT_SECONDS = 20;

    private const RASTER_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

    private const BOUND_PREFIX = 'KUBND:v1:';

    public function __construct(
        private readonly ModelFileStore $files,
        private readonly BoundFileEncryption $binding,
    ) {}

    /**
     * @return array{data_uri: string, width: int, height: int, bytes: int}|null
     *                                                                           null means the document could not be safely rasterised; callers
     *                                                                           must render a visible failure instead of silently omitting it.
     */
    public function embed(ContractIdentityDocument $document): ?array
    {
        try {
            $bytes = $this->readDocument($document);
            $image = $this->rasterize($bytes);
            $encoded = $this->encodeJpeg($image);
        } catch (Throwable $exception) {
            // Generic log only: never write a storage path or document bytes.
            Log::warning('contract.identity.pdf_image_failed', [
                'document_id' => $document->getKey(),
                'error_type' => $exception::class,
            ]);

            return null;
        }

        return [
            'data_uri' => 'data:image/jpeg;base64,'.base64_encode($encoded['jpeg']),
            'width' => $encoded['width'],
            'height' => $encoded['height'],
            'bytes' => strlen($encoded['jpeg']),
        ];
    }

    /** Decrypt in memory; a bound file must match this document's context. */
    private function readDocument(ContractIdentityDocument $document): string
    {
        $path = (string) $document->storage_path;
        $brand = (string) ($document->brand ?? '');
        $id = (string) $document->getKey();

        if ($path === '' || $brand === '' || $id === '') {
            throw new RuntimeException('Identity document has no storage binding.');
        }

        if ($this->binding->isBound($path)) {
            // A bound envelope from a different tenant/document is refused;
            // it is never passed on as image bytes.
            return $this->binding->read($path, $brand, $id);
        }

        // Legacy signer uploads are encrypted without an envelope.
        $bytes = $this->files->getDecrypted($path);
        if (str_starts_with($bytes, self::BOUND_PREFIX)) {
            throw new RuntimeException('Identity document binding could not be verified.');
        }

        return $bytes;
    }

    private function rasterize(string $bytes): GdImage
    {
        if ($bytes === '' || strlen($bytes) > self::MAX_SOURCE_BYTES) {
            throw new RuntimeException('Identity document is empty or too large to embed.');
        }

        $mime = (new \finfo(FILEINFO_MIME_TYPE))->buffer($bytes);

        if ($mime === 'application/pdf') {
            return $this->rasterizePdf($bytes);
        }

        if (! in_array($mime, self::RASTER_MIMES, true)) {
            throw new RuntimeException('Identity document has an unsupported type.');
        }

        $image = @imagecreatefromstring($bytes);
        if (! $image instanceof GdImage) {
            throw new RuntimeException('Identity raster could not be decoded.');
        }

        return $image;
    }

    /**
     * Render the first page of a PDF identity to a bounded raster.
     *
     * The PNG is plaintext, so it is written into a fresh 0700 subdirectory of
     * the swept app temp area, never into shared /tmp: another process cannot
     * traverse the directory even if the file itself ends up 0644 by umask.
     * A killed worker can only leave an empty directory there, which
     * CleanupTempFiles sweeps like every other app temp artifact.
     */
    private function rasterizePdf(string $bytes): GdImage
    {
        $directory = $this->createRasterDirectory();
        $prefix = $directory.DIRECTORY_SEPARATOR.'page';
        $png = $prefix.'.png';

        try {
            $process = new Process([
                'pdftoppm',
                '-f', '1',
                '-l', '1',
                '-scale-to', (string) self::MAX_EDGE,
                '-png',
                '-singlefile',
                '-',
                $prefix,
            ]);
            $process->setInput($bytes);
            $process->setTimeout(self::TIMEOUT_SECONDS);
            $process->mustRun();

            if (! is_file($png)) {
                throw new RuntimeException('Identity PDF produced no raster.');
            }

            clearstatcache(true, $png);
            $size = filesize($png);
            if ($size === false || $size === 0 || $size > self::MAX_SOURCE_BYTES) {
                throw new RuntimeException('Identity PDF raster is empty or too large.');
            }

            $pngBytes = file_get_contents($png);
            if ($pngBytes === false) {
                throw new RuntimeException('Identity PDF raster could not be read.');
            }

            return $this->decodeRaster($pngBytes);
        } finally {
            $this->removeRasterDirectory($directory, $prefix);
        }
    }

    /** Fresh 0700 directory inside the swept app temp area, never shared /tmp. */
    protected function createRasterDirectory(): string
    {
        $base = TempDirectory::path('contract_identity_pdf');
        $directory = $base.DIRECTORY_SEPARATOR.bin2hex(random_bytes(16));

        if ((! @mkdir($directory, 0700, true) && ! is_dir($directory)) || ! @chmod($directory, 0700)) {
            throw new RuntimeException('Identity PDF could not get a private temporary directory.');
        }

        return $directory;
    }

    /** Remove the prefix, its PNG and the operation directory. */
    protected function removeRasterDirectory(string $directory, string $prefix): void
    {
        @unlink($prefix);
        @unlink($prefix.'.png');
        @rmdir($directory);
    }

    private function decodeRaster(string $bytes): GdImage
    {
        $image = @imagecreatefromstring($bytes);
        if (! $image instanceof GdImage) {
            throw new RuntimeException('Identity raster could not be decoded.');
        }

        return $image;
    }

    /**
     * Downscale to at most MAX_EDGE and re-encode as JPEG. Re-encoding through
     * GD drops EXIF/metadata and flattens transparency onto white — the JPEG
     * itself carries no source path, no OCR text and no metadata.
     *
     * @return array{jpeg: string, width: int, height: int}
     */
    private function encodeJpeg(GdImage $image): array
    {
        $width = imagesx($image);
        $height = imagesy($image);

        if ($width < 1 || $height < 1 || $width * $height > self::MAX_PIXELS) {
            imagedestroy($image);
            throw new RuntimeException('Identity raster has invalid dimensions.');
        }

        $scale = min(1.0, self::MAX_EDGE / max($width, $height));
        $targetWidth = max(1, (int) round($width * $scale));
        $targetHeight = max(1, (int) round($height * $scale));

        $target = imagecreatetruecolor($targetWidth, $targetHeight);
        if ($target === false) {
            imagedestroy($image);
            throw new RuntimeException('Identity raster could not be allocated.');
        }

        imagefill($target, 0, 0, imagecolorallocate($target, 255, 255, 255));
        imagecopyresampled($target, $image, 0, 0, 0, 0, $targetWidth, $targetHeight, $width, $height);
        imagedestroy($image);

        ob_start();
        $ok = imagejpeg($target, null, self::JPEG_QUALITY);
        $jpeg = ob_get_clean();
        imagedestroy($target);

        if ($ok !== true || ! is_string($jpeg) || $jpeg === '') {
            throw new RuntimeException('Identity raster could not be JPEG encoded.');
        }

        return ['jpeg' => $jpeg, 'width' => $targetWidth, 'height' => $targetHeight];
    }
}
