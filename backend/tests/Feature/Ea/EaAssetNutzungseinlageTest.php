<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use App\Enums\UserRole;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaClosingPreparationService;
use App\Support\BrandRegistry;

/** #34: Anzeige statt Rechner, Kategorievorschlag, Einmal-Wechsel, Privat-AV, Jahresbuchung. */
class EaAssetNutzungseinlageTest extends EaBookkeepingTestCase
{
    public function test_compare_returns_first_year_amounts_and_a_catalogue_category(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))->getJson(
            '/api/management/ea/assets/compare?cost_cents=2000000&useful_life_years=10'
            .'&degressive_rate=3000&acquisition_month=1&business_share=80&name=Firmen-Laptop'
        );

        $response->assertOk();
        $response->assertJsonPath('first_year.linear_cents', 200000);
        $response->assertJsonPath('first_year.degressive_cents', 600000);
        $response->assertJsonPath('first_year.linear_business_cents', 160000);
        $response->assertJsonPath('first_year.degressive_business_cents', 480000);
        $response->assertJsonPath('suggested_category.type', 'Laptop 40% privat');
        $this->assertStringContainsString('9130', (string) $response->json('suggested_category.e1a'));
    }

    public function test_a_private_investment_asset_is_listed_by_the_private_filter(): void
    {
        $token = $this->tokenFor();
        // D-131: ein privates Gut trägt einen Anteil im privaten Band; der
        // Scope wird nicht mehr aus dem alten `is_nutzungseinlage`-Flag geraten.
        $this->createAsset('Privat-Laptop', 'linear', true, 0);
        $this->createAsset('Firmen-Kamera', 'linear', false);

        $all = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $all->assertOk();
        $this->assertCount(2, $all->json('assets'));

        $private = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets?nutzungseinlage=1');
        $private->assertOk();
        $this->assertCount(1, $private->json('assets'));
        $this->assertSame('Privat-Laptop', $private->json('assets.0.name'));
        $this->assertTrue($private->json('assets.0.is_nutzungseinlage'));
    }

    public function test_private_goods_do_not_warn_about_a_missing_withdrawal(): void
    {
        $token = $this->tokenFor();
        // Reines Privatgut: 0 % Betriebsanteil, eigenes Verzeichnis. Es gibt
        // fachlich keine Entnahme, also darf EUE-055 es nicht anmahnen.
        $this->createAsset('Reines Privatgut', 'linear', true, 0);

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $response->assertOk();

        $asset = collect($response->json('assets'))->firstWhere('name', 'Reines Privatgut');
        $this->assertNotNull($asset);
        $this->assertSame('nutzungseinlage', $asset['scope']);
        $this->assertNotContains('EUE-055', array_column($asset['warnings'] ?? [], 'code'));
    }

    public function test_switch_to_linear_is_permanent_and_never_reversible(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Degressives Gut', 'degressive');

        $first = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2027, 'reason' => 'Lineare AfA ist dauerhaft günstiger.'],
        );
        $first->assertOk();
        $this->assertNotNull($first->json('asset.switched_to_linear_at'));
        $this->assertSame('Lineare AfA ist dauerhaft günstiger.', $first->json('asset.switch_reason'));

        $second = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2028, 'reason' => 'Noch einmal wechseln.'],
        );
        $second->assertUnprocessable()
            ->assertJsonPath('error', 'Nur ein degressives Anlagegut kann zur linearen AfA wechseln.');

        // DEG-014: seit #84 gibt es einen Update-Endpunkt. Er darf den
        // vollzogenen Wechsel ebenso wenig zurücknehmen wie dieser Endpunkt.
        $this->withHeaders($this->bearer($token))->putJson('/api/management/ea/assets/'.$asset->id, [
            'name' => 'Degressives Gut',
            'invoice_no' => 'R-Degressives Gut',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => 'degressive',
            'degressive_rate' => 3000,
        ])->assertUnprocessable()
            ->assertJsonPath('error', 'Der Wechsel zur linearen AfA wurde bereits vollzogen. Ein Rückwechsel ist nicht möglich.');

        $this->assertSame('linear', $asset->refresh()->method);
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'switched_to_linear', 'subject_id' => $asset->id]);
    }

    /** #396: das Betriebsgut (80 %) bucht die AfA nur in der Vorbereitung. */
    public function test_depreciation_booking_is_idempotent_and_uses_the_business_amount(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Privatanteil-Gut', 'linear', true, 80);

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);

        $entry = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail();
        $this->assertSame(64000, (int) $entry->business_amount_cents);
        $this->assertSame('9130', (string) $entry->e1a_code);
        $entryId = (int) $entry->id;

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 0);
        $this->assertSame($entryId, (int) EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail()->id);

        // Neben der AfA-Buchung existiert die automatische EUE-055-Entnahme.
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertSame(1, EaAssetYear::forCurrentBrand()->whereNotNull('ea_entry_id')->count());
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'booked_depreciation', 'subject_id' => $asset->id]);
    }

    public function test_switch_after_booking_preserves_booked_years_and_entries(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Gebraucht-Gut', 'degressive');

        // #396: gebucht wird das erste Jahr über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);
        $entryId = (int) EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail()->ea_entry_id;

        $tooEarly = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2026, 'reason' => 'Wechsel im gebuchten Jahr.'],
        );
        $tooEarly->assertUnprocessable()
            ->assertJsonPath('error', 'Das Wechseljahr liegt außerhalb der Nutzungsdauer.');

        $switch = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2027, 'reason' => 'Restbuchwert linear fortführen.'],
        );
        $switch->assertOk();

        $bookedYear = EaAssetYear::forCurrentBrand()->where('year', 2026)->firstOrFail();
        $this->assertSame($entryId, (int) $bookedYear->ea_entry_id);
        $this->assertSame('degressive', $bookedYear->method);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());

        foreach ([2027, 2028] as $year) {
            $row = EaAssetYear::forCurrentBrand()->where('year', $year)->firstOrFail();
            $this->assertSame('linear', $row->method);
            $this->assertNull($row->ea_entry_id);
        }

        // #396: der manuelle Endpunkt bleibt auch nach dem Wechsel für
        // Betriebsgüter geschlossen; die gebuchte Zeile bleibt unverändert.
        $again = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $again->assertUnprocessable();
        $this->assertStringContainsString('Abschlussvorbereitung', (string) $again->json('error'));
        $this->assertSame($entryId, (int) EaAssetYear::forCurrentBrand()->where('year', 2026)->firstOrFail()->ea_entry_id);
    }

    /** #464 redo HIGH1: booked-switch after a July purchase spreads over calendar years incl. stub. */
    public function test_switch_after_booking_a_july_purchase_spreads_over_calendar_years_including_the_stub(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Juli-Wechsel-Gut', 'degressive', false, 100, '2026-07-15');

        // July degressive year 1: half of 30 % of 240000 = 36000; book 204000.
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);

        $booked = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $this->assertSame(36000, (int) $booked->depreciation_cents);
        $this->assertSame(204000, (int) $booked->book_value_cents);
        $entryId = (int) $booked->ea_entry_id;

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2027, 'reason' => 'Restbuchwert linear über Kalenderjahre.'],
        )->assertOk();

        // Calendar remainder: 204000 over 3 years (2027, 2028, stub 2029) —
        // no 102000/101999 balloon across the nominal years 2027/2028.
        $expected = [
            2027 => [68000, 136000],
            2028 => [68000, 68000],
            2029 => [67999, 1],
        ];
        foreach ($expected as $year => [$depreciation, $bookValue]) {
            $row = EaAssetYear::forCurrentBrand()
                ->where('ea_asset_id', $asset->id)->where('year', $year)->firstOrFail();
            $this->assertSame('linear', $row->method);
            $this->assertSame($depreciation, (int) $row->depreciation_cents);
            $this->assertSame($bookValue, (int) $row->book_value_cents);
        }

        $bookedAfter = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $this->assertSame($entryId, (int) $bookedAfter->ea_entry_id);
        $this->assertSame('degressive', $bookedAfter->method);
    }

    /** #464 redo HIGH1: switch AT the nominal last year must leave a stub row, not one balloon. */
    public function test_switch_at_the_nominal_last_year_after_july_booking_keeps_the_stub_row(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Juli-Letztjahr-Gut', 'degressive', false, 100, '2026-07-15');

        foreach ([2026, 2027] as $year) {
            $this->withHeaders($this->bearer($token))->postJson(
                '/api/management/ea/closing-preparation',
                ['year' => $year],
            )->assertOk()->assertJsonPath('prepared.afa', 1);
        }
        // 2026: half of 30 % = 36000 (book 204000); 2027: 30 % = 61200 (book 142800).
        $row2027 = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2027)->firstOrFail();
        $this->assertSame(61200, (int) $row2027->depreciation_cents);
        $this->assertSame(142800, (int) $row2027->book_value_cents);

        // Switch in 2028 = nominal year 3 (last useful-life year). Calendar
        // remainder is 2 years: 2028 + stub 2029, no 142799 balloon in 2028.
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2028, 'reason' => 'Rest linear über Kalenderjahre.'],
        )->assertOk();

        $row2028 = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2028)->firstOrFail();
        $this->assertSame('linear', $row2028->method);
        $this->assertSame(71400, (int) $row2028->depreciation_cents);
        $this->assertSame(71400, (int) $row2028->book_value_cents);

        $stub = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2029)->firstOrFail();
        $this->assertSame('linear', $stub->method);
        $this->assertSame(71399, (int) $stub->depreciation_cents);
        $this->assertSame(1, (int) $stub->book_value_cents);
    }

    public function test_booking_rejects_a_rule_only_year(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Gut', 'linear');

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2025],
        )->assertUnprocessable()
            ->assertJsonPath('error', 'Buchungsjahre ab 2026; 2025 wird nicht als Buchungsjahr akzeptiert.');
    }

    /**
     * D-93: die Abschreibungsmethode ist der einzige Unterschied. Ein
     * privates Gut bleibt linear (inklusive Beleg der Nutzungseinlage), ein Betriebsgut
     * gleicher Daten behält den degressiven Plan.
     */
    public function test_a_private_asset_is_always_linear_even_with_a_degressive_request(): void
    {
        $purchaseDate = '2026-07-15';
        $this->tokenFor();

        // Die API lehnt `degressive` bei einem Betriebsanteil unter 50 % vor
        // dem Plan ab; der Plan selbst ist die einzige Regelquelle für D-93
        // und wird hier direkt über den gemeinsamen Anlagepfad geschrieben.
        $private = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Privat-Degressiv',
            'invoice_no' => 'R-Privat-Degressiv',
            'supplier' => 'Lieferant',
            'purchase_date' => $purchaseDate,
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'scope' => 'nutzungseinlage',
            'method' => DepreciationCalculator::METHOD_DEGRESSIVE,
            'degressive_rate' => 3000,
        ]);
        app(EaAssetCreationService::class)->writePlan(
            $private,
            new DepreciationCalculator(new RuleValues),
            7,
        );

        $business = $this->createAsset('Betrieb-Degressiv', 'degressive', false, 100, $purchaseDate);

        $this->assertSame('nutzungseinlage', $private->scope);
        $this->assertSame('business', $business->scope);

        // 240000 ct / 3 Jahre / 30 %, Julikauf: die Jahresrate bleibt 80000 ct
        // (im ersten Jahr 40000 ct), der Beleg der Nutzungseinlage ist 30 % davon. Die
        // kumulierten Belege der Nutzungseinlage brauchen 11 Jahre bis 240000 ct; das letzte
        // Jahr ist gekappt und endet bei 0 ct. Das degressive Betriebsgut
        // schreibt im dritten Jahr keinen Rest-Balloon mehr (#464); sein
        // Endlauf läuft über die Nutzungsdauer hinaus weiter.
        $linear = [40000, ...array_fill(0, 9, 80000), 39999];
        $nutzungseinlageBelege = [12000, ...array_fill(0, 9, 24000), 12000];
        $degressive = [36000, 61200, 42840];

        foreach ($linear as $index => $expected) {
            $year = 2026 + $index;

            $privateYear = EaAssetYear::forCurrentBrand()
                ->where('ea_asset_id', $private->id)
                ->where('year', $year)
                ->firstOrFail();
            $this->assertSame('linear', $privateYear->method);
            $this->assertSame($expected, (int) $privateYear->depreciation_cents);
            $this->assertSame($expected, (int) $privateYear->theoretical_depreciation_cents);
            $this->assertSame(30, (int) $privateYear->usage_percent);
            $this->assertSame($nutzungseinlageBelege[$index], (int) $privateYear->nutzungseinlage_beleg_cents);
            // #384: auch die Folgejahre bleiben bis zur Vorbereitung unnummeriert.
            $this->assertNull($privateYear->nutzungseinlage_beleg_no);
        }
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepare(2026)['ne']);
        $this->assertSame('NE-2026-001', EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $private->id)->where('year', 2026)->firstOrFail()->nutzungseinlage_beleg_no);
        $this->assertSame(11, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $private->id)->count());
        $this->assertSame(0, (int) EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $private->id)->where('year', 2036)->firstOrFail()->book_value_cents);
        $this->assertSame(0, EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $private->id)->where('year', 2037)->count());

        foreach ($degressive as $index => $expected) {
            $year = 2026 + $index;

            $businessYear = EaAssetYear::forCurrentBrand()
                ->where('ea_asset_id', $business->id)
                ->where('year', $year)
                ->firstOrFail();
            $this->assertSame('degressive', $businessYear->method);
            $this->assertSame($expected, (int) $businessYear->depreciation_cents);
            $this->assertNull($businessYear->nutzungseinlage_beleg_no);
        }
    }

    /**
     * D-130/#464: dasselbe Gut mit Julikauf — die Nutzungseinlage läuft über die
     * Nutzungsdauer hinaus bis zum kumulierten Beleg der Nutzungseinlage; das
     * lineare Betriebsgut erhält sein eigenes Schluss-Halbjahr statt des
     * Balloons im letzten nominalen Nutzungsjahr.
     */
    public function test_only_the_nutzungseinlage_runs_past_the_useful_life(): void
    {
        $this->tokenFor();
        $business = $this->createAsset('AV-Gut', 'linear', false, 100, '2026-07-15');
        $private = $this->createAsset('Einlage-Gut', 'linear', true, 30, '2026-07-15');

        $businessYears = $business->years()->orderBy('year')->get()
            ->pluck('depreciation_cents')->map(static fn (mixed $cents): int => (int) $cents)->all();
        $privateYears = $private->years()->orderBy('year')->get()
            ->pluck('depreciation_cents')->map(static fn (mixed $cents): int => (int) $cents)->all();

        $this->assertSame([40000, 80000, 80000, 39999], $businessYears);
        $this->assertSame([200000, 120000, 40000, 1], $business->years()->orderBy('year')->get()
            ->pluck('book_value_cents')->map(static fn (mixed $cents): int => (int) $cents)->all());
        $this->assertSame([40000, ...array_fill(0, 9, 80000), 39999], $privateYears);
        $this->assertSame(range(2026, 2036), $private->years()->orderBy('year')->get()
            ->pluck('year')->map(static fn (mixed $year): int => (int) $year)->all());
        $this->assertSame(240000, (int) $private->years()->sum('nutzungseinlage_beleg_cents'));
        $this->assertSame(0, (int) $private->years()->reorder()->orderByDesc('year')->first()->book_value_cents);
    }

    /** D-130: ohne Betriebsanteil bleibt der alte endliche Festplan erhalten. */
    public function test_a_zero_share_keeps_the_finite_plan_without_nutzungseinlage_beleg(): void
    {
        $this->tokenFor();
        $asset = $this->createAsset('Null-Anteil', 'linear', true, 0, '2026-07-15');
        $years = $asset->years()->orderBy('year')->get();

        $this->assertSame([40000, 80000, 80000, 39999], $years->pluck('depreciation_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());
        $this->assertSame([200000, 120000, 40000, 1], $years->pluck('book_value_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());
        $this->assertSame([0, 0, 0, 0], $years->pluck('nutzungseinlage_beleg_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());
    }

    /**
     * D-111/D-113: eine eigene AfA-Kategorie (z. B. „Kamera") muss als
     * Anlagenkategorie akzeptiert werden; sonst bleibt ihre gepflegte
     * Vorgabe-Nutzungsdauer für Anlagegüter wirkungslos.
     */
    public function test_a_custom_afa_category_is_accepted_for_an_asset(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);
        $headers = $this->bearer($token);

        $this->withHeaders($headers)->putJson('/api/management/ea/kinds', [
            'expense' => [
                ['type' => 'Kamera', 'e1a' => '9130 - Anlagegüter', 'share_percent' => null, 'default_life_years' => 7],
            ],
            'income' => [
                ['type' => 'Workshop', 'e1a' => null, 'share_percent' => null],
            ],
        ])->assertOk();

        $response = $this->withHeaders($headers)->postJson('/api/management/ea/assets', [
            'name' => 'Kamera-Body',
            'invoice_no' => 'R-Kamera',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 7,
            'business_share' => 100,
            'method' => 'linear',
            'category' => 'Kamera',
        ]);
        $response->assertCreated();
        $response->assertJsonPath('asset.category', 'Kamera');

        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
        $this->assertSame('Kamera', $asset->category);
        $warnings = $response->json('asset.warnings');
        $this->assertIsArray($warnings);
        $this->assertNotContains('EUE-053', array_column($warnings, 'code'));
    }

    /**
     * Fail closed: 891 ct / 99 Jahre / 5 % ergibt einen vollen Jahres-AfA von
     * 9 ct und einen darauf gerundeten Beleg der Nutzungseinlage von 0 ct —
     * der Verbrauchsplan wäre leer. Das Gut wird mit deutscher 422
     * abgewiesen und nicht gespeichert; bei 0 % bleibt der endliche Plan.
     */
    public function test_creating_a_nutzungseinlage_without_an_annual_beleg_is_rejected(): void
    {
        $token = $this->tokenFor();
        $payload = [
            'name' => 'Kleinstbeleg',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 891,
            'useful_life_years' => 99,
            'business_share' => 5,
            'method' => 'linear',
        ];

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $payload);
        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Für diese Nutzungseinlage ergibt sich kein jährlicher Beleg der Nutzungseinlage. Bitte Anschaffungskosten, Nutzungsdauer oder Betriebsanteil anpassen.');
        $this->assertStringNotContainsString('891', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_assets', 0);
        $this->assertDatabaseCount('ea_asset_years', 0);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            ...$payload,
            'name' => 'Nullanteil',
            'business_share' => 0,
        ])->assertCreated();
        $this->assertDatabaseCount('ea_assets', 1);
        $this->assertGreaterThan(0, EaAssetYear::query()->count());
    }

    /** Fail closed auch beim Ändern: der bisherige Stamm und Plan bleiben unverändert. */
    public function test_updating_a_nutzungseinlage_without_an_annual_beleg_is_rejected(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Anpassbar',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'method' => 'linear',
        ])->assertCreated()->json('asset');

        $asset = EaAsset::forCurrentBrand()->findOrFail($created['id']);
        $yearCount = $asset->years()->count();
        $this->assertGreaterThan(0, $yearCount);

        $this->withHeaders($this->bearer($token))->putJson('/api/management/ea/assets/'.$asset->id, [
            'name' => 'Anpassbar',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 891,
            'useful_life_years' => 99,
            'business_share' => 5,
            'method' => 'linear',
        ])->assertUnprocessable()
            ->assertJsonPath('message', 'Für diese Nutzungseinlage ergibt sich kein jährlicher Beleg der Nutzungseinlage. Bitte Anschaffungskosten, Nutzungsdauer oder Betriebsanteil anpassen.');

        $asset->refresh();
        $this->assertSame(240000, (int) $asset->cost_cents);
        $this->assertSame(3, (int) $asset->useful_life_years);
        $this->assertSame(30, (int) $asset->business_share);
        $this->assertSame($yearCount, $asset->years()->count());
    }

    private function createAsset(
        string $name,
        string $method,
        bool $private = false,
        int $share = 100,
        string $purchaseDate = '2026-01-15',
    ): EaAsset {
        $payload = [
            'name' => $name,
            'invoice_no' => 'R-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => $purchaseDate,
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'method' => $method,
            'is_nutzungseinlage' => $private,
        ];

        if ($method === 'degressive') {
            $payload['degressive_rate'] = 3000;
        }

        $response = $this->withHeaders($this->bearer($this->tokenFor()))->postJson('/api/management/ea/assets', $payload);
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail($response->json('asset.id'));
    }
}
