<?php

namespace Tests\Unit\Support;

use App\Support\PdfStreamReader;
use PHPUnit\Framework\TestCase;

final class PdfStreamReaderTest extends TestCase
{
    public function test_flate_stream_is_inflated(): void
    {
        $stream = gzcompress('BT (OFFER_JWT:abc.def.ghi) Tj ET');
        $pdf = $this->pdfWithStream($stream);

        $this->assertStringContainsString('OFFER_JWT:abc.def.ghi', PdfStreamReader::inflateFlateStreams($pdf));
    }

    public function test_decompression_bomb_is_not_inflated(): void
    {
        $stream = gzcompress(str_repeat('A', 10 * 1024 * 1024));
        $readable = PdfStreamReader::inflateFlateStreams($this->pdfWithStream($stream));

        $this->assertLessThan(1024 * 1024, strlen($readable));
        $this->assertStringNotContainsString(str_repeat('A', 4096), $readable);
    }

    public function test_oversized_declared_length_does_not_fail(): void
    {
        $pdf = "%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length 99999999999999999999 >>\nstream\nxyz\nendstream\n%%EOF\n";

        $this->assertSame($pdf, PdfStreamReader::inflateFlateStreams($pdf));
    }

    private function pdfWithStream(string $stream): string
    {
        return "%PDF-1.7\n1 0 obj << /Filter /FlateDecode /Length ".strlen($stream)." >>\nstream\n"
            .$stream."\nendstream\n%%EOF\n";
    }
}
