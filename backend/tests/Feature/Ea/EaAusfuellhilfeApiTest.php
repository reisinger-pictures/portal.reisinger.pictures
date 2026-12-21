<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Models\Setting;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;

/** D-91/#62/#63: ODS-konforme Werte inklusive PDF, brand-scoped und in Cent. */
class EaAusfuellhilfeApiTest extends EaBookkeepingTestCase
{
    private const URL = '/api/management/ea/ausfuellhilfe';

    public function test_endpoints_require_authentication(): void
    {
        $this->get(self::URL.'?year=2026')->assertUnauthorized();
        $this->get('/api/management/ea/pdf/ausfuellhilfe?year=2026')->assertUnauthorized();
    }

    public function test_payload_has_ods_section_order_sequential_orders_and_null_semantics(): void
    {
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->get(self::URL.'?year=2026');

        $response->assertOk()->assertJsonPath('year', 2026)
            ->assertJsonPath('units.money', 'cents')
            ->assertJsonPath('units.time', 'minutes')
            ->assertJsonPath('units.rate', 'per-10000')
            ->assertJsonPath('notice', 'Manuelle Eingabe in FinanzOnline. Keine elektronische Übermittlung.')
            ->assertJsonPath('empty_is_null', true);

        $payload = $response->json();
        $this->assertSame(['E1A', 'E1B', 'UST', 'UEBERSICHT', 'ABGLEICH'],
            array_column($payload['sections'], 'id'));

        $order = 0;

        foreach ($payload['sections'] as $section) {
            foreach ($section['fields'] as $field) {
                $this->assertSame(++$order, $field['order']);
                $this->assertArrayHasKey('value_cents', $field);
                $this->assertArrayHasKey('value_text', $field);
                $this->assertArrayHasKey('deviations', $field);
                $this->assertTrue($field['value_cents'] === null || is_int($field['value_cents']));
                $this->assertFalse($field['value_cents'] === 0);
            }
        }

        // Ohne Buchungen bleibt die Sammelkennzahl leer, nicht 0.
        $this->assertNull($this->field($payload, 'E1A', 'E11')['value_cents']);
        $this->assertNull($this->field($payload, 'E1A', 'E38')['value_cents']);
        $this->assertSame(22, count(array_filter(
            $payload['sections'][0]['fields'],
            static fn (array $field): bool => str_starts_with((string) $field['cell'], 'E')
                && (int) substr((string) $field['cell'], 1) >= 17
                && (int) substr((string) $field['cell'], 1) <= 38,
        )));
    }

    public function test_codes_and_deviations_follow_the_pinned_field_inventory(): void
    {
        $payload = $this->payload();
        $e1a = $payload['sections'][0]['fields'];

        $income = array_map(
            static fn (string $cell): array => (array) array_values(array_filter(
                $e1a,
                static fn (array $field): bool => $field['cell'] === $cell,
            ))[0],
            ['E11', 'E12', 'E13', 'E14'],
        );
        $this->assertSame(['9040', '9050', '9060', '9090'], array_column($income, 'kz'));

        $expenses = array_values(array_filter(
            $e1a,
            static fn (array $field): bool => in_array((string) $field['cell'], ['E17', 'E20', 'E24', 'E33', 'E38'], true),
        ));
        $this->assertSame(['9100', '9130', '9160', '9225', '9230'], array_column($expenses, 'kz'));

        $this->assertContains('D-86', array_column($this->field($payload, 'E1A', 'E24')['deviations'], 'code'));
        $this->assertContains('D-88', array_column($this->field($payload, 'UEBERSICHT', 'U23')['deviations'], 'code'));
        $this->assertContains('D-87', array_column($this->field($payload, 'UST', 'C2')['deviations'], 'code'));
        $this->assertSame('reference.income_tax.basic_allowance.limit_cents',
            $this->field($payload, 'E1A', 'J6')['source']);
        $this->assertSame(3300000, $this->field($payload, 'E1A', 'J6')['value_cents']);
        $this->assertSame(1500, $this->field($payload, 'E1A', 'J7')['value_text']);
    }

