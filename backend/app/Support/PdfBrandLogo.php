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
        // Both inputs are server-side brand values; constrain them so the
        // helper can never traverse the photos disk or inject SVG markup.
        if (! preg_match('/^[A-Za-z0-9_-]*$/', $prefix)) {
            $prefix = '';
        }
        $color = preg_match('/^#[0-9a-fA-F]{6}$/', $primaryColor) ? $primaryColor : '#1E5631';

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
            $tinted = preg_replace_callback(
                '/((?:fill|stroke)\s*[:=]\s*["\']?)#[0-9a-fA-F]{3,8}/',
                static fn (array $match): string => $match[1].$color,
                $svg,
            ) ?? $svg;

            return 'data:image/svg+xml;base64,'.base64_encode($tinted);
        }

        return null;
    }
}
