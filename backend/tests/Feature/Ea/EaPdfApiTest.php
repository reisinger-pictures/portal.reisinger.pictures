<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Http\Controllers\Ea\EaDocumentController;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use App\Services\Ea\EaYearStatementService;
use App\Support\BrandRegistry;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionMethod;

/**
 * EAR · PDF-Endpunkte: PDF-Magic-Bytes, deutsche Beschriftungen und
 * Brand-Trennung (Monatsbericht, Interne Ausgabe, Anlagenverzeichnis).
 */
class EaPdfApiTest extends EaBookkeepingTestCase
{
    public function test_pdf_endpoints_require_authentication(): void
    {
        $this->get('/api/management/ea/pdf/month?year=2026&month=5')->assertUnauthorized();
        $this->get('/api/management/ea/pdf/interne-ausgabe?year=2026&month=5&description=x&amount_cents=100')->assertUnauthorized();
        $this->get('/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=5&description=x&amount_cents=100')->assertUnauthorized();
        $this->get('/api/management/ea/pdf/assets?year=2026')->assertUnauthorized();
    }

    public function test_monthly_pdf_contains_own_entries_and_no_foreign_brand_data(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 100000, 'business_amount_cents' => 100000,
            'receipt_no' => 'R-MONTHLY',
            'description' => 'MONTHLY_MARKER_XYZ',
        ]);
        // #91: a month can only be exported when every booking has a receipt.
        EaDocument::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-MONTHLY',
            'original_name' => 'monatlich.pdf', 'storage_path' => 'ea/'.$brand.'/monatlich.pdf',
            'mime_type' => 'application/pdf', 'size_bytes' => 10, 'sha256' => str_repeat('b', 64),
            'status' => 'uploaded',
        ]);
        EaEntry::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 999999, 'business_amount_cents' => 999999,
            'description' => 'FOREIGN_MONTHLY_XYZ',
        ]);

        // #132: Reisen des Monats erscheinen als FR-Zeile; die eigene Reise
        // braucht wie jede Buchung einen Beleg, die fremde wird ignoriert.
        EaTravelTrip::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-TRAVEL',
            'vehicle' => 'Privatauto', 'kilometres' => 120, 'passengers' => 0,
            'country' => 'Österreich', 'purpose' => 'Geschäftlich',
            'days' => 2, 'meals' => 1, 'with_receipts' => true, 'business_share' => 80,
            'kilometre_cents' => 3000, 'day_cents' => 1500, 'night_cents' => 500,
            'total_cents' => 5000, 'business_cents' => 4200,
            'note' => 'TRAVEL_MONTHLY_XYZ',
        ]);
        EaDocument::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-TRAVEL',
            'original_name' => 'reise.pdf', 'storage_path' => 'ea/'.$brand.'/reise.pdf',
            'mime_type' => 'application/pdf', 'size_bytes' => 10, 'sha256' => str_repeat('c', 64),
            'status' => 'uploaded',
        ]);
        EaTravelTrip::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-TRAVEL-FREMD',
            'vehicle' => 'Privatauto', 'kilometres' => 50, 'passengers' => 0,
            'country' => 'Österreich', 'purpose' => 'Geschäftlich',
            'days' => 1, 'meals' => 0, 'with_receipts' => false, 'business_share' => 100,
            'kilometre_cents' => 1, 'day_cents' => 2, 'night_cents' => 3,
            'total_cents' => 6, 'business_cents' => 5,
            'note' => 'FOREIGN_TRAVEL_XYZ',
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5');

        $response->assertOk();
        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $text = $this->pdfText($bytes);
        $this->assertStringContainsString('Monatsbericht', $text);
        $this->assertStringContainsString('Betriebliche Einnahmen', $text);
        // EUE-124: die USt-Kennzahlen erscheinen als eigene Tabelle im PDF.
        $this->assertStringContainsString('Umsatzsteuer-Kennzahlen', $text);
        $this->assertStringContainsString('016', $text);
        $this->assertStringContainsString('MONTHLY_MARKER_XYZ', $text);
        // #132: die FR-Zeile der Reise und die separate Reisekosten-Summe
        // erscheinen im Monatsbericht, fremde Reisen nicht.
        $this->assertStringContainsString('TRAVEL_MONTHLY_XYZ', $text);
        $this->assertStringContainsString('Reisekosten', $text);
        $this->assertStringContainsString('42,00', $text);
        $this->assertStringNotContainsString('FOREIGN_TRAVEL_XYZ', $text);
        $this->assertStringNotContainsString('FOREIGN_MONTHLY_XYZ', $text);

        // #269: Buchungstabelle mit Belegspalte und Belegverzeichnis.
        $this->assertStringContainsString('Beleg', $text);
        $this->assertStringContainsString('Belegnummer', $text);
        $this->assertStringContainsString('Dateiname', $text);
        $this->assertStringContainsString('R-MONTHLY', $text);
        $this->assertStringContainsString('monatlich.pdf', $text);
        $this->assertStringContainsString('reise.pdf', $text);

        // Monatsansicht und PDF teilen MonthStatement als Quelle: die Reise
        // erscheint auch im JSON-Vertrag, und zwar betrieblich in Cent.
        $month = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk();

        $travelLines = array_values(array_filter(
            $month->json('lines'),
            static fn (array $line): bool => $line['type'] === 'FR' && $line['receipt_no'] === 'R-TRAVEL',
        ));

        $this->assertCount(1, $travelLines);
        $this->assertSame(4200, $travelLines[0]['business_amount_cents']);
        $this->assertSame(5000, $travelLines[0]['amount_cents']);
        $this->assertSame(4200, $month->json('totals.travel_cents'));
    }

    public function test_annual_statement_ignores_monthless_travel_and_counts_monthly_travel_once(): void
    {
        $brand = BrandRegistry::currentId();

        // Altdaten vor dem 2026-11-28-Requirement: Reisen ohne Monat darf der
        // Jahresbericht nicht in jedem der zwölf Monats-Statements zählen.
        EaTravelTrip::create([
            'brand' => $brand, 'year' => 2026, 'month' => null, 'receipt_no' => 'R-TRAVEL-NO-MONTH',
            'vehicle' => 'Privatauto', 'kilometres' => 100, 'passengers' => 0,
            'country' => 'Österreich', 'purpose' => 'Geschäftlich',
            'days' => 1, 'meals' => 0, 'with_receipts' => true, 'business_share' => 100,
            'kilometre_cents' => 3000, 'day_cents' => 1500, 'night_cents' => 500,
            'total_cents' => 5000, 'business_cents' => 4200,
            'note' => 'TRAVEL_NO_MONTH_XYZ',
        ]);
        EaTravelTrip::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-TRAVEL-MAY',
            'vehicle' => 'Privatauto', 'kilometres' => 100, 'passengers' => 0,
            'country' => 'Österreich', 'purpose' => 'Geschäftlich',
            'days' => 1, 'meals' => 0, 'with_receipts' => true, 'business_share' => 100,
            'kilometre_cents' => 600, 'day_cents' => 300, 'night_cents' => 100,
            'total_cents' => 1000, 'business_cents' => 900,
            'note' => 'TRAVEL_MAY_XYZ',
        ]);

        $controller = app(EaDocumentController::class);
        $monthStatement = new ReflectionMethod(EaDocumentController::class, 'monthStatement');

        /** @var array<string, mixed> $annual */
        $annual = app(EaYearStatementService::class)->build(2026);
        $annualTravelCents = (int) ($annual['totals']['travel_cents'] ?? 0);

        $monthlySumCents = 0;
        for ($month = 1; $month <= 12; $month++) {
            /** @var array<string, mixed> $monthly */
            $monthly = $monthStatement->invoke($controller, 2026, $month);
            $monthlySumCents += (int) ($monthly['totals']['travel_cents'] ?? 0);
        }

        $this->assertSame($monthlySumCents, $annualTravelCents);
        $this->assertSame(900, $annualTravelCents);
    }

    public function test_interne_ausgabe_pdf_shows_description_and_euro_amount(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))->get(
            '/api/management/ea/pdf/interne-ausgabe?year=2026&month=5&description=INTERNE_AUSGABE_MARKER_XYZ&amount_cents=12345',
        );

        $response->assertOk();
        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $text = $this->pdfText($bytes);
        $this->assertStringContainsString('Interne Ausgabe', $text);
        $this->assertStringContainsString('Beschreibung', $text);
        $this->assertStringContainsString('INTERNE_AUSGABE_MARKER_XYZ', $text);
        $this->assertStringContainsString('123,45', $text);
    }

    /**
     * D-131: der Beleg der Nutzungseinlage (Art A) hat einen eigenen Pfad,
     * rendert aber denselben Beleg wie die interne Ausgabe (Art B). Der
     * Download-Name bleibt historisch `Eigenbeleg-<Jahr>-<MM>.pdf`.
     */
    public function test_nutzungseinlage_beleg_pdf_shows_description_euro_amount_and_historic_filename(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))->get(
            '/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=5&description=BELEG_NUTZUNGSEINLAGE_MARKER_XYZ&amount_cents=4273',
        );

        $response->assertOk();
        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));
        $this->assertStringStartsWith(
            'inline; filename="Eigenbeleg-2026-05.pdf"',
            (string) $response->headers->get('Content-Disposition'),
        );
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $text = $this->pdfText($bytes);
        $this->assertStringContainsString('Beschreibung', $text);
        $this->assertStringContainsString('BELEG_NUTZUNGSEINLAGE_MARKER_XYZ', $text);
        $this->assertStringContainsString('42,73', $text);
    }

    public function test_assets_pdf_contains_own_business_asset_and_no_private_or_foreign_asset(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->assetWithPlan($brand, [
            'name' => 'OWN_ASSET_XYZ', 'invoice_no' => 'RE-1', 'scope' => 'business', 'business_share' => 70,
        ], [
            'business_use_cents' => 20000, 'private_use_cents' => 3000, 'book_value_cents' => 80000,
        ]);
        $private = $this->assetWithPlan($brand, [
            'name' => 'PRIVATE_ASSET_XYZ', 'invoice_no' => 'RE-2', 'scope' => 'nutzungseinlage', 'business_share' => 30,
        ], [
            'theoretical_depreciation_cents' => 12345, 'usage_percent' => 30,
            'nutzungseinlage_beleg_no' => 'NE-2026-001', 'nutzungseinlage_beleg_cents' => 4321,
            'book_value_cents' => 50000,
        ]);
        $this->assertSame('nutzungseinlage', $private->resolvedScope());
        $this->assetWithPlan(self::OTHER_BRAND, [
            'name' => 'FOREIGN_ASSET_XYZ', 'invoice_no' => 'RE-3', 'scope' => 'business', 'business_share' => 100,
        ], [
            'business_use_cents' => 100000, 'book_value_cents' => 400000,
        ]);

        $response = $this->withHeaders($this->bearer($token))->get('/api/management/ea/pdf/assets?year=2026&scope=business');

        $response->assertOk();
        $this->assertStringStartsWith(
            'inline; filename="Anlagenverzeichnis-2026.pdf"',
            (string) $response->headers->get('Content-Disposition'),
        );
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $text = $this->pdfText($bytes);
        $this->assertStringContainsString('Anlagenverzeichnis', $text);
        $this->assertStringContainsString('OWN_ASSET_XYZ', $text);
        $this->assertStringContainsString('Betriebliche AfA', $text);
        $this->assertStringContainsString('Privatanteil', $text);
        $this->assertStringContainsString('200,00', $text);
        $this->assertStringContainsString('30,00', $text);
        $this->assertStringContainsString('800,00', $text);
        $this->assertStringNotContainsString('PRIVATE_ASSET_XYZ', $text);
        $this->assertStringNotContainsString('FOREIGN_ASSET_XYZ', $text);
        $this->assertStringNotContainsString('Theoretische', $text);
    }

    /** D-85/D-131: ohne oder mit unbekanntem Scope gibt es kein Verzeichnis-PDF. */
    public function test_assets_pdf_requires_a_known_scope(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $missing = $this->withHeaders($headers)->get('/api/management/ea/pdf/assets?year=2026');
        $missing->assertUnprocessable()->assertJsonValidationErrors('scope');
        $this->assertStringContainsString('erforderlich', (string) $missing->json('errors.scope.0'));

        $unknown = $this->withHeaders($headers)->get('/api/management/ea/pdf/assets?year=2026&scope=privat');
        $unknown->assertUnprocessable()->assertJsonValidationErrors('scope');
        $this->assertStringContainsString('ungültig', (string) $unknown->json('errors.scope.0'));
    }

    /**
     * D-85/D-131: das private Verzeichnis führt die Werte des Jahresplans und
     * hat eigene Spalten und Summen. Eine Altzeile ohne `scope` folgt dem
     * effektiven Anteil; ein Betriebsgut erscheint nicht in diesem PDF.
     */
    public function test_nutzungseinlagen_pdf_shows_only_private_assets_with_plan_columns_and_sums(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->assetWithPlan($brand, [
            'name' => 'PRIVATE_ASSET_XYZ', 'invoice_no' => 'LIEF-PRIVAT',
            'scope' => 'nutzungseinlage', 'business_share' => 30, 'cost_cents' => 123456,
        ], [
            'theoretical_depreciation_cents' => 12345, 'usage_percent' => 30,
            'nutzungseinlage_beleg_no' => 'NE-2026-007', 'nutzungseinlage_beleg_cents' => 4321,
            'book_value_cents' => 70000,
        ]);
        $this->assetWithPlan($brand, [
            'name' => 'FIFTY_PRIVATE_ASSET_XYZ', 'invoice_no' => 'LIEF-FIFTY',
            'scope' => 'nutzungseinlage', 'business_share' => 50, 'cost_cents' => 50000,
        ], [
            'theoretical_depreciation_cents' => 10000, 'usage_percent' => 50,
            'nutzungseinlage_beleg_no' => 'NE-2026-008', 'nutzungseinlage_beleg_cents' => 2500,
            'book_value_cents' => 40000,
        ]);
        $legacy = $this->assetWithPlan($brand, [
            'name' => 'LEGACY_PRIVATE_ASSET_XYZ', 'invoice_no' => 'LIEF-LEGACY',
            'business_share' => 20, 'cost_cents' => 20000,
        ], [
            'theoretical_depreciation_cents' => 4000, 'usage_percent' => 20,
            'nutzungseinlage_beleg_no' => 'NE-2026-009', 'nutzungseinlage_beleg_cents' => 1000,
            'book_value_cents' => 16000,
        ]);
        $this->assertNull($legacy->fresh()->scope);
        $this->assetWithPlan($brand, [
            'name' => 'BUSINESS_IN_PRIVATE_XYZ', 'invoice_no' => 'LIEF-BUSINESS',
            'scope' => 'business', 'business_share' => 100,
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/assets?year=2026&scope=nutzungseinlage');

        $response->assertOk();
        $this->assertStringStartsWith(
            'inline; filename="Nutzungseinlagen-2026.pdf"',
            (string) $response->headers->get('Content-Disposition'),
        );
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $text = $this->pdfText($bytes);
        $this->assertStringContainsString('Nutzungseinlagen', $text);
        $this->assertStringContainsString('PRIVATE_ASSET_XYZ', $text);
        $this->assertStringContainsString('FIFTY_PRIVATE_ASSET_XYZ', $text);
        $this->assertStringContainsString('LEGACY_PRIVATE_ASSET_XYZ', $text);
        $this->assertStringContainsString('LIEF-PRIVAT', $text);
        $this->assertStringContainsString('Theoretische', $text);
        $this->assertStringContainsString('Nutzungsanteil', $text);
        // Die schmale Spalte bricht „Beleg-Betrag" im PDF in zwei Zeilen um.
        $this->assertStringContainsString('Beleg-', $text);
        $this->assertStringContainsString('Betrag', $text);
        $this->assertStringContainsString('Restbuchwert', $text);
        $this->assertStringContainsString('NE-2026-007', $text);
        $this->assertStringContainsString('30 %', $text);
        $this->assertStringContainsString('50 %', $text);
        $this->assertStringContainsString('20 %', $text);
        // Summen über Kosten, theoretische AfA, Beleg-Betrag und Restbuchwert.
        $this->assertStringContainsString('1.234,56', $text);
        $this->assertStringContainsString('1.934,56', $text);
        $this->assertStringContainsString('123,45', $text);
        $this->assertStringContainsString('263,45', $text);
        $this->assertStringContainsString('43,21', $text);
        $this->assertStringContainsString('78,21', $text);
        $this->assertStringContainsString('700,00', $text);
        $this->assertStringContainsString('1.260,00', $text);
        $this->assertStringNotContainsString('BUSINESS_IN_PRIVATE_XYZ', $text);
        $this->assertStringNotContainsString('AfA betrieblich', $text);
        $this->assertStringNotContainsString('Betriebliche AfA', $text);
        $this->assertStringNotContainsString('Privatanteil', $text);
    }

    /** D-131: bei genau 50 % entscheidet der gespeicherte Scope — keine Doppelung. */
    public function test_fifty_percent_assets_appear_in_exactly_one_directory_pdf(): void
    {
        $headers = $this->bearer($this->tokenFor());
        $brand = BrandRegistry::currentId();

        $this->assetWithPlan($brand, [
            'name' => 'FIFTY_BUSINESS_XYZ', 'invoice_no' => 'LIEF-50-B',
            'scope' => 'business', 'business_share' => 50,
        ]);
        $this->assetWithPlan($brand, [
            'name' => 'FIFTY_PRIVATE_XYZ', 'invoice_no' => 'LIEF-50-P',
            'scope' => 'nutzungseinlage', 'business_share' => 50,
        ]);

        $business = $this->pdfText((string) $this->withHeaders($headers)
            ->get('/api/management/ea/pdf/assets?year=2026&scope=business')
            ->assertOk()->getContent());
        $this->assertStringContainsString('FIFTY_BUSINESS_XYZ', $business);
        $this->assertStringNotContainsString('FIFTY_PRIVATE_XYZ', $business);

        $private = $this->pdfText((string) $this->withHeaders($headers)
            ->get('/api/management/ea/pdf/assets?year=2026&scope=nutzungseinlage')
            ->assertOk()->getContent());
        $this->assertStringContainsString('FIFTY_PRIVATE_XYZ', $private);
        $this->assertStringNotContainsString('FIFTY_BUSINESS_XYZ', $private);
    }

    /** Die Marke bleibt auch bei zwei Verzeichnissen und zwei Scopes getrennt. */
    public function test_foreign_brand_assets_are_absent_from_both_directory_pdfs(): void
    {
        $headers = $this->bearer($this->tokenFor());
        $brand = BrandRegistry::currentId();

        $this->assetWithPlan($brand, [
            'name' => 'OWN_BUSINESS_XYZ', 'invoice_no' => 'LIEF-OWN-B', 'scope' => 'business',
        ]);
        $this->assetWithPlan($brand, [
            'name' => 'OWN_PRIVATE_XYZ', 'invoice_no' => 'LIEF-OWN-P', 'scope' => 'nutzungseinlage', 'business_share' => 25,
        ], [
            'theoretical_depreciation_cents' => 5000, 'usage_percent' => 25,
            'nutzungseinlage_beleg_no' => 'NE-2026-100', 'nutzungseinlage_beleg_cents' => 1250,
        ]);
        $this->assetWithPlan(self::OTHER_BRAND, [
            'name' => 'FOREIGN_BUSINESS_XYZ', 'invoice_no' => 'LIEF-FOREIGN-B', 'scope' => 'business',
        ]);
        $this->assetWithPlan(self::OTHER_BRAND, [
            'name' => 'FOREIGN_PRIVATE_XYZ', 'invoice_no' => 'LIEF-FOREIGN-P', 'scope' => 'nutzungseinlage', 'business_share' => 25,
        ], [
            'theoretical_depreciation_cents' => 9000, 'usage_percent' => 25,
            'nutzungseinlage_beleg_no' => 'NE-2026-900', 'nutzungseinlage_beleg_cents' => 2250,
        ]);

        $business = $this->pdfText((string) $this->withHeaders($headers)
            ->get('/api/management/ea/pdf/assets?year=2026&scope=business')
            ->assertOk()->getContent());
        $this->assertStringContainsString('OWN_BUSINESS_XYZ', $business);
        $this->assertStringNotContainsString('OWN_PRIVATE_XYZ', $business);
        $this->assertStringNotContainsString('FOREIGN_BUSINESS_XYZ', $business);
        $this->assertStringNotContainsString('FOREIGN_PRIVATE_XYZ', $business);

        $private = $this->pdfText((string) $this->withHeaders($headers)
            ->get('/api/management/ea/pdf/assets?year=2026&scope=nutzungseinlage')
            ->assertOk()->getContent());
        $this->assertStringContainsString('OWN_PRIVATE_XYZ', $private);
        $this->assertStringNotContainsString('OWN_BUSINESS_XYZ', $private);
        $this->assertStringNotContainsString('FOREIGN_BUSINESS_XYZ', $private);
        $this->assertStringNotContainsString('FOREIGN_PRIVATE_XYZ', $private);
    }

    /**
     * #211: die Spalte „Rechnungsnummer" meint die Lieferanten-Rechnungsnummer,
     * nicht die interne Belegnummer `ANG-<Jahr>-<NNNN>` des Anlageguts.
     */
    public function test_assets_pdf_prints_the_supplier_number_not_the_internal_asset_number(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $withSupplier = EaAsset::create([
            'brand' => $brand, 'name' => 'SupplierNumberAsset',
            'invoice_no' => 'ANG-2026-0001', 'supplier_invoice_no' => 'LIEF2026-77',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000,
            'useful_life_years' => 3, 'business_share' => 100, 'method' => 'linear',
        ]);
        $legacy = EaAsset::create([
            'brand' => $brand, 'name' => 'LegacyNumberAsset',
            'invoice_no' => 'RF16MM-LEGACY',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000,
            'useful_life_years' => 3, 'business_share' => 100, 'method' => 'linear',
        ]);
        $internalOnly = EaAsset::create([
            'brand' => $brand, 'name' => 'InternalOnlyAsset',
            'invoice_no' => 'ANG-2026-0003',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000,
            'useful_life_years' => 3, 'business_share' => 100, 'method' => 'linear',
        ]);

        foreach ([$withSupplier, $legacy, $internalOnly] as $asset) {
            EaAssetYear::create([
                'brand' => $brand, 'ea_asset_id' => $asset->id, 'year' => 2026, 'method' => 'linear',
                'depreciation_cents' => 20000, 'book_value_cents' => 80000,
                'private_use_percent' => 0, 'private_use_cents' => 0, 'business_use_cents' => 20000,
            ]);
        }

        $response = $this->withHeaders($this->bearer($token))->get('/api/management/ea/pdf/assets?year=2026&scope=business');
        $response->assertOk();
        $text = $this->pdfText((string) $response->getContent());

        $this->assertStringContainsString('SupplierNumberAsset', $text);
        $this->assertStringContainsString('LIEF2026-77', $text);
        $this->assertStringNotContainsString('ANG-2026-0001', $text);
        $this->assertStringContainsString('RF16MM-LEGACY', $text);
        $this->assertStringContainsString('InternalOnlyAsset', $text);
        $this->assertStringNotContainsString('ANG-2026-0003', $text);
    }

    /** #269: Belegverzeichnis ist sortiert und bleibt auf die eigene Marke beschränkt. */
    public function test_monthly_receipt_directory_is_sorted_and_brand_scoped(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        foreach ([
            ['R-2', 'zweiter.pdf'],
            ['R-1', 'z.pdf'],
            ['R-1', 'a.pdf'],
            [null, 'ohne-nummer.pdf'],
        ] as [$number, $name]) {
            EaDocument::create([
                'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => $number,
                'original_name' => $name, 'storage_path' => 'ea/'.$brand.'/'.$name,
                'mime_type' => 'application/pdf', 'size_bytes' => 10, 'sha256' => hash('sha256', $name),
                'status' => 'uploaded',
            ]);
        }

        EaDocument::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-0',
            'original_name' => 'fremd.pdf', 'storage_path' => 'ea/srp/fremd.pdf',
            'mime_type' => 'application/pdf', 'size_bytes' => 10, 'sha256' => str_repeat('d', 64),
            'status' => 'uploaded',
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5')
            ->assertOk();
        $text = $this->pdfText((string) $response->getContent());

        $this->assertStringContainsString('a.pdf', $text);
        $this->assertStringContainsString('z.pdf', $text);
        $this->assertStringContainsString('zweiter.pdf', $text);
        $this->assertLessThan(strpos($text, 'z.pdf'), strpos($text, 'a.pdf'));
        $this->assertLessThan(strpos($text, 'zweiter.pdf'), strpos($text, 'z.pdf'));
        $this->assertStringNotContainsString('fremd.pdf', $text);
        $this->assertStringNotContainsString('ohne-nummer.pdf', $text);
        $this->assertStringContainsString('Aufbewahrung der Belege', $text);
    }

    /** #269: ein leeres Verzeichnis wird nicht als Belegnachweis ausgegeben. */
    public function test_monthly_pdf_without_bookings_or_documents_says_so(): void
    {
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->get('/api/management/ea/pdf/month?year=2026&month=1')
            ->assertOk();
        $text = $this->pdfText((string) $response->getContent());

        $this->assertStringContainsString('Keine Buchungen im Zeitraum.', $text);
        $this->assertStringContainsString('Keine Belege im Zeitraum.', $text);
    }

    /** #273: spätere Buchungsjahre rechnen auf der Regelbasis 2026, ohne 422. */
    public static function ruleYears(): array
    {
        return [
            'next year' => [2027, true],
            'far future' => [2999, true],
            'pinned year' => [2026, false],
        ];
    }

    #[DataProvider('ruleYears')]
    public function test_monthly_pdf_names_the_fallback_rule_year(int $year, bool $expectNotice): void
    {
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->get('/api/management/ea/pdf/month?year='.$year.'&month=1')
            ->assertOk();
        $text = $this->pdfText((string) $response->getContent());

        $this->assertSame($expectNotice, str_contains($text, 'Regelbasis: 2026'));
    }

    /** #271: nur der Monatsbericht ist ein Download. */
    public function test_monthly_pdf_is_an_attachment_and_other_pdfs_stay_inline(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $monthly = $this->withHeaders($headers)->get('/api/management/ea/pdf/month?year=2026&month=1')->assertOk();
        $this->assertStringStartsWith('attachment; filename="Monatsbericht-2026-01.pdf"', (string) $monthly->headers->get('Content-Disposition'));

        $interne_ausgabe = $this->withHeaders($headers)
            ->get('/api/management/ea/pdf/interne-ausgabe?year=2026&month=1&description=x&amount_cents=1')
            ->assertOk();
        $this->assertStringStartsWith('inline; filename="Eigenbeleg-2026-01.pdf"', (string) $interne_ausgabe->headers->get('Content-Disposition'));

        foreach ([
            '/api/management/ea/pdf/assets?year=2026&scope=business',
            '/api/management/ea/pdf/ausfuellhilfe?year=2026',
        ] as $url) {
            $response = $this->withHeaders($headers)->get($url)->assertOk();
            $this->assertStringStartsWith('inline;', (string) $response->headers->get('Content-Disposition'));
        }
    }

    /**
     * Ein Anlagegut mit Jahresplan für 2026. Ohne `scope`-Schlüssel bleibt die
     * Spalte NULL — so sehen Altzeilen aus, die `resolvedScope()` ableitet.
     *
     * @param  array<string, mixed>  $assetOverrides
     * @param  array<string, mixed>  $planOverrides
     */
    private function assetWithPlan(string $brand, array $assetOverrides, array $planOverrides = []): EaAsset
    {
        $asset = EaAsset::create(array_merge([
            'brand' => $brand,
            'name' => 'ASSET',
            'invoice_no' => null,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'linear',
        ], $assetOverrides));

        EaAssetYear::create(array_merge([
            'brand' => $brand,
            'ea_asset_id' => $asset->id,
            'year' => 2026,
            'method' => 'linear',
            'depreciation_cents' => 20000,
            'book_value_cents' => 80000,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 20000,
        ], $planOverrides));

        return $asset;
    }

    /**
     * dompdf komprimiert die Seitenströme mit FlateDecode; die Textinhalte
     * liegen nach dem Inflate als Klartext vor.
     */
    private function pdfText(string $bytes): string
    {
        $text = $bytes;
        // Ein Flate-Stream darf mit \r oder \n enden; eine regex-\r?\n vor
        // endstream verschluckt sonst Datenbytes. /Length ist die exakte
        // Byte-Anzahl des Streams und liegt im Wörterbuch direkt davor.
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

    public function test_unknown_year_and_invalid_query_are_rejected(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $this->withHeaders($headers)->get('/api/management/ea/pdf/month?year=2025&month=5')
            ->assertUnprocessable()->assertJsonValidationErrors('year');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/assets?year=2023&scope=business')
            ->assertUnprocessable()->assertJsonValidationErrors('year');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/assets?year=2026')
            ->assertUnprocessable()->assertJsonValidationErrors('scope');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/assets?year=2026&scope=unknown')
            ->assertUnprocessable()->assertJsonValidationErrors('scope');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/interne-ausgabe?year=2026&month=13&description=x&amount_cents=1')
            ->assertUnprocessable()->assertJsonValidationErrors('month');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/interne-ausgabe?year=2026&month=5&amount_cents=1')
            ->assertUnprocessable()->assertJsonValidationErrors('description');
        // D-131: der eigene Beleg der Nutzungseinlage validiert dieselben Felder
        // wie die interne Ausgabe — mit denselben 422-Feldfehlern.
        $this->withHeaders($headers)->get('/api/management/ea/pdf/nutzungseinlage_beleg?year=2025&month=5&description=x&amount_cents=1')
            ->assertUnprocessable()->assertJsonValidationErrors('year');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=13&description=x&amount_cents=1')
            ->assertUnprocessable()->assertJsonValidationErrors('month');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=5&amount_cents=1')
            ->assertUnprocessable()->assertJsonValidationErrors('description');
        $this->withHeaders($headers)->get('/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=5&description=x')
            ->assertUnprocessable()->assertJsonValidationErrors('amount_cents');
    }

    /**
     * #272: apiDownload schickt `Accept: application/pdf, application/octet-stream`.
     * Ohne `Accept: application/json` darf eine Validierung nicht in eine 302
     * zum SPA umgeschrieben werden — der Client folgte sonst der Umleitung und
     * speicherte die HTML-Antwort als PDF.
     *
     * @return array<string, array{0: string}>
     */
    public static function invalidPdfUrls(): array
    {
        return [
            'month' => ['/api/management/ea/pdf/month?year=2025&month=12'],
            'ausfuellhilfe' => ['/api/management/ea/pdf/ausfuellhilfe?year=2023'],
            'assets year' => ['/api/management/ea/pdf/assets?year=2023&scope=business'],
            'assets scope missing' => ['/api/management/ea/pdf/assets?year=2026'],
            'assets scope unknown' => ['/api/management/ea/pdf/assets?year=2026&scope=privat'],
            'interne_ausgabe' => ['/api/management/ea/pdf/interne-ausgabe?year=2026&month=13&description=x&amount_cents=1'],
            'nutzungseinlage_beleg_year' => ['/api/management/ea/pdf/nutzungseinlage_beleg?year=2025&month=5&description=x&amount_cents=1'],
            'nutzungseinlage_beleg_month' => ['/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=13&description=x&amount_cents=1'],
            'nutzungseinlage_beleg_description' => ['/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=5&amount_cents=1'],
            'nutzungseinlage_beleg_amount' => ['/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=5&description=x&amount_cents=-1'],
        ];
    }

    #[DataProvider('invalidPdfUrls')]
    public function test_pdf_validation_returns_json_422_without_a_redirect(string $url): void
    {
        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.$this->tokenFor(),
            'Accept' => 'application/pdf, application/octet-stream',
        ])->get($url);

        $response->assertStatus(422);
        $this->assertStringContainsString('application/json', (string) $response->headers->get('Content-Type'));
        $response->assertJsonPath('message', 'Die Angaben für den PDF-Ausdruck sind ungültig.');
        $response->assertJsonStructure(['message', 'errors']);
        $this->assertNull($response->headers->get('Location'));
    }

    /**
     * #272: die 422 hängt nicht am Accept-Header. Ohne Accept schreibt
     * Laravel eine ValidationException sonst in einen 302 zum SPA um.
     */
    public function test_pdf_validation_without_accept_header_stays_json_422(): void
    {
        $headers = $this->withHeaders([
            'Authorization' => 'Bearer '.$this->tokenFor(),
        ]);

        foreach (['/api/management/ea/pdf/assets?year=abc', '/api/management/ea/pdf/assets?year=2026'] as $url) {
            $response = $headers->get($url);

            $response->assertStatus(422);
            $this->assertStringContainsString('application/json', (string) $response->headers->get('Content-Type'));
            $response->assertJsonStructure(['message', 'errors']);
            $this->assertNull($response->headers->get('Location'));
        }
    }
}
