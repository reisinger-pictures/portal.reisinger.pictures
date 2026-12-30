<?php

namespace App\Support;

/**
 * Inflates FlateDecode PDF streams while preserving everything outside them.
 *
 * Renderers may compress page content streams; markers embedded in the HTML
 * (such as `%OFFER_JWT:...%`) must still be recoverable from the finished PDF.
 * Because uploaded PDFs are untrusted, decompression is bounded per stream and
 * in total, and declared lengths are validated before use.
 */
final class PdfStreamReader
{
    private const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;

    private const MAX_TOTAL_DECOMPRESSED_BYTES = 16 * 1024 * 1024;

    private const MAX_LENGTH_DIGITS = 9;

    public static function inflateFlateStreams(string $pdf): string
    {
        $inflated = '';
        $offset = 0;
        $total = 0;
        $pattern = '/\/Filter\s*\/FlateDecode\b[^>]*\/Length\s+(\d+)\s*>>\s*stream\r?\n/s';

        while (preg_match($pattern, $pdf, $match, PREG_OFFSET_CAPTURE, $offset) === 1) {
            $lengthText = $match[1][0];
            $headerStart = $match[0][1];
            $bodyStart = $headerStart + strlen($match[0][0]);
            $remaining = strlen($pdf) - $bodyStart;

            if (strlen($lengthText) > self::MAX_LENGTH_DIGITS
                || (int) $lengthText > $remaining
                || $total >= self::MAX_TOTAL_DECOMPRESSED_BYTES) {
                // Leave untrusted/oversized streams compressed; keep scanning
                // after the stream body so later objects stay inspectable.
                $skipTo = strlen($lengthText) <= self::MAX_LENGTH_DIGITS
                    ? min(strlen($pdf), $bodyStart + (int) $lengthText)
                    : $bodyStart;
                $inflated .= substr($pdf, $offset, $skipTo - $offset);
                $offset = $skipTo;

                continue;
            }

            $length = (int) $lengthText;
            $body = substr($pdf, $bodyStart, $length);
            $limit = min(self::MAX_DECOMPRESSED_BYTES, self::MAX_TOTAL_DECOMPRESSED_BYTES - $total);
            set_error_handler(static fn (): bool => true, E_WARNING);
            try {
                $decompressed = gzuncompress($body, $limit);
            } finally {
                restore_error_handler();
            }

            $inflated .= substr($pdf, $offset, $headerStart - $offset)
                .$match[0][0]
                .($decompressed === false ? $body : $decompressed);
            $offset = $bodyStart + $length;
            if ($decompressed !== false) {
                $total += strlen($decompressed);
            }
        }

        return $inflated.substr($pdf, $offset);
    }
}
