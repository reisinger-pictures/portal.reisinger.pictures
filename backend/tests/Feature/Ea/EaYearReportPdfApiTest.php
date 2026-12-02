<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;

/**
 * #270: der Jahresbericht ist ein PDF-Download ohne Dokumentzeile und ohne
 * Signatur — dieselben Daten wie die Berichtigungs-PDF, aber schreibfrei.
 */
class EaYearReportPdfApiTest extends EaBookkeepingTestCase
{
    public function test_annual_pdf_is_a_download_and_creates_no_document_row(): void
    {
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->get('/api/management/ea/pdf/annual?year=2026')
            ->assertOk();

        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));
        $this->assertStringStartsWith('attachment; filename="Jahresbericht-2026.pdf"', (string) $response->headers->get('Content-Disposition'));
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $this->assertStringContainsString('Jahresbericht', $this->pdfText($bytes));
        $this->assertSame(0, EaDocument::count());
    }

    public function test_annual_pdf_names_the_fallback_rule_year_for_future_years(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $future = $this->withHeaders($headers)->get('/api/management/ea/pdf/annual?year=2999')->assertOk();
        $futureText = $this->pdfText((string) $future->getContent());
        $this->assertStringContainsString('Regelbasis: 2026', $futureText);
        $this->assertStringContainsString('Keine Buchungen im Zeitraum.', $futureText);

        $pinned = $this->withHeaders($headers)->get('/api/management/ea/pdf/annual?year=2026')->assertOk();
        $this->assertStringNotContainsString('Regelbasis: 2026', $this->pdfText((string) $pinned->getContent()));
    }

    public function test_annual_pdf_requires_authentication_and_a_bookable_year(): void
    {
        $this->get('/api/management/ea/pdf/annual?year=2026')->assertUnauthorized();

        $this->withHeaders([
            'Authorization' => 'Bearer '.$this->tokenFor(),
            'Accept' => 'application/pdf, application/octet-stream',
        ])->get('/api/management/ea/pdf/annual?year=2025')
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Die Angaben für den PDF-Ausdruck sind ungültig.');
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
