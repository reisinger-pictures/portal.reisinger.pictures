<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Models\EaDocument;
use App\Services\Ea\EaPdfService;
use App\Services\Ea\EaReceiptDirectoryService;
use App\Support\BrandRegistry;
use Tests\Feature\Ea\EaBookkeepingTestCase;

/**
 * #269: Belegverzeichnis als Metadatenliste und seine Darstellung im
 * Monatsbericht. Es werden keine Beleg-PDFs eingebettet und keine Status
 * geändert.
 */
class EaPdfServiceReceiptDirectoryTest extends EaBookkeepingTestCase
{
    public function test_for_month_returns_sorted_non_empty_documents_of_the_current_brand(): void
    {
        $brand = BrandRegistry::currentId();

        foreach ([
            ['R-2', 'zweiter.pdf', 2026, 5],
            ['R-1', 'z.pdf', 2026, 5],
            ['R-1', 'a.pdf', 2026, 5],
            [null, 'ohne-nummer.pdf', 2026, 5],
            ['   ', 'leere-nummer.pdf', 2026, 5],
            ['R-9', 'anderer-monat.pdf', 2026, 6],
            ['R-8', 'anderes-jahr.pdf', 2027, 5],
        ] as [$number, $name, $year, $month]) {
            EaDocument::create([
                'brand' => $brand, 'year' => $year, 'month' => $month, 'receipt_no' => $number,
                'original_name' => $name, 'storage_path' => 'ea/'.$brand.'/'.$name,
                'mime_type' => 'application/pdf', 'size_bytes' => 10, 'sha256' => hash('sha256', $name),
                'status' => 'uploaded',
            ]);
        }

        EaDocument::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-0',
            'original_name' => 'fremd.pdf', 'storage_path' => 'ea/srp/fremd.pdf',
            'mime_type' => 'application/pdf', 'size_bytes' => 10, 'sha256' => str_repeat('a', 64),
            'status' => 'uploaded',
        ]);

        $this->assertSame([
            ['receipt_no' => 'R-1', 'original_name' => 'a.pdf'],
            ['receipt_no' => 'R-1', 'original_name' => 'z.pdf'],
            ['receipt_no' => 'R-2', 'original_name' => 'zweiter.pdf'],
        ], app(EaReceiptDirectoryService::class)->forMonth(2026, 5));
    }

    public function test_monthly_pdf_renders_the_directory_in_order_without_embedding_files(): void
    {
        $pdf = app(EaPdfService::class)->monthly([
            'year' => 2026,
            'month' => 5,
            'totals' => ['income_cents' => 1000],
            'lines' => [[
                'type' => 'Einnahme', 'day' => 3, 'description' => 'Auftrag',
                'amount_cents' => 1000, 'receipt_no' => 'R-2',
            ]],
            'e1_by_code' => [],
            'vat' => [],
            'receipt_documents' => [
                ['receipt_no' => 'R-2', 'original_name' => 'zweiter.pdf'],
                ['receipt_no' => '', 'original_name' => 'ohne-nummer.pdf'],
                ['receipt_no' => 'R-1', 'original_name' => 'a.pdf'],
            ],
        ]);

        $text = $this->pdfText($pdf);

        $this->assertStringContainsString('Belegnummer', $text);
        $this->assertStringContainsString('Dateiname', $text);
        $this->assertStringContainsString('R-2', $text);
        $this->assertStringContainsString('Aufbewahrung der Belege', $text);
        $this->assertLessThan(strpos($text, 'zweiter.pdf'), strpos($text, 'a.pdf'));
        $this->assertStringNotContainsString('ohne-nummer.pdf', $text);
        $this->assertSame(0, EaDocument::count());
    }

    public function test_monthly_pdf_reports_an_empty_receipt_directory(): void
    {
        $pdf = app(EaPdfService::class)->monthly([
            'year' => 2026,
            'month' => 5,
            'totals' => [],
            'lines' => [],
            'e1_by_code' => [],
            'vat' => [],
            'receipt_documents' => [],
        ]);

        $text = $this->pdfText($pdf);

        $this->assertStringContainsString('Keine Buchungen im Zeitraum.', $text);
        $this->assertStringContainsString('Keine Belege im Zeitraum.', $text);
    }

    /** dompdf komprimiert die Seitenströme mit FlateDecode. */
    private function pdfText(string $bytes): string
    {
        $text = $bytes;
        preg_match_all('/stream\r?\n(.*?)\r?\nendstream/s', $bytes, $matches);

        foreach ($matches[1] ?? [] as $stream) {
            $decoded = @gzuncompress($stream);

            if ($decoded !== false) {
                $text .= $decoded;
            }
        }

        return $text;
    }
}
