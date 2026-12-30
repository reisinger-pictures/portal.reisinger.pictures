<?php

namespace App\Support;

use RuntimeException;
use Symfony\Component\Process\Process;

/**
 * Renders HTML to PDF bytes through the native bloodpdf CLI.
 *
 * The engine reads only the temporary input HTML written here; all images in
 * our templates are embedded as data URIs, so no local file access is needed.
 * A non-zero exit status or unexpected output fails closed. Core WinAnsi fonts
 * stay bit-compatible with historical PDFs; when HTML contains a character
 * outside Windows-1252, `--font` embeds the configured TrueType font so names
 * are not silently replaced by question marks (and fails closed without one).
 */
final class BloodPdfRenderer
{
    public function render(string $html): string
    {
        $binary = (string) config('pdf.bloodpdf.binary');
        if ($binary === '' || ! is_executable($binary)) {
            throw new RuntimeException('bloodpdf binary is not executable: '.$binary);
        }

        $input = tempnam(sys_get_temp_dir(), 'bloodpdf-in-');
        if ($input === false) {
            throw new RuntimeException('Could not allocate temporary file for bloodpdf input.');
        }

        $output = false;
        try {
            $output = tempnam(sys_get_temp_dir(), 'bloodpdf-out-');
            if ($output === false) {
                throw new RuntimeException('Could not allocate temporary file for bloodpdf output.');
            }

            if (file_put_contents($input, $html) === false) {
                throw new RuntimeException('Could not write bloodpdf input HTML.');
            }

            $command = [
                $binary,
                $input,
                '-o',
                $output,
                '--page-size',
                'A4',
                '--margin',
                (string) config('pdf.bloodpdf.margin', '12mm'),
            ];

            if (! self::isWinAnsiRepresentable($html)) {
                $font = (string) config('pdf.bloodpdf.font', '');
                if ($font === '' || ! is_readable($font)) {
                    throw new RuntimeException('bloodpdf requires a readable TrueType font (BLOODPDF_FONT) for characters outside Windows-1252.');
                }

                // Registering one Unicode font switches the whole document to
                // embedded CID glyphs; DejaVu Sans covers European scripts and
                // common symbols, but exotic scripts outside its cmap remain an
                // accepted limitation of the spike.
                $command[] = '--font';
                $command[] = 'DejaVu Sans='.$font;
            }

            $process = new Process($command, timeout: max(1, (int) config('pdf.bloodpdf.timeout', 60)));
            $process->run();

            if (! $process->isSuccessful()) {
                throw new RuntimeException('bloodpdf failed: '.$process->getErrorOutput());
            }

            $bytes = (string) file_get_contents($output);
            if (! str_starts_with($bytes, '%PDF-') || ! str_contains($bytes, '%%EOF')) {
                throw new RuntimeException('bloodpdf did not produce a complete PDF document.');
            }

            return $bytes;
        } finally {
            @unlink($input);
            if ($output !== false) {
                @unlink($output);
            }
        }
    }

    /** Core WinAnsi fonts can only encode characters representable in Windows-1252. */
    private static function isWinAnsiRepresentable(string $html): bool
    {
        // HTML entities and CSS escapes are ASCII in the source but decode to
        // arbitrary code points during rendering (e.g. &#321; -> Ł). PHP does
        // not decode semicolon-less numeric entities; treat those forms and
        // CSS escapes conservatively as needing the embedded Unicode font.
        if (preg_match('/&#(?:x[0-9a-f]++|[0-9]++)(?!;)/i', $html) === 1
            || preg_match('/\\\\[0-7]{1,6}|\\\\x[0-9a-f]{1,2}|\\\\[0-9a-f]{1,6}/i', $html) === 1) {
            return false;
        }

        $decoded = html_entity_decode($html, ENT_QUOTES | ENT_HTML5, 'UTF-8');
        if (! mb_check_encoding($decoded, 'UTF-8')) {
            return false;
        }

        // All byte values are valid CP1252, but the HTML is UTF-8: check
        // that converting to CP1252 and back loses no code point.
        $cp1252 = mb_convert_encoding($decoded, 'Windows-1252', 'UTF-8');

        return mb_convert_encoding($cp1252, 'UTF-8', 'Windows-1252') === $decoded;
    }
}
