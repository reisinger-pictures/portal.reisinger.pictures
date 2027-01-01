<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\InvoiceSnapshot;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Services\ContractPricingService;
use App\Services\ManualInvoiceService;
use App\Support\BrandRegistry;
use App\Support\PdfRenderer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\Process\Process;
use Tests\Support\AuthTokenFactory;
use Tests\Support\PdfVisualAssertions;
use Tests\TestCase;

/**
 * PDF-Typografie-Vertrag (orphans/widows/page-break-inside), Brand-Farben,
 * Entfernung der hervorgehobenen WYSIWYG-Box und Dedup-Regression der
 * Items-/Totals-Fragmente. Läuft ohne laufenden Server (pure View-Render).
 */
class PdfTypographyTest extends TestCase
{
    use PdfVisualAssertions;
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // Erforderliche Stammdaten für den PDF-Header/Footer (Muster ManualDocumentTest)
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => 'rp'], ['value' => 'TESTAT11']);
    }

    public function test_manual_offer_template_visually_matches_previous_renderer(): void
    {
        Storage::fake('photos');
        $historical = base_path('tests/Fixtures/pdf-visual/manual-offer-v1.5.3.pdf');
        $this->assertFileExists($historical);
        $this->assertSame('e45d1abf3cfc2077534dba585df8e540fd3ad9f19f2b7e7fe15e24fe57cd2127', hash_file('sha256', $historical));
        $baselineBinary = getenv('BLOODPDF_VISUAL_BASELINE_BINARY') ?: '/usr/local/bin/bloodpdf-visual-baseline';
        $this->assertTrue(is_executable($baselineBinary), 'Run scripts/install-bloodpdf-test-baseline.sh before the visual regression test.');
        $baselineVersion = new Process([$baselineBinary, '--version'], timeout: 10);
        $baselineVersion->mustRun();
        $this->assertSame('bloodpdf 1.5.3', trim($baselineVersion->getOutput()));
        $activeBinary = config('pdf.bloodpdf.binary');
        $dir = sys_get_temp_dir().'/portal-offer-visual-'.bin2hex(random_bytes(6));
        $this->assertTrue(mkdir($dir, 0700));

        try {
            // The exact same synthetic view data and rendered HTML feed both engines.
            $html = view('pdf.manual_offer', $this->offerViewData()['data'])->render();
            $this->assertStringContainsString('style="text-align: center; padding-bottom: 20px;"', $html);
            config()->set('pdf.bloodpdf.binary', $baselineBinary);
            $baseline = $dir.'/old.pdf';
            $this->assertNotFalse(file_put_contents($baseline, PdfRenderer::renderHtml($html)));
            config()->set('pdf.bloodpdf.binary', $activeBinary);
            $actual = $dir.'/new.pdf';
            $this->assertNotFalse(file_put_contents($actual, PdfRenderer::renderHtml($html)));
            $this->assertStringContainsString('90,00', $this->normalizedText($actual));
            $this->comparePdfPages($baseline, $actual, $dir, 1);
            // Same-view parity alone could hide a layout change common to both engines.
            // This golden is the original synthetic v1.5.3 output before the header correction.
            $this->comparePdfPages($historical, $actual, $dir, 1);
        } finally {
            config()->set('pdf.bloodpdf.binary', $activeBinary);
            foreach (glob($dir.'/*') as $file) {
                unlink($file);
            }
            rmdir($dir);
        }
    }

    public function test_pdf_header_with_logo_keeps_existing_spacing(): void
    {
        Storage::fake('photos');
        Storage::disk('photos')->put('_watermarks/watermark.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><rect width="12" height="12" fill="#123456"/></svg>');

        $html = view('pdf.manual_offer', $this->offerViewData()['data'])->render();

        $this->assertStringContainsString('style="text-align: center; margin-bottom: 20px;"', $html);
        $this->assertStringContainsString('data:image/svg+xml;base64,', $html);
        $this->assertStringNotContainsString('style="text-align: center; padding-bottom: 20px;"', $html);
    }

    public function test_percentage_discount_renders_display_units_from_real_manual_service_and_pdf(): void
    {
        $processed = (new ManualInvoiceService)->processItems([
            [
                'type' => 'item',
                'description' => 'Leistung',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ],
            [
                'type' => 'discount_percent',
                'description' => '10% Rabatt',
                'notes' => '',
                'qty' => 1,
                'price' => 1000,
            ],
            [
                'type' => 'discount_percent',
                'description' => 'Bruchprozent',
                'notes' => '',
                'qty' => 1,
                'price' => 1,
            ],
        ]);

        $viewData = $this->offerViewData()['data'];
        $viewData['items'] = $processed['items'];
        $viewData['snapshot']->total_net = $processed['total'];
        $viewData['snapshot']->total_gross = $processed['total'];

        $html = view('pdf.manual_offer', $viewData)->render();
        $this->assertStringContainsString('(10%)', $html);
        $this->assertStringContainsString('(0,01%)', $html);
        $this->assertStringNotContainsString('(1000%)', $html);

        $legacyHtml = view('pdf.fragments.discount_rows', [
            'items' => [[
                'type' => 'discount_percent',
                'filename' => 'Legacy',
                'price' => 1000,
                'calculated_percentage' => 1000,
                'row_total' => -1000,
            ]],
        ])->render();
        $this->assertStringContainsString('(10%)', $legacyHtml);
        $this->assertStringNotContainsString('(1000%)', $legacyHtml);

        $pdf = PdfRenderer::renderView('pdf.manual_offer', $viewData);
        $this->assertStringStartsWith('%PDF-', $pdf);
    }

    public function test_large_integer_money_is_formatted_exactly_in_blade_and_pdf(): void
    {
        $maximum = ContractPricingService::MAX_SAFE_INTEGER;
        $viewData = $this->offerViewData()['data'];
        $viewData['items'] = [
            [
                'type' => 'item',
                'filename' => 'Large safe item',
                'notes' => '',
                'qty' => 1,
                'price' => $maximum,
                'row_total' => $maximum,
            ],
            [
                'type' => 'discount_fixed',
                'filename' => 'Exact discount',
                'notes' => '',
                'qty' => 1,
                'price' => 123,
                'row_total' => -123,
            ],
        ];
        $viewData['snapshot']->total_net = $maximum;
        $viewData['snapshot']->total_gross = $maximum;

        $html = view('pdf.manual_offer', $viewData)->render();
        $this->assertStringContainsString('90.071.992.547.409,91 €', $html);
        $this->assertStringContainsString('-1,23 €', $html);
        $this->assertStringNotContainsString('90071992547409.9', $html);

        $pdf = PdfRenderer::renderView('pdf.manual_offer', $viewData);
        $this->assertStringStartsWith('%PDF-', $pdf);
    }

    // -----------------------------------------------------------------------
    // View-Render (alle 3 Templates): Typografie, Farben, keine Box, Dedup
    // -----------------------------------------------------------------------

    public static function templateProvider(): array
    {
        return [
            'invoice' => ['pdf.invoice'],
            'manual_offer' => ['pdf.manual_offer'],
            'contract_signatures' => ['pdf.contract_signatures'],
        ];
    }

    #[DataProvider('templateProvider')]
    public function test_typography_contract_brand_colors_and_no_box(string $viewName): void
    {
        $viewData = match ($viewName) {
            'pdf.invoice' => $this->invoiceViewData(),
            'pdf.manual_offer' => $this->offerViewData(),
            'pdf.contract_signatures' => $this->contractViewData(),
        };

        $html = view($viewName, $viewData['data'])->render();

        // Typografie-Vertrag (Task E): orphans/widows + page-break-inside-Kompensation
        $this->assertStringContainsString('orphans: 2', $html);
        $this->assertStringContainsString('widows: 2', $html);
        $this->assertStringContainsString('.editor-content p, .editor-content li { page-break-inside: avoid; }', $html);
        $this->assertStringContainsString('h1, h2, h3, h4, h5, h6 { color: ', $html);

        // Brand-Farben aus BrandRegistry::configOrDefault() sind im HTML enthalten
        $brand = BrandRegistry::configOrDefault();
        $this->assertStringContainsString($brand->primaryColor, $html);
        $this->assertStringContainsString($brand->secondaryColor, $html);

        // Keine hervorgehobene WYSIWYG-Box mehr (Task B)
        $this->assertStringNotContainsString('#fcfcfc', $html);
        $this->assertStringNotContainsString('border: 1px solid #eee', $html);

        // Übergebene WYSIWYG-Paragraph-Inhalte erscheinen im .editor-content-Bereich
        foreach ($viewData['editorParagraphs'] as $paragraph) {
            $this->assertStringContainsString($paragraph, $html);
        }

        // Regression Dedup: Gesamtbetrag-Label + formatierter Betrag genau einmal
        $this->assertSame(1, substr_count($html, $viewData['totalLabelProbe']));
        $this->assertSame(1, substr_count($html, $viewData['formattedTotal']));

        if ($viewName === 'pdf.invoice') {
            // The manual invoice body lives in the shared fragment (#350); its
            // mandatory fields must survive the extraction.
            foreach (['RECHNUNG', 'Belegnummer:', 'Rechnungsdatum:', 'Leistungsdatum:', 'Fälligkeit:', 'Rechnungsempfänger:', 'Lizenzbedingungen'] as $label) {
                $this->assertStringContainsString($label, $html);
            }
            $this->assertStringContainsString('R-2026-001', $html);
            $this->assertStringContainsString('01.05.2026', $html);
        }
    }

    // -----------------------------------------------------------------------
    // API-Streams (echte dompdf-Generierung, Muster ManualDocumentTest)
    // -----------------------------------------------------------------------

    public function test_manual_invoice_api_streams_pdf_content(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $res = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'R-2026-777',
                'date' => '2026-04-14',
                'due_date' => 'Zahlbar sofort.',
                'type' => 'invoice',
                'customer_name' => 'Test Customer',
                'items' => [
                    ['type' => 'item', 'description' => 'Service A', 'qty' => 2, 'price' => 50],
                ],
            ]);

        $res->assertStatus(200);
        $res->assertHeader('Content-Type', 'application/pdf');

        $pdfContent = $res->streamedContent();
        $this->assertStringStartsWith('%PDF-1.', $pdfContent);
    }

    public function test_manual_offer_api_streams_pdf_with_offer_marker(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $res = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'A-2026-777',
                'date' => '2026-04-14',
                'due_date' => date('Y-m-d', strtotime('+30 days')),
                'type' => 'offer',
                'customer_name' => 'Smart Doc Tester',
                'customer_email' => 'smart@doc.test',
                'items' => [
                    ['type' => 'item', 'description' => 'Consulting', 'qty' => 10, 'price' => 100],
                    ['type' => 'discount_fixed', 'description' => 'Rabatt', 'qty' => 1, 'price' => 50],
                ],
                'terms_html' => '<p>Test Terms</p>',
            ]);

        $res->assertStatus(200);
        $res->assertHeader('Content-Type', 'application/pdf');

        $pdfContent = $res->streamedContent();
        $this->assertStringStartsWith('%PDF-1.', $pdfContent);
        $this->assertStringContainsString('%OFFER_JWT:', $pdfContent);
    }

    // -----------------------------------------------------------------------
    // View-Datenaufbau (Muster InvoiceController::generateManualInvoice)
    // -----------------------------------------------------------------------

    /**
     * @return array{data: array, totalLabelProbe: string, formattedTotal: string, editorParagraphs: string[]}
     */
    private function invoiceViewData(): array
    {
        $snapshot = new InvoiceSnapshot([
            'invoice_number' => 'R-2026-001',
            'customer_details' => [
                'name' => 'Test Kunde',
                'company' => '',
                'street' => 'Teststraße 1',
                'zip' => '12345',
                'city' => 'Wien',
                'country' => 'Österreich',
                'uid' => '',
                'email' => 'kunde@test.at',
                'service_date' => '01.05.2026',
                'due_date' => 'Zahlbar sofort.',
                'custom_conditions' => '<p>Lizenzbedingungen Test</p>',
                'custom_html_terms' => '<p>Allgemeine Geschäftsbedingungen Test</p>',
            ],
            'total_net' => 8500,
            'total_gross' => 8500,
            'tax_rate' => 0,
        ]);
        $snapshot->created_at = '2026-04-14';

        return [
            'data' => [
                'title' => 'RECHNUNG',
                'snapshot' => $snapshot,
                'items' => [
                    ['type' => 'item', 'filename' => 'Foto A', 'tier' => 'custom', 'qty' => 2, 'price' => 5000, 'row_total' => 10000],
                    ['type' => 'discount_fixed', 'filename' => 'Rabatt', 'tier' => 'custom', 'qty' => 1, 'price' => 1500, 'row_total' => -1500],
                ],
                'bankHolder' => 'Test Holder',
                'bankIban' => 'AT123456789',
                'bankBic' => 'TESTAT11',
                'pfx' => 'rp',
                'primaryColor' => BrandRegistry::configOrDefault()->primaryColor,
                'secondaryColor' => BrandRegistry::configOrDefault()->secondaryColor,
            ],
            // "Rechnungsbetrag" steht zusätzlich im Footer-Text ("den Rechnungsbetrag …") →
            // Label als eigenständigen Textknoten prüfen (genau einmal in der Total-Zeile).
            'totalLabelProbe' => '>Rechnungsbetrag<',
            'formattedTotal' => '85,00 €',
            'editorParagraphs' => [
                '<p>Lizenzbedingungen Test</p>',
                '<p>Allgemeine Geschäftsbedingungen Test</p>',
            ],
        ];
    }

    /**
     * @return array{data: array, totalLabelProbe: string, formattedTotal: string, editorParagraphs: string[]}
     */
    private function offerViewData(): array
    {
        $snapshot = new InvoiceSnapshot([
            'invoice_number' => 'A-2026-001',
            'customer_details' => [
                'name' => 'Test Kunde',
                'company' => '',
                'street' => 'Teststraße 1',
                'zip' => '12345',
                'city' => 'Wien',
                'country' => 'Österreich',
                'uid' => '',
                'email' => 'kunde@test.at',
                'due_date' => '2026-05-14',
                'custom_conditions' => '<p>Lizenzbedingungen Test</p>',
                'custom_html_terms' => '<p>Angebotstext Test</p>',
            ],
            'total_net' => 9000,
            'total_gross' => 9000,
            'tax_rate' => 0,
        ]);
        $snapshot->created_at = '2026-04-14';

        return [
            'data' => [
                'title' => 'ANGEBOT',
                'snapshot' => $snapshot,
                'items' => [
                    ['type' => 'item', 'filename' => 'Foto A', 'tier' => 'custom', 'qty' => 1, 'price' => 10000, 'row_total' => 10000],
                    ['type' => 'discount_percent', 'filename' => '10% Rabatt', 'tier' => 'custom', 'qty' => 1, 'price' => 10, 'row_total' => -1000, 'calculated_percentage' => 10],
                ],
                'bankHolder' => 'Test Holder',
                'bankIban' => 'AT123456789',
                'bankBic' => 'TESTAT11',
                'pfx' => 'rp',
                'primaryColor' => BrandRegistry::configOrDefault()->primaryColor,
                'secondaryColor' => BrandRegistry::configOrDefault()->secondaryColor,
            ],
            'totalLabelProbe' => 'Voraussichtlicher Gesamtbetrag',
            'formattedTotal' => '90,00 €',
            'editorParagraphs' => [
                '<p>Angebotstext Test</p>',
                '<p>Lizenzbedingungen Test</p>',
            ],
        ];
    }

    /**
     * @return array{data: array, totalLabelProbe: string, formattedTotal: string, editorParagraphs: string[]}
     */
    private function contractViewData(): array
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'billing_details' => [
                'name' => 'Max Mustermann',
                'company' => 'Muster GmbH',
                'street' => 'Teststr. 1',
                'zip' => '12345',
                'city' => 'Berlin',
                'country' => 'Deutschland',
                'email' => 'max@muster.de',
                'uid' => 'ATU12345678',
            ],
            'items' => [
                ['type' => 'item', 'description' => 'Foto A', 'qty' => 1, 'price' => 3000],
            ],
            'discounts' => [
                ['type' => 'discount_fixed', 'description' => 'Rabatt', 'qty' => 1, 'price' => 500],
            ],
            'terms_html' => '<p>Vertragsbedingungen Test</p>',
        ]);

        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
        ]);

        return [
            'data' => [
                'contract' => $contract,
                'items' => [
                    ['type' => 'item', 'filename' => 'Foto A', 'qty' => 1, 'price' => 3000, 'row_total' => 3000],
                    ['type' => 'discount_fixed', 'filename' => 'Rabatt', 'qty' => 1, 'price' => 500, 'row_total' => -500],
                ],
                'total' => 2500,
                'bankHolder' => 'Test Holder',
                'bankIban' => 'AT123456789',
                'bankBic' => 'TESTAT11',
                'signers' => $contract->signers,
                'offerMarker' => '%OFFER_JWT:test.jwt.payload%',
                'pfx' => 'rp',
                'ageLabel' => '',
                'primaryColor' => BrandRegistry::configOrDefault()->primaryColor,
                'secondaryColor' => BrandRegistry::configOrDefault()->secondaryColor,
            ],
            'totalLabelProbe' => 'Gesamtbetrag',
            'formattedTotal' => '25,00 €',
            'editorParagraphs' => [
                '<p>Vertragsbedingungen Test</p>',
            ],
        ];
    }
}
