<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Services\Ea\EaPdfService;
use Barryvdh\DomPDF\Facade\Pdf;
use ReflectionMethod;
use Tests\TestCase;

/**
 * Owner-Forderung 2026-11-28: Das zu signierende PDF (Interne Ausgabe und die
 * Korrektur-PDFs) soll möglichst klein sein — schlankes HTML ohne
 * dekoratives CSS. Die interne Ausgabe steht dabei für die gemeinsame Vorlage,
 * die auch monthly() und assets() verwenden.
 */
class EaPdfServiceSizeTest extends TestCase
{
    /** Feste, realistische Obergrenze für ein kurzes Dokument. */
    private const MAX_BYTES = 12288;

    public function test_interne_ausgabe_is_a_small_pdf(): void
    {
        $pdf = app(EaPdfService::class)->interneAusgabe(2026, 5, 'Bahnfahrt zum Kunden', 12345);

        $this->assertStringStartsWith('%PDF', $pdf);
        $this->assertLessThan(self::MAX_BYTES, strlen($pdf));
    }

    public function test_monthly_assets_and_ausfuellhilfe_stay_small(): void
    {
        $service = app(EaPdfService::class);

        $monthly = $service->monthly([
            'year' => 2026,
            'month' => 5,
            'totals' => [
                'income_cents' => 500000,
                'expense_cents' => 123456,
                'warehouse_cents' => 1000,
                'vat_cents' => 2000,
                'hours_minutes' => 120,
            ],
            'lines' => [
                ['type' => 'Einnahme', 'day' => 3, 'description' => 'Porträtauftrag', 'amount_cents' => 500000],
                ['type' => 'Ausgabe', 'day' => 7, 'description' => 'Kamera', 'amount_cents' => -123456],
            ],
            'e1_by_code' => ['E1A' => ['9040' => 500000], 'E1B' => ['9120' => 123456]],
            'vat' => ['kennzahlen' => ['000' => 1000, '029' => 2000]],
        ]);

        $assets = $service->assets(2026, [[
            'name' => 'Kamera',
            'invoice_no' => 'RE-1',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 250000,
            'years' => [[
                'year' => 2026,
                'business_use_cents' => 50000,
                'private_use_cents' => 10000,
                'book_value_cents' => 190000,
            ]],
        ]]);

        $ausfuellhilfe = $service->ausfuellhilfe([
            'year' => 2026,
            'notice' => 'Hinweis',
            'sections' => [[
                'id' => 'S1',
                'title_de' => 'Einkünfte',
                'fields' => [[
                    'cell' => 'B1',
                    'kz' => '9040',
                    'label_de' => 'Umsatz',
                    'value_cents' => 500000,
                    'deviations' => [],
                ]],
            ]],
        ]);

        foreach (['monthly' => $monthly, 'assets' => $assets, 'ausfuellhilfe' => $ausfuellhilfe] as $kind => $pdf) {
            $this->assertStringStartsWith('%PDF', $pdf, $kind);
            $this->assertLessThan(self::MAX_BYTES, strlen($pdf), $kind);
        }
    }