    public function test_bookings_from_other_sources_are_brand_scoped_and_cent_exact(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 100000, 'business_amount_cents' => 100000,
        ]);
        EaEntry::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 999999, 'business_amount_cents' => 999999,
        ]);
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'description' => 'Ware', 'supplier' => 'Lieferant', 'expense_kind' => 'Wareneinkäufe',
            'amount_cents' => 12345, 'business_share' => 100, 'receipt_no' => 'WE-1',
        ]);
        EaTravelTrip::create([
            'brand' => $brand, 'year' => 2026, 'month' => 6, 'receipt_no' => 'R-1',
            'vehicle' => 'PKW', 'kilometres' => 100, 'passengers' => 0, 'country' => 'AT',
            'days' => 1, 'meals' => 0, 'with_receipts' => false, 'business_share' => 100,
            'e1a_code' => '9160', 'kilometre_cents' => 5000, 'day_cents' => 0,
            'night_cents' => 0, 'total_cents' => 5000, 'business_cents' => 5000,
        ]);
        $asset = EaAsset::create([
            'brand' => $brand, 'name' => 'Laptop', 'invoice_no' => 'RE-1',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000, 'useful_life_years' => 3,
            'business_share' => 100, 'scope' => 'business', 'method' => 'linear',
        ]);
        EaAssetYear::create([
            'brand' => $brand, 'ea_asset_id' => $asset->id, 'year' => 2026, 'scope' => 'business',
            'method' => 'linear', 'depreciation_cents' => 30000, 'book_value_cents' => 70000,
            'business_use_cents' => 30000, 'private_use_cents' => 0, 'private_use_percent' => 0,
        ]);

        $payload = $this->payload();

        $this->assertSame(100000, $this->field($payload, 'E1A', 'E11')['value_cents']);
        $this->assertSame(12345, $this->field($payload, 'E1A', 'E17')['value_cents']);
        $this->assertSame(30000, $this->field($payload, 'E1A', 'E20')['value_cents']);
        $this->assertSame(5000, $this->field($payload, 'E1A', 'E24')['value_cents']);

        $all = [];

        foreach ($payload['sections'] as $section) {
            foreach ($section['fields'] as $field) {
                $all[] = $field['value_cents'];
            }
        }

        $this->assertNotContains(999999, $all);
    }

    /** EUE-045/099: nur WE-Belege zählen im Wareneingang, sonst doppelt 9100. */
    public function test_web_documentation_without_a_we_prefix_does_not_reach_kz_9100(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'expense',
            'kind_type' => 'Wareneinkauf', 'category' => 'Wareneinkauf', 'e1a_code' => '9100', 'business_share' => 100,
            'amount_cents' => 7000, 'business_amount_cents' => 7000, 'receipt_no' => 'RE-9',
        ]);
        // WEB-Zeile zur selben (Nicht-WE) Belegnummer: reine Dokumentation.
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'description' => 'Ware', 'supplier' => 'Lieferant', 'expense_kind' => 'Wareneinkäufe',
            'amount_cents' => 7000, 'business_share' => 100, 'receipt_no' => 'RE-9',
        ]);
        // Ein echter WE-Beleg bleibt im Wareneingang und damit in 9100.
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 6,
            'description' => 'Ware WE', 'supplier' => 'Lieferant', 'expense_kind' => 'Wareneinkäufe',
            'amount_cents' => 2000, 'business_share' => 100, 'receipt_no' => 'WE-2',
        ]);

        $payload = $this->payload();

        $this->assertSame(9000, $this->field($payload, 'E1A', 'E17')['value_cents']);
    }

    /** EUE-100: E1B-Werbungskosten aus dem Anlagenverzeichnis, brand-isoliert. */
    public function test_e1b_asset_codes_are_shown_as_e10_e11_and_the_9530_rest(): void
    {
        $brand = BrandRegistry::currentId();

        $rows = [
            ['E1B 9500 - Werbungskosten Vermietung', 4300],
            ['E1B 9135 - Werbungskosten Vermietung', 1800],
            ['Vermietung Ausgaben', 2300],
        ];

        foreach ($rows as $index => [$category, $cents]) {
            $asset = EaAsset::create([
                'brand' => $brand, 'name' => 'Vermietung '.$index, 'invoice_no' => 'RE-V-'.$index,
                'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000,
                'useful_life_years' => 3, 'business_share' => 100, 'scope' => 'business',
                'method' => 'linear', 'category' => $category,
            ]);
            EaAssetYear::create([
                'brand' => $brand, 'ea_asset_id' => $asset->id, 'year' => 2026, 'scope' => 'business',
                'method' => 'linear', 'depreciation_cents' => $cents, 'book_value_cents' => 100000 - $cents,
                'business_use_cents' => $cents, 'private_use_cents' => 0, 'private_use_percent' => 0,
            ]);
        }

        // Fremde Marke: gleiche Kategorie, darf in keiner E1B-Zeile auftauchen.
        $foreign = EaAsset::create([
            'brand' => self::OTHER_BRAND, 'name' => 'Fremd', 'invoice_no' => 'RE-F-1',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 999999,
            'useful_life_years' => 3, 'business_share' => 100, 'scope' => 'business',
            'method' => 'linear', 'category' => 'E1B 9500 - Werbungskosten Vermietung',
        ]);
        EaAssetYear::create([
            'brand' => self::OTHER_BRAND, 'ea_asset_id' => $foreign->id, 'year' => 2026, 'scope' => 'business',
            'method' => 'linear', 'depreciation_cents' => 999999, 'book_value_cents' => 0,
            'business_use_cents' => 999999, 'private_use_cents' => 0, 'private_use_percent' => 0,
        ]);

        $payload = $this->payload();

        $this->assertSame('9500', $this->field($payload, 'E1B', 'E10')['kz']);
        $this->assertSame(4300, $this->field($payload, 'E1B', 'E10')['value_cents']);
        $this->assertSame('9135', $this->field($payload, 'E1B', 'E11')['kz']);
        $this->assertSame(1800, $this->field($payload, 'E1B', 'E11')['value_cents']);
        $this->assertNull($this->field($payload, 'E1B', 'E12')['value_cents']);
        $this->assertSame('9530', $this->field($payload, 'E1B', 'E15')['kz']);
        $this->assertSame(2300, $this->field($payload, 'E1B', 'E15')['value_cents']);
        $this->assertSame(-8400, $this->field($payload, 'E1B', 'E18')['value_cents']);

        // E18 = E7 - Summe(E10:E15); die E1B-Zeilen bleiben aus dem E1A.
        $werbungskosten = 0;

        foreach (['E10', 'E11', 'E12', 'E13', 'E14', 'E15'] as $cell) {
            $werbungskosten += (int) $this->field($payload, 'E1B', $cell)['value_cents'];
        }

        $this->assertSame(8400, $werbungskosten);
        $this->assertNull($this->field($payload, 'E1A', 'E20')['value_cents']);
        $this->assertNull($this->field($payload, 'E1A', 'E17')['value_cents']);
    }

    /** #196: E1B!C18 trägt die Kennzahl 9414; die Zeilen folgen den Belegzellen. */
    public function test_e1b_result_exposes_kennzahl_9414_and_artifact_labels(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Vermietung', 'category' => 'Vermietung', 'e1a_code' => 'E1B 9460',
            'business_share' => 100, 'amount_cents' => 100000, 'business_amount_cents' => 100000,
        ]);

        $rows = [
            ['E1B 9500 - Werbungskosten Vermietung', 4300],
            ['E1B 9135 - Werbungskosten Vermietung', 1800],
            ['Vermietung Ausgaben', 2300],
        ];

        foreach ($rows as $index => [$category, $cents]) {
            $asset = EaAsset::create([
                'brand' => $brand, 'name' => 'Vermietung '.$index, 'invoice_no' => 'RE-KZ-'.$index,
                'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000,
                'useful_life_years' => 3, 'business_share' => 100, 'scope' => 'business',
                'method' => 'linear', 'category' => $category,
            ]);
            EaAssetYear::create([
                'brand' => $brand, 'ea_asset_id' => $asset->id, 'year' => 2026, 'scope' => 'business',
                'method' => 'linear', 'depreciation_cents' => $cents, 'book_value_cents' => 100000 - $cents,
                'business_use_cents' => $cents, 'private_use_cents' => 0, 'private_use_percent' => 0,
            ]);
        }

        $payload = $this->payload();
        $c18 = $this->field($payload, 'E1B', 'C18');
        $e18 = $this->field($payload, 'E1B', 'E18');

        $this->assertSame('9414', $c18['kz']);
        $this->assertSame('9414.0', $c18['value_text']);
        $this->assertSame('9414', $e18['kz']);
        $this->assertSame(91600, $e18['value_cents']);
        $this->assertSame('Vermietungsergebnis', $e18['label_de']);
        $this->assertSame('Mieteinnahmen', $this->field($payload, 'E1B', 'E7')['label_de']);
        $this->assertSame('Gebäude-AfA', $this->field($payload, 'E1B', 'E10')['label_de']);
        $this->assertSame('Sonstige Kosten', $this->field($payload, 'E1B', 'E15')['label_de']);
        $this->assertSame(4300, $this->field($payload, 'E1B', 'E10')['value_cents']);
        $this->assertSame(1800, $this->field($payload, 'E1B', 'E11')['value_cents']);
        $this->assertSame(2300, $this->field($payload, 'E1B', 'E15')['value_cents']);
        $this->assertSame('e1b.A+AV.9500', $this->field($payload, 'E1B', 'E10')['source']);
        $this->assertSame('e1b.A+AV.9135', $this->field($payload, 'E1B', 'E11')['source']);
        $this->assertSame('1. UMSATZSTEUERVORANMELDUNG', $this->field($payload, 'UST', 'C2')['value_text']);
        $this->assertSame('2. UMSATZSTEUERERKLÄRUNG', $this->field($payload, 'UST', 'AB2')['value_text']);
    }

    /** #138: per API angelegte E1B-Anlagen landen in E10/E11 statt in E1A. */
    public function test_e1b_assets_created_via_api_are_classified_as_e10_and_e11(): void
    {
        $headers = $this->bearer($this->tokenFor());

        foreach ([
            ['E1B 9135 - Werbungskosten Vermietung', 5400, 1800],
            ['E1B 9500 - Werbungskosten Vermietung', 12900, 4300],
        ] as $index => [$category, $cost, $expected]) {
            $created = $this->withHeaders($headers)
                ->postJson('/api/management/ea/assets', [
                    'name' => 'Vermietung API '.$index,
                    'invoice_no' => 'RE-E1B-API-'.$index,
                    'supplier' => 'Lieferant',
                    'purchase_date' => '2026-01-15',
                    'cost_cents' => $cost,
                    'useful_life_years' => 3,
                    'business_share' => 100,
                    'method' => 'linear',
                    'category' => $category,
                ])
                ->assertCreated();

            // #384: das mitgelieferte `invoice_no` wird verworfen (Nummer erst
            // in der Vorbereitung) — die Zeile hängt an der Anlege-ID.
            $assetId = (int) $created->json('asset.id');
            $this->assertNull(EaAsset::findOrFail($assetId)->invoice_no);
            $this->assertSame($expected, (int) EaAssetYear::where('year', 2026)
                ->where('ea_asset_id', $assetId)
                ->value('business_use_cents'));
        }

        $payload = $this->payload();

        $this->assertSame('9135', $this->field($payload, 'E1B', 'E11')['kz']);
        $this->assertSame(1800, $this->field($payload, 'E1B', 'E11')['value_cents']);
        $this->assertSame('9500', $this->field($payload, 'E1B', 'E10')['kz']);
        $this->assertSame(4300, $this->field($payload, 'E1B', 'E10')['value_cents']);
        $this->assertNull($this->field($payload, 'E1A', 'E20')['value_cents']);
    }

    /** #197: die UST-Zellen folgen D5:D14/E20; die Rundung bleibt pro Term. */
    public function test_ust_cells_follow_the_artifact_row_map_and_rounding_order(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 3, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040',
            'business_share' => 100, 'amount_cents' => 7000, 'business_amount_cents' => 7000,
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 4, 'direction' => 'expense',
            'kind_type' => 'Reverse Charge 20 %', 'category' => 'Reverse Charge', 'e1a_code' => '9130',
            'business_share' => 100, 'amount_cents' => 1000, 'business_amount_cents' => 1000,
            'vat_kind' => 'Reverse Charge 20 %',
        ]);

        foreach ([1 => 1, 2 => 20] as $month => $basis) {
            EaEntry::create([
                'brand' => $brand, 'year' => 2026, 'month' => $month, 'direction' => 'expense',
                'kind_type' => 'IG-Erwerb 4,9 %', 'category' => 'IG-Erwerb', 'e1a_code' => '9130',
                'business_share' => 100, 'amount_cents' => $basis, 'business_amount_cents' => $basis,
                'vat_kind' => 'IG-Erwerb 4,9 %',
            ]);
        }

        $payload = $this->payload();

        foreach ([
            ['E5', '000', 7000], ['E6', '016', 7000], ['E7', '057', 200],
            ['E10', '070', 21], ['E11', '072', null], ['E12', '073', null],
            ['E13', '008', null], ['E14', '125', 21], ['E20', null, 200],
        ] as [$cell, $kz, $cents]) {
            $field = $this->field($payload, 'UST', $cell);
            $this->assertSame($kz, $field['kz'], $cell);
            $this->assertSame($cents, $field['value_cents'], $cell);
        }

        // Summe der je Monat abgerundeten 4,9-%-Terme: 0 + 0 = 0, nicht
        // 49/1000 von 21 ct. Die Quartalszeile nutzt dieselbe Zeilennummer.
        $this->assertSame(21, $this->field($payload, 'UST', 'H14')['value_cents']);
    }

    /** RT-12/#148: der Abgleich nutzt A/AV/WEB/FR; bei konsistenten Daten Δ = 0. */
    public function test_reconciliation_uses_all_four_sources_and_reports_no_deviation(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 100000, 'business_amount_cents' => 100000,
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'expense',
            'kind_type' => 'Wareneinkauf', 'category' => 'Wareneinkauf', 'e1a_code' => '9100', 'business_share' => 100,
            'amount_cents' => 5000, 'business_amount_cents' => 5000,
        ]);
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'description' => 'Ware', 'supplier' => 'Lieferant', 'expense_kind' => 'Wareneinkäufe',
            'amount_cents' => 4000, 'business_share' => 100, 'receipt_no' => 'WE-1',
        ]);
        EaTravelTrip::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-1',
            'vehicle' => 'PKW', 'kilometres' => 60, 'passengers' => 0, 'country' => 'AT',
            'days' => 1, 'meals' => 0, 'with_receipts' => false, 'business_share' => 100,
            'e1a_code' => '9160', 'kilometre_cents' => 3000, 'day_cents' => 0,
            'night_cents' => 0, 'total_cents' => 3000, 'business_cents' => 3000,
        ]);
        $asset = EaAsset::create([
            'brand' => $brand, 'name' => 'Kamera', 'invoice_no' => 'RE-1',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-01-15', 'cost_cents' => 100000,
            'useful_life_years' => 3, 'business_share' => 100, 'scope' => 'business', 'method' => 'linear',
        ]);
        EaAssetYear::create([
            'brand' => $brand, 'ea_asset_id' => $asset->id, 'year' => 2026, 'scope' => 'business',
            'method' => 'linear', 'depreciation_cents' => 6000, 'book_value_cents' => 94000,
            'business_use_cents' => 6000, 'private_use_cents' => 0, 'private_use_percent' => 0,
        ]);

        $payload = $this->payload();

        // 100000 A-Einnahme + 5000 A + 4000 WEB + 3000 FR + 6000 AV.
        $this->assertSame(118000, $this->labeled($payload, 'ABGLEICH', 'Summe E1A-Zeilen')['value_cents']);
        $delta = $this->labeled($payload, 'ABGLEICH', 'Abweichung E1A plus E1B zum Journal');
        $this->assertNull($delta['value_cents']);
        $this->assertSame('Keine Abweichung', $delta['value_text']);
    }

    /** RT-13/#149: 9215 erst ab 25 €; darunter „Falscher Betrag" statt Kennzahl. */
    public function test_arbeitsplatzpauschale_requires_the_25_euro_minimum(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $tooLow = $this->withHeaders($headers)->get(self::URL.'?year=2026&e40_cents=1000')
            ->assertOk()->json();
        $this->assertSame(1000, $this->field($tooLow, 'E1A', 'E40')['value_cents']);
        $this->assertNull($this->field($tooLow, 'E1A', 'C40')['value_text']);
        $this->assertSame('Falscher Betrag', $this->field($tooLow, 'E1A', 'D40')['value_text']);

        $minimum = $this->withHeaders($headers)->get(self::URL.'?year=2026&e40_cents=2500')
            ->assertOk()->json();
        $this->assertSame('9215', $this->field($minimum, 'E1A', 'C40')['value_text']);
        $this->assertNull($this->field($minimum, 'E1A', 'D40')['value_text']);

        $small = $this->withHeaders($headers)->get(self::URL.'?year=2026&e40_cents=20000')
            ->assertOk()->json();
        $this->assertSame('9215', $this->field($small, 'E1A', 'C40')['value_text']);
        $this->assertNull($this->field($small, 'E1A', 'D40')['value_text']);

        $large = $this->withHeaders($headers)->get(self::URL.'?year=2026&e40_cents=120001')
            ->assertOk()->json();
        $this->assertNull($this->field($large, 'E1A', 'C40')['value_text']);
        $this->assertSame('Falscher Betrag', $this->field($large, 'E1A', 'D40')['value_text']);
    }

    /** RT-14/#150: E1A!C6 zeigt die gespeicherte ÖNACE-Branchenkennzahl. */
    public function test_e1a_c6_shows_the_saved_branchenkennzahl(): void
    {
        $this->assertNull($this->field($this->payload(), 'E1A', 'C6')['value_text']);

        Setting::create([
            'key' => 'branchenkennzahl',
            'brand' => BrandRegistry::currentId(),
            'value' => '742',
        ]);

        $field = $this->field($this->payload(), 'E1A', 'C6');
        $this->assertSame('742', $field['value_text']);
        $this->assertSame('settings.branchenkennzahl', $field['source']);

        // Altdaten außerhalb 11–990 bleiben leer (die Einstellungen validieren).
        Setting::where('key', 'branchenkennzahl')
            ->where('brand', BrandRegistry::currentId())
            ->update(['value' => '1000']);
        $this->assertNull($this->field($this->payload(), 'E1A', 'C6')['value_text']);
    }

    /** #495: Ü!N5 = K5/M5 über ALLE Stunden, nicht der Jännerwert N12. */
    public function test_n5_is_the_annual_net_per_hour_over_all_logged_hours(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 2, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 100000, 'business_amount_cents' => 100000,
        ]);
        EaHour::create([
            'brand' => $brand, 'year' => 2026, 'month' => 2, 'day' => 10,
            'started_at' => '2026-02-10 09:00:00', 'minutes' => 600, 'description' => 'Arbeit',
        ]);

        $payload = $this->payload();

        // Jänner ist leer: der bisherige Jännerwert wäre null gewesen.
        $this->assertNull($this->field($payload, 'UEBERSICHT', 'J12')['value_cents']);
        $field = $this->field($payload, 'UEBERSICHT', 'N5');
        $this->assertSame('est.annual.net_per_hour_cents', $field['source']);
        $bookedMonthOnly = $field['value_cents'];
        $this->assertNotNull($bookedMonthOnly);

        // M5 zählt über SUMIFS(h_stunden) auch Stunden in Monaten ohne Buchung.
        EaHour::create([
            'brand' => $brand, 'year' => 2026, 'month' => 1, 'day' => 5,
            'started_at' => '2026-01-05 09:00:00', 'minutes' => 600, 'description' => 'Arbeit',
        ]);
        $doubled = $this->field($this->payload(), 'UEBERSICHT', 'N5')['value_cents'];
        $this->assertNotNull($doubled);

        // Gleicher Reingewinn, doppelte Stundenzahl ⇒ halber Stundensatz
        // (doppelte Rundung: ±1 Cent).
        $this->assertLessThanOrEqual(1, abs($doubled - (int) round($bookedMonthOnly / 2)));
    }

    /** #496: Y5 zeigt das ODS-Label; im UV-Modus bleiben nur die UV-Beiträge. */
    public function test_y5_uses_the_ods_label_and_uv_only_keeps_only_accident_insurance(): void
    {
        app(SettingResolver::class)->set('ea_sv_mode', 'uv_only');

        $payload = $this->payload();

        $this->assertSame('Nur Unfallversicherung', $this->field($payload, 'UEBERSICHT', 'Y5')['value_text']);

        foreach (['KV', 'PV', 'SVS'] as $cell) {
            $this->assertNull($this->field($payload, 'UEBERSICHT', $cell)['value_cents'], $cell);
        }

        // Unfallversicherungspauschale 2026: 12,95 € im Monat.
        $this->assertSame(1295, $this->field($payload, 'UEBERSICHT', 'UV')['value_cents']);

        // Jungunternehmer ist im ODS AA5 neben einem GSVG-Modus, kein Y5-Wert.
        app(SettingResolver::class)->set('ea_sv_mode', 'jungunternehmer');
        $this->assertSame('Gewerbetreibende (GSVG)',
            $this->field($this->payload(), 'UEBERSICHT', 'Y5')['value_text']);
    }

    public function test_pauschalen_come_from_request_inputs_and_are_suppressed_by_arbeitszimmer(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $small = $this->withHeaders($headers)->get(self::URL.'?year=2026&e39_cents=20000&e40_cents=20000')
            ->assertOk()->json();
        $this->assertSame(20000, $this->field($small, 'E1A', 'E39')['value_cents']);
        $this->assertSame('9216', $this->field($small, 'E1A', 'C39')['value_text']);
        $this->assertSame('9215', $this->field($small, 'E1A', 'C40')['value_text']);

        $large = $this->withHeaders($headers)->get(self::URL.'?year=2026&e40_cents=50000')
            ->assertOk()->json();
        $this->assertSame('9217', $this->field($large, 'E1A', 'C40')['value_text']);

        $suppressed = $this->withHeaders($headers)->get(self::URL.'?year=2026&e39_cents=20000&e40_cents=50000&arbeitszimmer_cents=1000')
            ->assertOk()->json();
        $this->assertNull($this->field($suppressed, 'E1A', 'E39')['value_cents']);
        $this->assertNull($this->field($suppressed, 'E1A', 'C39')['value_text']);

        $this->assertStringContainsString('noch nicht gespeichert',
            $this->field($small, 'E1A', 'E39')['source']);
    }

    public function test_unsupported_year_and_invalid_cents_are_rejected(): void
    {
        $headers = $this->bearer($this->tokenFor());

        $this->withHeaders($headers)->get(self::URL.'?year=2025')->assertUnprocessable();
        $this->withHeaders($headers)->get(self::URL.'?year=2026&e39_cents=-1')->assertUnprocessable();
        $this->withHeaders($headers)->get('/api/management/ea/pdf/ausfuellhilfe?year=2025')->assertUnprocessable();
    }

    public function test_pdf_contains_sections_deviation_codes_and_foreign_data_is_absent(): void
    {
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 100000000, 'business_amount_cents' => 100000000,
        ]);
        EaEntry::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 999999, 'business_amount_cents' => 999999,
        ]);

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->get('/api/management/ea/pdf/ausfuellhilfe?year=2026');

        $response->assertOk();
        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));
        $this->assertStringContainsString('Ausfuellhilfe-2026.pdf',
            (string) $response->headers->get('Content-Disposition'));
        $bytes = (string) $response->getContent();
        $this->assertStringStartsWith('%PDF', $bytes);
        $text = $this->pdfText($bytes);
        // dompdf codiert Umlaute im Seitenstrom als WinAnsi-Bytes.
        $this->assertStringContainsString('FinanzOnline', $text);
        $this->assertStringContainsString('E1A', $text);
        $this->assertStringContainsString('1.000.000,00', $text);
        $this->assertStringContainsString('D-88', $text);
        $this->assertStringNotContainsString('9.999,99', $text);
    }

    /** @return array<string, mixed> */
    private function payload(): array
    {
        $payload = $this->withHeaders($this->bearer($this->tokenFor()))
            ->get(self::URL.'?year=2026')
            ->assertOk()
            ->json();

        return is_array($payload) ? $payload : [];
    }

    /** @param array<string, mixed> $payload */
    private function field(array $payload, string $sectionId, string $cell): array
    {
        foreach ($payload['sections'] ?? [] as $section) {
            if (($section['id'] ?? null) !== $sectionId) {
                continue;
            }

            foreach ($section['fields'] ?? [] as $field) {
                if (($field['cell'] ?? null) === $cell) {
                    return $field;
                }
            }
        }

        $this->fail(sprintf('Feld %s/%s fehlt.', $sectionId, $cell));
    }

    /**
     * ABGLEICH-Felder tragen keine Zelladresse; sie werden über ihr Label
     * gefunden.
     *
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function labeled(array $payload, string $sectionId, string $label): array
    {
        foreach ($payload['sections'] ?? [] as $section) {
            if (($section['id'] ?? null) !== $sectionId) {
                continue;
            }

            foreach ($section['fields'] ?? [] as $field) {
                if (($field['label_de'] ?? null) === $label) {
                    return $field;
                }
            }
        }

        $this->fail(sprintf('Feld %s/%s fehlt.', $sectionId, $label));
    }

    /** dompdf flate-komprimiert die Seitenströme. */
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
