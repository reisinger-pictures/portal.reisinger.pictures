<?php

namespace App\Support;

use Illuminate\Support\Facades\Storage;

/**
 * Brand logo for PDFs: uses the established watermark SVG asset from the
 * `photos` disk, tinted to the brand's primary color (#1E5631 dark green).
 *
 * The underlying `_watermarks/watermark.svg` uses the turquoise photo
 * watermark color (#2A9D8F). Recoloring only the PDF-embedded copy keeps photo
 * watermarks untouched while every PDF (contract, invoice, offer, contact
 * sheet) carries the dark-green branding icon.
 */
readonly class PdfBrandLogo
{
    public static function dataUri(string $prefix = '', string $primaryColor = '#1E5631'): ?string
    {
        $disk = Storage::disk('photos');
        $candidates = array_unique([
            '_watermarks/'.$prefix.'watermark.svg',
            '_watermarks/watermark.svg',
        ]);

        foreach ($candidates as $candidate) {
            $path = $disk->path($candidate);
            if (! is_file($path)) {
                continue;
            }

            $svg = (string) file_get_contents($path);
            $tinted = preg_replace(
                '/\b(fill|stroke)="#[0-9a-fA-F]{3,8}"/',
                '$1="'.$primaryColor.'"',
                $svg,
            ) ?? $svg;

            return 'data:image/svg+xml;base64,'.base64_encode($tinted);
        }

        return null;
    }
}