    public function test_annual_report_is_a_bounded_pdf(): void
    {
        $months = [];
        $lines = [];

        for ($month = 1; $month <= 12; $month++) {
            $months[] = [
                'month' => $month,
                'income_cents' => 100000 * $month,
                'expense_cents' => 50000,
                'profit_cents' => 50000 * $month,
                'count' => 2,
            ];
            $lines[] = [
                'month' => $month,
                'type' => 'Einnahme',
                'day' => 3,
                'description' => 'Porträtauftrag '.$month,
                'amount_cents' => 100000 * $month,
            ];
            $lines[] = [
                'month' => $month,
                'type' => 'Ausgabe',
                'day' => 7,
                'description' => 'Kamera '.$month,
                'amount_cents' => -50000,
            ];
        }

        $pdf = app(EaPdfService::class)->annual(2026, [
            'year' => 2026,
            'totals' => [
                'income_cents' => 7800000,
                'expense_cents' => 600000,
                'warehouse_cents' => 1000,
                'travel_cents' => 2000,
                'av_cents' => 3000,
                'vat_acquisition_cents' => 0,
                'vat_cents' => 240000,
                'hours_minutes' => 1440,
            ],
            'profit_cents' => 6900000,
            'months' => $months,
            'lines' => $lines,
            'e1_by_code' => ['E1A' => ['9040' => 7800000], 'E1B' => ['9120' => 600000]],
            'vat' => ['kennzahlen' => ['000' => 7800000, '029' => 240000], 'zahllast_cents' => 240000],
            'entry_count' => 24,
        ]);

        $this->assertStringStartsWith('%PDF', $pdf);
        $this->assertGreaterThan(1024, strlen($pdf));
        $this->assertLessThan(20480, strlen($pdf));
    }

    public function test_vat_section_uses_form_labels_and_hides_zero_values(): void
    {
        $service = app(EaPdfService::class);
        $html = (new ReflectionMethod(EaPdfService::class, 'vatSection'))->invoke($service, [
            'kennzahlen' => [
                '000' => 50000,
                '016' => 50000,
                '057' => 0,
                '070' => null,
                '072' => null,
                '073' => null,
                '008' => null,
            ],
        ]);

        $this->assertStringContainsString('Bemessungsgrundlagen', $html);
        $this->assertStringContainsString('Gesamtbetrag der BMG', $html);
        $this->assertStringContainsString('Umsätze als Kleinunternehmer BMG', $html);
        $this->assertStringContainsString('Umsatzsteuer', $html);
        $this->assertSame(2, substr_count($html, '500,00 €'));
        $this->assertSame(2, substr_count($html, '€'));
        $this->assertStringContainsString('<td></td>', $html);
    }

    public function test_tables_use_visible_borders_even_columns_and_keep_together_without_style_block(): void
    {
        $service = app(EaPdfService::class);
        $table = new ReflectionMethod(EaPdfService::class, 'table');
        $html = $table->invoke($service, ['A', 'B', 'C'], '<tr><td>1</td><td>2</td><td>3</td></tr>');
        $document = (new ReflectionMethod(EaPdfService::class, 'document'))
            ->invoke($service, 'Probe', $html);

        $this->assertStringContainsString('rules="all"', $html);
        $this->assertStringContainsString('cellspacing="0"', $html);
        $this->assertStringContainsString('width="100%"', $html);
        $this->assertStringContainsString('page-break-inside:avoid', $html);
        $this->assertStringContainsString('<col width="33%">', $html);
        $this->assertStringContainsString('<col width="34%">', $html);
        $this->assertStringContainsString('font-size:9pt', $document);
        $this->assertStringNotContainsString('<style', $document);
    }

    public function test_slim_template_is_smaller_than_the_legacy_css_template(): void
    {
        $slim = app(EaPdfService::class)->interneAusgabe(2026, 5, 'Bahnfahrt zum Kunden', 12345);
        $legacy = $this->legacyInterneAusgabePdf();

        $this->assertStringStartsWith('%PDF', $legacy);
        $this->assertLessThan(strlen($legacy), strlen($slim));
    }

    public function test_table_omits_empty_rows_but_keeps_the_vat_header_row(): void
    {
        $service = app(EaPdfService::class);
        $table = new ReflectionMethod(EaPdfService::class, 'table');

        foreach (['', '   ', "\n\t ", [], ['', '  ']] as $rows) {
            $this->assertSame('', $table->invoke($service, ['A', 'B'], $rows));
        }

        // Die USt-Überschrift selbst ist Inhalt und darf nicht entfallen.
        $vat = $table->invoke(
            $service,
            ['Bezeichnung', 'KZ', 'Betrag'],
            '<tr><th colspan="3">Umsatzsteuer-Kennzahlen</th></tr>',
        );

        $this->assertStringContainsString('rules="all"', $vat);
        $this->assertStringContainsString('Umsatzsteuer-Kennzahlen', $vat);
    }

