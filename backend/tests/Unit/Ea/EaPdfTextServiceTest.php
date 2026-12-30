<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Services\Ea\EaPdfTextService;
use App\Support\PdfRenderer;
use Tests\TestCase;

/**
 * Issue #311: `pdftotext -layout` ist der primäre Extraktor, der reine
 * PHP-Pfad ist der Fallback für Hosts ohne poppler. Beide Pfade werden hier
 * ohne echte PDF-Abhängigkeit geprüft; der Stub liegt im Repository.
 */
class EaPdfTextServiceTest extends TestCase
{
    private EaPdfTextService $service;

    protected function setUp(): void
    {
        parent::setUp();

        $this->service = app(EaPdfTextService::class);
        // Auf macOS fehlt poppler; die Fallback-Tests müssen unabhängig davon
        // immer denselben Pfad nehmen. Ein Nicht-Pfad lässt den Process Aufruf
        // scheitern, ohne eine echte Binary-Installation zu verlangen.
        config(['ea.pdf_text_binary' => '/nonexistent/eu-pdftotext']);
    }

    public function test_pdftotext_layout_is_the_primary_extractor_when_available(): void
    {
        config(['ea.pdf_text_binary' => base_path('tests/Fixtures/pdftotext-stub.php')]);

        $text = $this->service->extractText("%PDF-1.4\n%%EOF");

        $this->assertSame('Zeitraum: 11/2026', $this->service->normalize($text));
    }

    public function test_unicode_html_rendered_with_the_embedded_font_is_extractable_via_pdftotext(): void
    {
        config(['ea.pdf_text_binary' => 'pdftotext']);

        $pdf = PdfRenderer::renderHtml('<html><body><p>Grüße aus Łódź &#321;ód&#378; 15 €</p></body></html>');
        $text = $this->service->normalize($this->service->extractText($pdf));

        $this->assertStringContainsString('Grüße aus Łódź Łódź 15 €', $text);
    }

    public function test_literal_strings_and_tj_arrays_are_unescaped_in_stream_order(): void
    {
        $stream = "BT [(A\\(B\\))] TJ ET\nBT [(x)-120(y)] TJ ET\nBT (C\\nD) Tj ET";
        $compressed = gzcompress($stream);
        $pdf = "%PDF-1.4\n1 0 obj<</Length ".strlen($compressed).">>stream\n"
            .$compressed."\nendstream\nendobj\n%%EOF";

        $text = $this->service->extractText($pdf);

        $this->assertNotNull($text);
        $this->assertSame('A(B) x y C D', $this->service->normalize($text));
    }

    public function test_unreadable_or_streamless_pdfs_are_never_a_match(): void
    {
        $this->assertNull($this->service->extractText(''));
        $this->assertNull($this->service->extractText('not a pdf at all'));
        $this->assertNull($this->service->extractText("%PDF-1.4\n%%EOF"));
    }

    /** #398: genau ein buchbarer Zeitraum im Monatsbericht-Text ist eindeutig. */
    public function test_monthly_report_period_reads_the_single_bookable_period_from_the_text(): void
    {
        $pdf = $this->pdfWithText('Monatsbericht Zeitraum: 11/2026 Buchungen');

        $this->assertSame(['year' => 2026, 'month' => 11], $this->service->monthlyReportPeriod($pdf));
    }

    /** #398: zwei verschiedene Zeiträume sind mehrdeutig — nie raten. */
    public function test_monthly_report_period_rejects_multiple_distinct_periods(): void
    {
        $pdf = $this->pdfWithText('Monatsbericht Zeitraum: 11/2026 Zeitraum: 12/2026');

        $this->assertNull($this->service->monthlyReportPeriod($pdf));
    }

    /** #398: Jahresbericht und ungültige Monate sind keine Monats-PDF. */
    public function test_monthly_report_period_rejects_annual_and_invalid_periods(): void
    {
        $this->assertNull($this->service->monthlyReportPeriod(
            $this->pdfWithText('Jahresbericht Jahr: 2026'),
        ));
        $this->assertNull($this->service->monthlyReportPeriod(
            $this->pdfWithText('Monatsbericht Zeitraum: 13/2026'),
        ));
        $this->assertNull($this->service->monthlyReportPeriod(
            $this->pdfWithText('Monatsbericht Zeitraum: 11/2025'),
        ));
    }

    private function pdfWithText(string $text): string
    {
        $compressed = gzcompress('BT ('.$text.') Tj ET');

        return "%PDF-1.4\n1 0 obj<</Length ".strlen($compressed).">>stream\n"
            .$compressed."\nendstream\nendobj\n%%EOF";
    }

    public function test_php_fallback_bounds_decompression_of_a_crafted_pdf(): void
    {
        $bomb = gzcompress(str_repeat('A', 20 * 1024 * 1024));
        $pdf = "%PDF-1.4\n1 0 obj<</Length ".strlen($bomb).">>stream\n"
            .$bomb."\nendstream\nendobj\n%%EOF";

        $this->assertNull($this->service->extractText($pdf));
    }

    public function test_normalize_keeps_single_byte_euro_text_instead_of_failing_on_utf8_validation(): void
    {
        // dompdf schreibt den Euro als WinAnsi-Byte 0x80; ein `u`-Modifier
        // würde preg_split hier false liefern und alles gleich machen.
        $this->assertSame("a\x80 b", $this->service->normalize("  a\x80 \n b  "));
        $this->assertSame('', $this->service->normalize(null));
    }
}