    public function test_empty_pdfs_have_no_header_only_tables(): void
    {
        $service = app(EaPdfService::class);

        $monthly = $this->pdfText($service->monthly([
            'year' => 2026,
            'month' => 5,
            'totals' => [],
            'lines' => [],
            'e1_by_code' => [],
            'vat' => [],
            'receipt_documents' => [],
        ]));

        $this->assertStringContainsString('Keine Buchungen im Zeitraum.', $monthly);
        $this->assertStringContainsString('Keine Belege im Zeitraum.', $monthly);
        $this->assertStringNotContainsString('Beschreibung', $monthly);
        $this->assertStringNotContainsString('Dateiname', $monthly);
        $this->assertStringNotContainsString('Gruppe', $monthly);
        $this->assertStringContainsString('Umsatzsteuer-Kennzahlen', $monthly);

        $assets = $this->pdfText($service->assets(2026, []));

        $this->assertStringContainsString('Anlagenverzeichnis', $assets);
        $this->assertStringNotContainsString('Anschaffung', $assets);
        $this->assertStringNotContainsString('Rechnungsnummer', $assets);
        $this->assertStringContainsString('Betriebliche AfA', $assets);
    }

    /**
     * dompdf komprimiert die Seitenströme mit FlateDecode; /Length gibt die
     * exakte Streamlänge und verhindert, dass ein abschließendes \n verloren
     * geht.
     */
    private function pdfText(string $bytes): string
    {
        $text = $bytes;
        preg_match_all('/stream\r?\n(.*?)\r?\nendstream/s', $bytes, $matches, PREG_OFFSET_CAPTURE);

        foreach ($matches[1] ?? [] as [$stream, $offset]) {
            $dictionary = substr($bytes, max(0, $offset - 200), 200);

            if (preg_match('/\/Length\s+(\d+)/', $dictionary, $length) === 1) {
                $stream = substr($bytes, $offset, (int) $length[1]);
            }

            $decoded = @gzuncompress($stream);

            if ($decoded !== false) {
                $text .= $decoded;
            }
        }

        return $text;
    }

    /**
     * Die Vorlage vor der Umstellung: gleicher fachlicher Inhalt, aber mit
     * dem dekorativen CSS-Block (Rahmen, Zebra-Hintergrund, Hilfsklassen).
     */
    private function legacyInterneAusgabePdf(): string
    {
        $body = '<h1>Eigenbeleg</h1>'
            .'<table><thead><tr><th>Feld</th><th>Wert</th></tr></thead><tbody>'
            .'<tr><td>Jahr</td><td>2026</td></tr>'
            .'<tr><td>Monat</td><td>5</td></tr>'
            .'<tr><td>Beschreibung</td><td>Bahnfahrt zum Kunden</td></tr>'
            .'<tr><td>Betrag</td><td class="num">123,45 €</td></tr>'
            .'</tbody></table>';

        $html = '<!DOCTYPE html><html lang="de"><head><meta charset="UTF-8">'
            .'<title>Eigenbeleg 5/2026</title><style>'
            .'body{font-family:Helvetica,Arial,sans-serif;font-size:10px;color:#222;}'
            .'h1{font-size:18px;margin:0 0 12px;}h2{font-size:13px;margin:18px 0 6px;}'
            .'.meta{color:#555;margin-bottom:12px;}'
            .'table{border-collapse:collapse;width:100%;margin-bottom:12px;}'
            .'th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top;}'
            .'th{background:#eee;}td.num{text-align:right;}'
            .'</style></head><body>'.$body.'</body></html>';

        return (string) Pdf::loadHTML($html)->setPaper('a4')->output();
    }
}
