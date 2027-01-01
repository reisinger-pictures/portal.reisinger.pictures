<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;

/**
 * #113: read-only Vorschau einer Anteilsänderung je Anlagegut.
 *
 * Der Endpunkt liefert Cent-genaue AfA- und Gewinnwerte, schreibt nichts und
 * lehnt ab, was der Schreibpfad ebenfalls nicht ändern würde (fremde Marke,
 * unbekannte ID, gebuchtes Jahr, Gruppenmitglied, fehlende AfA-Zeile,
 * Anteil außerhalb des Verzeichnisses). Die Gewinnregel ist dieselbe wie in
 * der Jahresübersicht.
 */
class EaAssetShareSimulationApiTest extends EaBookkeepingTestCase
{
    private const URL = '/api/management/ea/assets/share-simulation';

    public function test_the_simulation_requires_authentication(): void
    {
        $this->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => 1, 'business_share' => 55]],
        ])->assertUnauthorized();
    }

    public function test_it_projects_afa_and_profit_cent_exact_without_writing(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->createEntry($brand, 'income', 200000);
        $this->createEntry($brand, 'expense', 10000);

        // 12345 Cent bei 30 % betrieblich → betrieblich 3703 (dieselbe
        // Rechnung wie der Schreibpfad); bei 50 % → 6172 (D-130).
        $business = $this->createAssetWithYear($brand, 'Kamera', 100, 20000);
        $private = $this->createAssetWithYear($brand, 'Notebook', 30, 12345);

        $currentNotebookUse = self::businessUseFor(12345, 30);
        $simulatedNotebookUse = self::businessUseFor(12345, 50);
        $currentAfa = 20000 + $currentNotebookUse;
        $simulatedAfa = self::businessUseFor(20000, 55) + $simulatedNotebookUse;
        // 100 → 55 legt zusätzlich die Entnahme über 45 % der Kosten an.
        $entnahmeCents = Share::apply(240000, 45);
        $currentProfit = 200000 - 10000 - $currentAfa;
        $simulatedProfit = 200000 - 10000 - $simulatedAfa + $entnahmeCents;

        $entriesBefore = EaEntry::query()->count();
        $auditBefore = EaAuditLog::query()->count();

        $response = $this->withHeaders($this->bearer($token))->postJson(self::URL, [
            'year' => 2026,
            'changes' => [
                ['id' => $business->id, 'business_share' => 55],
                ['id' => $private->id, 'business_share' => 50],
            ],
        ]);

        $response->assertOk()
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('current_afa_cents', $currentAfa)
            ->assertJsonPath('simulated_afa_cents', $simulatedAfa)
            ->assertJsonPath('current_profit_cents', $currentProfit)
            ->assertJsonPath('simulated_profit_cents', $simulatedProfit)
            ->assertJsonPath('profit_delta_cents', $simulatedProfit - $currentProfit)
            ->assertJsonPath('entnahme_delta_cents', $entnahmeCents)
            ->assertJsonPath('assets.0.id', $business->id)
            ->assertJsonPath('assets.0.current_business_share', 100)
            ->assertJsonPath('assets.0.simulated_business_share', 55)
            ->assertJsonPath('assets.0.current_business_use_cents', 20000)
            ->assertJsonPath('assets.0.simulated_business_use_cents', 11000)
            ->assertJsonPath('assets.0.afa_delta_cents', -9000)
            ->assertJsonPath('assets.0.current_entnahme_cents', 0)
            ->assertJsonPath('assets.0.simulated_entnahme_cents', $entnahmeCents)
            ->assertJsonPath('assets.0.entnahme_year', 2026)
            ->assertJsonPath('assets.1.id', $private->id)
            ->assertJsonPath('assets.1.current_business_share', 30)
            ->assertJsonPath('assets.1.simulated_business_share', 50)
            ->assertJsonPath('assets.1.current_business_use_cents', $currentNotebookUse)
            ->assertJsonPath('assets.1.simulated_business_use_cents', $simulatedNotebookUse)
            ->assertJsonPath('assets.1.afa_delta_cents', $simulatedNotebookUse - $currentNotebookUse)
            ->assertJsonPath('assets.1.simulated_entnahme_cents', 0);

        // Cent-exakt und ganzzahlig: 6172,5 Cent werden kaufmännisch zu 6173
        // Privatanteil, also bleiben 6172 betrieblich.
        $this->assertSame(3703, $currentNotebookUse);
        $this->assertSame(6172, $simulatedNotebookUse);
        $this->assertSame($entnahmeCents + 6531, $simulatedProfit - $currentProfit);

        // Kein Schreibzugriff: weder Journal noch Audit noch die Anlage selbst.
        $this->assertSame($entriesBefore, EaEntry::query()->count());
        $this->assertSame($auditBefore, EaAuditLog::query()->count());
        $this->assertSame(100, (int) $business->refresh()->business_share);
        $this->assertSame(30, (int) $private->refresh()->business_share);
        $this->assertSame(20000, (int) $this->yearRow($business)->business_use_cents);
        $this->assertSame($currentNotebookUse, (int) $this->yearRow($private)->business_use_cents);
    }

    public function test_a_share_change_from_fifty_five_to_one_hundred_removes_the_entnahme(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'income', 200000);

        $asset = $this->createAssetWithYear($brand, 'Gemischtes Gut', 55, 12345);
        $entnahmeCents = Share::apply(240000, 45);
        $this->createEntnahme($asset, 2026, 1, $entnahmeCents);

        $currentAfa = self::businessUseFor(12345, 55);
        $simulatedAfa = 12345;
        $currentProfit = 200000 - $currentAfa + $entnahmeCents;
        $simulatedProfit = 200000 - $simulatedAfa;

        $entriesBefore = EaEntry::query()->count();
        $auditBefore = EaAuditLog::query()->count();

        $response = $this->withHeaders($this->bearer($token))->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 100]],
        ]);

        $response->assertOk()
            ->assertJsonPath('current_afa_cents', $currentAfa)
            ->assertJsonPath('simulated_afa_cents', $simulatedAfa)
            ->assertJsonPath('current_profit_cents', $currentProfit)
            ->assertJsonPath('simulated_profit_cents', $simulatedProfit)
            ->assertJsonPath('profit_delta_cents', $simulatedProfit - $currentProfit)
            ->assertJsonPath('entnahme_delta_cents', -$entnahmeCents)
            ->assertJsonPath('assets.0.current_entnahme_cents', $entnahmeCents)
            ->assertJsonPath('assets.0.simulated_entnahme_cents', 0);

        $this->assertSame($entriesBefore, EaEntry::query()->count());
        $this->assertSame($auditBefore, EaAuditLog::query()->count());
        $this->assertSame(55, (int) $asset->refresh()->business_share);
        $this->assertSame($entnahmeCents, (int) $this->entnahmeEntry($asset)->amount_cents);
    }

    public function test_the_projection_uses_the_write_path_rounding(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        // 12345 × 45 % = 5555,25 Cent: der Schreibpfad rundet den PRIVATANTEIL
        // auf 5555 und zieht ihn ab, also bleiben 6790 betrieblich — nicht 6791.
        $asset = $this->createAssetWithYear($brand, 'Rundung', 100, 12345);

        $response = $this->withHeaders($this->bearer($token))->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 55]],
        ]);

        $response->assertOk()
            ->assertJsonPath('assets.0.simulated_business_use_cents', 6790)
            ->assertJsonPath('assets.0.afa_delta_cents', 6790 - 12345);
    }

    /**
     * D-136: die Vorschau ist strikt lesend und bleibt auch in signierten
     * Monaten verfügbar. Das Übernehmen der Anteile markiert den Monat über
     * den zentralen Guard dirty; die Simulation selbst schreibt nichts.
     */
    public function test_a_signed_entnahme_month_does_not_block_the_simulation(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);

        // 100 → 55 würde die Entnahme im Kaufmonat anlegen.
        $target = $this->createAssetWithYear($brand, 'Kaufmonat', 100, 20000);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 1,
            'provider' => 'TestSign', 'status' => 'signed',
        ]);

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $target->id, 'business_share' => 55]],
        ])->assertOk()
            ->assertJsonPath('assets.0.simulated_business_use_cents', self::businessUseFor(20000, 55));

        // 55 → 100 würde die vorhandene Entnahme in einem signierten Monat
        // ersetzen; auch dieser Fall bleibt nur eine Vorschau.
        $existing = $this->createAssetWithYear($brand, 'Bestehende Entnahme', 55, 20000);
        $this->createEntnahme($existing, 2026, 3, Share::apply(240000, 45));
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 3,
            'provider' => 'TestSign', 'status' => 'signed',
        ]);

        $entriesBefore = EaEntry::query()->count();
        $auditBefore = EaAuditLog::query()->count();

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $existing->id, 'business_share' => 100]],
        ])->assertOk()
            ->assertJsonPath('assets.0.simulated_business_use_cents', 20000);

        $this->assertSame($entriesBefore, EaEntry::query()->count());
        $this->assertSame($auditBefore, EaAuditLog::query()->count());
        $this->assertSame(Share::apply(240000, 45), (int) $this->entnahmeEntry($existing)->amount_cents);
        $this->assertSame(100, (int) $target->refresh()->business_share);
        $this->assertSame(55, (int) $existing->refresh()->business_share);
    }

    public function test_a_closed_purchase_month_does_not_block_the_simulation(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);

        // Der PUT prüft den Anschaffungsmonat für JEDES Gut. Ein abgeschlossener
        // Monat ist seit D-136 kein Hindernis mehr — auch nicht für das private
        // Verzeichnis, das keine Entnahme bucht.
        $private = $this->createAssetWithYear($brand, 'Privat ohne Entnahme', 30, 12000);
        $this->signedMonthlyPdf(2026, 1);
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 1,
            'status' => 'closed', 'closed_at' => now(),
        ]);

        // 95 → 100 legt keine Entnahme an (100 % betrieblich), der Monat ist
        // trotzdem Teil des Schreibziels.
        $single = $this->createAssetWithYear($brand, 'Fast voll betrieblich', 95, 20000);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 1,
            'provider' => 'TestSign', 'status' => 'signed',
        ]);

        $entriesBefore = EaEntry::query()->count();
        $auditBefore = EaAuditLog::query()->count();

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $private->id, 'business_share' => 45]],
        ])->assertOk()
            ->assertJsonPath('assets.0.simulated_business_use_cents', self::businessUseFor(12000, 45));

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $single->id, 'business_share' => 100]],
        ])->assertOk()
            ->assertJsonPath('assets.0.simulated_business_use_cents', 20000);

        $this->assertSame($entriesBefore, EaEntry::query()->count());
        $this->assertSame($auditBefore, EaAuditLog::query()->count());
        $this->assertSame(30, (int) $private->refresh()->business_share);
        $this->assertSame(95, (int) $single->refresh()->business_share);
        // Die Simulation ist von der Dirty-Markierung ausgenommen.
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    public function test_the_simulation_uses_the_same_profit_rule_as_the_summary(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        // EUE-115: im gsVG-Modus wird die gebuchte 9225-Ausgabe aus dem
        // Gewinn herausgerechnet — für Übersicht und Vorschau gleichermaßen.
        app(SettingResolver::class)->set('ea_sv_mode', 'gsvg');

        $this->createEntry($brand, 'income', 200000);
        $this->createEntry($brand, 'expense', 10000, '9225');
        $asset = $this->createAssetWithYear($brand, 'Kamera', 100, 20000);

        $summary = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/summary?year=2026');
        $summary->assertOk()
            ->assertJsonPath('afa_cents', 20000)
            ->assertJsonPath('profit_cents', 180000);

        $simulation = $this->withHeaders($this->bearer($token))->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 55]],
        ]);

        $simulation->assertOk()
            ->assertJsonPath('current_afa_cents', 20000)
            ->assertJsonPath('current_profit_cents', 180000)
            ->assertJsonPath('simulated_afa_cents', 11000)
            // 200000 − 0 − 11000 AfA + 108000 Entnahme.
            ->assertJsonPath('simulated_profit_cents', 297000)
            ->assertJsonPath('profit_delta_cents', 117000);
    }

    public function test_shares_stay_inside_the_directory_of_the_asset(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $private = $this->createAssetWithYear($brand, 'Privat', 30, 12000);
        $business = $this->createAssetWithYear($brand, 'Betrieb', 100, 20000);
        $headers = $this->bearer($token);

        // Private Güter: 0–50 % in 5-%-Schritten (D-130).
        foreach ([55, 60] as $share) {
            $this->withHeaders($headers)->postJson(self::URL, [
                'year' => 2026,
                'changes' => [['id' => $private->id, 'business_share' => $share]],
            ])->assertUnprocessable()->assertJsonValidationErrors('changes.0.business_share');
        }

        foreach ([0, 50] as $share) {
            $this->withHeaders($headers)->postJson(self::URL, [
                'year' => 2026,
                'changes' => [['id' => $private->id, 'business_share' => $share]],
            ])->assertOk();
        }

        // Betriebliche Güter: 50–100 % in 5-%-Schritten (D-131/#289).
        foreach ([0] as $share) {
            $this->withHeaders($headers)->postJson(self::URL, [
                'year' => 2026,
                'changes' => [['id' => $business->id, 'business_share' => $share]],
            ])->assertUnprocessable()->assertJsonValidationErrors('changes.0.business_share');
        }

        foreach ([50, 55, 100] as $share) {
            $this->withHeaders($headers)->postJson(self::URL, [
                'year' => 2026,
                'changes' => [['id' => $business->id, 'business_share' => $share]],
            ])->assertOk();
        }

        // 5-%-Schritte und die globale Spanne gelten unverändert.
        foreach ([47, 105] as $share) {
            $this->withHeaders($headers)->postJson(self::URL, [
                'year' => 2026,
                'changes' => [['id' => $business->id, 'business_share' => $share]],
            ])->assertUnprocessable()->assertJsonValidationErrors('changes.0.business_share');
        }
    }

    public function test_a_foreign_or_unknown_asset_is_rejected_without_leaking_values(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $foreign = $this->createAssetWithYear(self::OTHER_BRAND, 'Fremdes Gut', 100, 7777777);
        $headers = $this->bearer($token);

        $response = $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $foreign->id, 'business_share' => 55]],
        ]);

        $response->assertUnprocessable()->assertJsonValidationErrors('changes');
        $this->assertStringNotContainsString('Fremdes Gut', (string) json_encode($response->json()));
        $this->assertStringNotContainsString('7777777', (string) json_encode($response->json()));

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => 999999, 'business_share' => 55]],
        ])->assertUnprocessable()->assertJsonValidationErrors('changes');

        // Die fremde Jahreszeile bleibt unberührt.
        $this->assertSame(7777777, (int) $this->yearRow($foreign)->business_use_cents);
    }

    public function test_a_booked_year_cannot_be_simulated_and_stays_unchanged(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'income', 200000);
        $bookedEntry = EaEntry::forCurrentBrand()->firstOrFail();

        $asset = $this->createAssetWithYear($brand, 'Gebuchtes Gut', 100, 20000, [], [
            'status' => 'booked',
            'ea_entry_id' => $bookedEntry->id,
        ]);

        $headers = $this->bearer($token);
        $summaryBefore = $this->withHeaders($headers)->getJson('/api/management/ea/summary?year=2026');
        $summaryBefore->assertOk()->assertJsonPath('afa_cents', 20000);
        $entriesBefore = EaEntry::query()->count();
        $auditBefore = EaAuditLog::query()->count();

        $response = $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 55]],
        ]);

        $response->assertUnprocessable()->assertJsonValidationErrors('changes.0.id');
        $this->assertSame(20000, (int) $this->yearRow($asset)->business_use_cents);
        $this->assertSame('booked', $this->yearRow($asset)->status);
        $this->assertSame($entriesBefore, EaEntry::query()->count());
        $this->assertSame($auditBefore, EaAuditLog::query()->count());

        $this->withHeaders($headers)->getJson('/api/management/ea/summary?year=2026')
            ->assertOk()
            ->assertJsonPath('afa_cents', 20000)
            ->assertJsonPath('profit_cents', 180000);
    }

    public function test_a_group_member_or_a_year_without_a_plan_is_rejected(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);

        $group = EaAssetGroup::create(['brand' => $brand, 'name' => 'Gruppe', 'business_share' => 100]);
        $member = $this->createAssetWithYear($brand, 'Mitglied', 100, 20000, [
            'ea_asset_group_id' => $group->id,
        ]);
        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $member->id, 'business_share' => 55]],
        ])->assertUnprocessable()->assertJsonValidationErrors('changes.0.id');

        $withoutPlan = EaAsset::create([
            'brand' => $brand,
            'name' => 'Ohne Plan',
            'invoice_no' => 'NO-PLAN-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2020-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 2,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ]);
        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $withoutPlan->id, 'business_share' => 55]],
        ])->assertUnprocessable()->assertJsonValidationErrors('changes.0.id');
    }

    /**
     * #372: die automatische Nutzungseinlage wird als eigener Betrag
     * ausgewiesen. Sie nutzt dieselbe Cent-Rechnung wie der Schreibpfad,
     * bleibt aber außerhalb der AfA-Summen und der Gewinnregel.
     */
    public function test_the_nutzungseinlage_effect_is_reported_separately_from_afa(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);
        $entriesBefore = EaEntry::query()->count();
        $auditBefore = EaAuditLog::query()->count();

        $private = $this->createAssetWithYear($brand, 'NE-Vorschau', 30, 12345, [], [
            'nutzungseinlage_beleg_no' => 'NE-2026-001',
        ]);
        $business = $this->createAssetWithYear($brand, 'AV-Vorschau', 100, 20000);

        $currentPrivateUse = self::businessUseFor(12345, 30);
        $simulatedPrivateUse = self::businessUseFor(12345, 50);
        // Der Schreibpfad legt den Anteil direkt auf die theoretische AfA
        // (hier 12345 ct): 3704 ct statt der 3703 ct der AfA-Zeile.
        $currentNutzungseinlage = Share::apply(12345, 30);
        $simulatedNutzungseinlage = Share::apply(12345, 50);

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [
                ['id' => $private->id, 'business_share' => 50],
                ['id' => $business->id, 'business_share' => 100],
            ],
        ])->assertOk()
            ->assertJsonPath('current_afa_cents', $currentPrivateUse + 20000)
            ->assertJsonPath('simulated_afa_cents', $simulatedPrivateUse + 20000)
            ->assertJsonPath('current_profit_cents', -($currentPrivateUse + 20000))
            ->assertJsonPath('simulated_profit_cents', -($simulatedPrivateUse + 20000))
            // Nutzungseinlage: eigene Felder, 31.12. und der vorhandene Beleg.
            ->assertJsonPath('assets.0.nutzungseinlage_cents', $simulatedNutzungseinlage)
            ->assertJsonPath('assets.0.nutzungseinlage_previous_cents', $currentNutzungseinlage)
            ->assertJsonPath('assets.0.nutzungseinlage_delta_cents', $simulatedNutzungseinlage - $currentNutzungseinlage)
            ->assertJsonPath('assets.0.booking_month', 12)
            ->assertJsonPath('assets.0.nutzungseinlage_beleg_no', 'NE-2026-001')
            // Ein betriebliches Gut erzeugt keine Nutzungseinlage.
            ->assertJsonPath('assets.1.nutzungseinlage_cents', 0)
            ->assertJsonPath('assets.1.nutzungseinlage_previous_cents', 0)
            ->assertJsonPath('assets.1.nutzungseinlage_delta_cents', 0)
            ->assertJsonPath('assets.1.booking_month', 12)
            ->assertJsonPath('assets.1.nutzungseinlage_beleg_no', null);

        $this->assertSame(3703, $currentPrivateUse);
        $this->assertSame(6172, $simulatedPrivateUse);
        // 1-Cent-Fall: AfA 3703/6172, Buchung und Vorschau 3704/6173.
        $this->assertSame(3704, $currentNutzungseinlage);
        $this->assertSame(6173, $simulatedNutzungseinlage);
        $this->assertSame($entriesBefore, EaEntry::query()->count());
        $this->assertSame($auditBefore, EaAuditLog::query()->count());
    }

    /**
     * #372: die Vorschau liest den gespeicherten Belegbetrag und rechnet den
     * künftigen Betrag aus der theoretischen AfA — genau wie der Schreibpfad.
     */
    public function test_the_nutzungseinlage_preview_uses_the_stored_beleg_and_theoretical_depreciation(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);

        // AfA-Zeile 12345 ct, aber eine gekappte theoretische AfA von 10000 ct
        // und ein bereits dokumentierter Beleg über 4321 ct.
        $stored = $this->createAssetWithYear($brand, 'NE-Beleg', 30, 12345, [], [
            'theoretical_depreciation_cents' => 10000,
            'usage_percent' => 30,
            'nutzungseinlage_beleg_no' => 'NE-2026-077',
            'nutzungseinlage_beleg_cents' => 4321,
        ]);
        // Ein gespeicherter Betrag von 0 ct zählt als vorhanden, nicht als
        // fehlend — sonst würde die Vorschau einen Betrag erfinden.
        $zero = $this->createAssetWithYear($brand, 'NE-Null', 30, 12345, [], [
            'nutzungseinlage_beleg_cents' => 0,
        ]);

        $simulatedStored = Share::apply(10000, 50);
        $simulatedZero = Share::apply(12345, 50);

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [
                ['id' => $stored->id, 'business_share' => 50],
                ['id' => $zero->id, 'business_share' => 50],
            ],
        ])->assertOk()
            ->assertJsonPath('assets.0.nutzungseinlage_cents', $simulatedStored)
            ->assertJsonPath('assets.0.nutzungseinlage_previous_cents', 4321)
            ->assertJsonPath('assets.0.nutzungseinlage_delta_cents', $simulatedStored - 4321)
            ->assertJsonPath('assets.0.nutzungseinlage_beleg_no', 'NE-2026-077')
            ->assertJsonPath('assets.0.booking_month', 12)
            // Die AfA-Felder bleiben von der NE-Berechnung unberührt.
            ->assertJsonPath('assets.0.simulated_business_use_cents', self::businessUseFor(12345, 50))
            ->assertJsonPath('assets.1.nutzungseinlage_cents', $simulatedZero)
            ->assertJsonPath('assets.1.nutzungseinlage_previous_cents', 0)
            ->assertJsonPath('assets.1.nutzungseinlage_delta_cents', $simulatedZero);

        $this->assertSame(5000, $simulatedStored);
        $this->assertSame(6173, $simulatedZero);
    }

    /**
     * #376: eine aktive Nutzungseinlage, deren Plan vor dem gewählten Jahr
     * endet, wird beim Übernehmen neu angelegt. Die Vorschau muss deshalb
     * etwas anzeigen und den künftigen Betriebsanteil aus der linearen
     * Jahres-AfA der Stammdaten projizieren.
     */
    public function test_a_nutzungseinlage_without_a_year_row_can_be_simulated(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);

        // Kauf 2021-12-08, 26670 ct, 5 Jahre, Anteil 0; Zeilen 2021–2025.
        $asset = EaAsset::create([
            'brand' => $brand,
            'name' => 'Canon 85mm inkl. Gegenlichtblende',
            'invoice_no' => 'SIM-NE-376',
            'supplier' => 'Lieferant',
            'purchase_date' => '2021-12-08',
            'cost_cents' => 26670,
            'useful_life_years' => 5,
            'business_share' => 0,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]);

        foreach (range(2021, 2025) as $planYear) {
            EaAssetYear::create([
                'brand' => $brand,
                'ea_asset_id' => $asset->id,
                'year' => $planYear,
                'scope' => 'nutzungseinlage',
                'method' => 'linear',
                'depreciation_cents' => 5334,
                'book_value_cents' => 0,
                'private_use_percent' => 100,
                'private_use_cents' => 5334,
                'business_use_cents' => 0,
                'status' => 'planned',
            ]);
        }

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 50]],
        ])->assertOk()
            ->assertJsonPath('assets.0.id', $asset->id)
            ->assertJsonPath('assets.0.missing_year', true)
            ->assertJsonPath('assets.0.current_business_use_cents', 0)
            // 26670 / 5 = 5334 ct lineare Jahres-AfA; 50 % = 2667 ct.
            ->assertJsonPath('assets.0.simulated_business_use_cents', 2667)
            ->assertJsonPath('assets.0.afa_delta_cents', 2667)
            ->assertJsonPath('assets.0.simulated_entnahme_cents', 0)
            // #372: ohne Zeile im Jahr gibt es noch keine dokumentierte NE.
            ->assertJsonPath('assets.0.nutzungseinlage_cents', 2667)
            ->assertJsonPath('assets.0.nutzungseinlage_previous_cents', 0)
            ->assertJsonPath('assets.0.nutzungseinlage_delta_cents', 2667)
            ->assertJsonPath('assets.0.booking_month', 12)
            ->assertJsonPath('assets.0.nutzungseinlage_beleg_no', null);
    }

    /**
     * #378: die Vorschau der fehlenden Jahreszeile muss dieselbe Grundlage
     * wie `EaAssetCreationService::writePlan()` nutzen — gespeicherte
     * NE-Belege früherer Jahre als Opening und die Kappung der Schlusszeile.
     * Sonst verspricht die Vorschau Beträge, die das Speichern nicht schreibt.
     */
    public function test_a_missing_year_preview_uses_stored_belege_opening_and_the_closing_cap(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $headers = $this->bearer($token);

        // Kauf 2024-01-15, 10000 ct, 5 Jahre. Die gespeicherten Belege
        // 2024/2025 summieren sich auf 9500 ct; beim Wechsel auf 50 % bleibt
        // für 2026 nur der Rest-Beleg von 500 ct — die gekappte Schlusszeile
        // trägt 999 ct theoretische AfA (999 × 50 % rundet kaufmännisch auf
        // 500) statt der vollen Rate von 2000 ct.
        $makeAsset = function (string $name, string $invoiceNo, int $belegCentsPerYear) use ($brand): EaAsset {
            $asset = EaAsset::create([
                'brand' => $brand,
                'name' => $name,
                'invoice_no' => $invoiceNo,
                'supplier' => 'Lieferant',
                'purchase_date' => '2024-01-15',
                'cost_cents' => 10000,
                'useful_life_years' => 5,
                'business_share' => 25,
                'scope' => 'nutzungseinlage',
                'method' => 'linear',
            ]);

            foreach ([2024, 2025] as $planYear) {
                EaAssetYear::create([
                    'brand' => $brand,
                    'ea_asset_id' => $asset->id,
                    'year' => $planYear,
                    'scope' => 'nutzungseinlage',
                    'method' => 'linear',
                    'depreciation_cents' => 2000,
                    'book_value_cents' => 0,
                    'private_use_percent' => 75,
                    'private_use_cents' => 1500,
                    'business_use_cents' => 500,
                    'status' => 'planned',
                    'usage_percent' => 25,
                    'theoretical_depreciation_cents' => 2000,
                    'nutzungseinlage_beleg_cents' => $belegCentsPerYear,
                ]);
            }

            return $asset;
        };

        $asset = $makeAsset('NE-Kappe', 'SIM-NE-378', 4750);
        // Opening erreicht die Kosten bereits: 2026 entsteht gar keine Zeile.
        $consumed = $makeAsset('NE-Verbraucht', 'SIM-NE-378B', 5000);

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [
                ['id' => $asset->id, 'business_share' => 50],
                ['id' => $consumed->id, 'business_share' => 50],
            ],
        ])->assertOk()
            ->assertJsonPath('assets.0.missing_year', true)
            // 999 − Share::apply(999, 50) = 999 − 500 (Schreibpfad-Rundung).
            ->assertJsonPath('assets.0.simulated_business_use_cents', 499)
            ->assertJsonPath('assets.0.nutzungseinlage_cents', 500)
            ->assertJsonPath('assets.1.missing_year', true)
            ->assertJsonPath('assets.1.simulated_business_use_cents', 0)
            ->assertJsonPath('assets.1.nutzungseinlage_cents', 0);

        // Dieselbe Grundlage schreibt das Speichern: die angelegte Zeile
        // trägt die gekappte AfA und den Rest-Beleg.
        $this->withHeaders($headers)->putJson('/api/management/ea/assets/'.$asset->id, [
            'name' => 'NE-Kappe',
            'supplier' => 'Lieferant',
            'purchase_date' => '2024-01-15',
            'cost_cents' => 10000,
            'useful_life_years' => 5,
            'business_share' => 50,
            'method' => 'linear',
            'asset_kind' => 'movable',
        ])->assertOk();

        $created = $this->yearRow($asset, 2026);
        $this->assertSame(999, (int) $created->depreciation_cents);
        $this->assertSame(999, (int) $created->theoretical_depreciation_cents);
        $this->assertSame(500, (int) $created->nutzungseinlage_beleg_cents);
    }

    public function test_a_disposed_nutzungseinlage_share_change_updates_only_through_its_disposal_year(): void
    {
        $this->travelTo('2026-12-15 12:00:00');
        $headers = $this->bearer($this->tokenFor());
        $asset = $this->createAssetViaApi($headers, 30, 'Ausgeschiedene NE');
        $year = EaYear::currentOrLast();
        $futureYear = $year + 1;
        $futureRow = $asset->years()->where('year', $futureYear)->firstOrFail();
        $futureRow->forceFill([
            'nutzungseinlage_beleg_no' => 'NE-'.$futureYear.'-AUSGESTELLT',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
            'usage_percent' => 30,
            'nutzungseinlage_beleg_cents' => 24000,
        ])->save();
        $futureRowBefore = $futureRow->fresh()->getRawOriginal();

        $this->withHeaders($headers)
            ->postJson('/api/management/ea/assets/'.$asset->id.'/dispose', [
                'disposed_on' => $year.'-06-30',
            ])
            ->assertCreated();

        $finalRow = $this->yearRow($asset, $year)->fresh();
        $finalDepreciation = (int) $finalRow->depreciation_cents;
        $yearCountBeforeChange = $asset->years()->count();
        $this->assertDatabaseHas('ea_asset_years', [
            'ea_asset_id' => $asset->id,
            'year' => $year + 2,
        ]);

        $this->updateAssetViaApi($headers, $asset, 40, 'Ausgeschiedene NE')->assertOk();

        $this->assertSame(40, (int) $asset->refresh()->business_share);
        $updatedFinalRow = $this->yearRow($asset, $year)->fresh();
        $privateUseCents = Share::apply($finalDepreciation, 60);
        $this->assertSame($finalDepreciation, (int) $updatedFinalRow->depreciation_cents);
        $this->assertSame(60, (int) $updatedFinalRow->private_use_percent);
        $this->assertSame($privateUseCents, (int) $updatedFinalRow->private_use_cents);
        $this->assertSame($finalDepreciation - $privateUseCents, (int) $updatedFinalRow->business_use_cents);
        $this->assertSame(40, (int) $updatedFinalRow->usage_percent);
        $theoreticalCents = $updatedFinalRow->theoretical_depreciation_cents === null
            ? $finalDepreciation
            : (int) $updatedFinalRow->theoretical_depreciation_cents;
        $this->assertSame(
            Share::apply($theoreticalCents, 40),
            (int) $updatedFinalRow->nutzungseinlage_beleg_cents,
        );
        $this->assertSame($futureRowBefore, $futureRow->fresh()->getRawOriginal());
        $this->assertSame($yearCountBeforeChange, $asset->years()->count());
        $this->assertDatabaseHas('ea_asset_years', [
            'ea_asset_id' => $asset->id,
            'year' => $year + 2,
        ]);

        $audit = EaAuditLog::forCurrentBrand()
            ->where('action', 'updated')
            ->where('subject_id', $asset->id)
            ->latest('id')
            ->firstOrFail();
        $this->assertNotContains(['year' => $futureYear, 'month' => 12], $audit->payload['affected_months']);
    }

    public function test_a_disposed_business_asset_share_change_preserves_the_shortened_plan_and_disposal_bookings(): void
    {
        $this->travelTo('2026-12-15 12:00:00');
        $headers = $this->bearer($this->tokenFor());
        $year = EaYear::currentOrLast();
        $asset = $this->createAssetViaApi($headers, 100, 'Ausgeschiedenes Betriebsgut');
        $disposal = $this->withHeaders($headers)
            ->postJson('/api/management/ea/assets/'.$asset->id.'/dispose', [
                'disposed_on' => $year.'-12-10',
                'disposal_proceeds_cents' => 125000,
            ])
            ->assertCreated();
        $finalRow = $this->yearRow($asset, $year)->fresh();
        $finalDepreciation = (int) $finalRow->depreciation_cents;
        $finalBookValue = (int) $finalRow->book_value_cents;
        $yearCountBeforeChange = $asset->years()->count();
        $bookingIds = array_column($disposal->json('bookings'), 'id');
        $this->assertNotEmpty($bookingIds);
        $bookingsBefore = EaEntry::forCurrentBrand()
            ->whereIn('id', $bookingIds)
            ->orderBy('id')
            ->get()
            ->map(static fn (EaEntry $entry): array => $entry->getRawOriginal())
            ->all();

        $this->updateAssetViaApi($headers, $asset, 80, 'Ausgeschiedenes Betriebsgut')->assertOk();

        $updatedFinalRow = $this->yearRow($asset, $year)->fresh();
        $privateUseCents = Share::apply($finalDepreciation, 20);
        $this->assertSame(80, (int) $asset->refresh()->business_share);
        $this->assertSame($finalDepreciation, (int) $updatedFinalRow->depreciation_cents);
        $this->assertSame($finalBookValue, (int) $updatedFinalRow->book_value_cents);
        $this->assertSame(20, (int) $updatedFinalRow->private_use_percent);
        $this->assertSame($privateUseCents, (int) $updatedFinalRow->private_use_cents);
        $this->assertSame($finalDepreciation - $privateUseCents, (int) $updatedFinalRow->business_use_cents);
        $this->assertSame($yearCountBeforeChange, $asset->years()->count());
        $this->assertDatabaseMissing('ea_asset_years', [
            'ea_asset_id' => $asset->id,
            'year' => $year + 1,
        ]);
        $bookingsAfter = EaEntry::forCurrentBrand()
            ->whereIn('id', $bookingIds)
            ->orderBy('id')
            ->get()
            ->map(static fn (EaEntry $entry): array => $entry->getRawOriginal())
            ->all();
        $this->assertSame($bookingsBefore, $bookingsAfter);
    }

    public function test_a_disposed_asset_rejects_a_share_change_combined_with_a_name_change(): void
    {
        $this->travelTo('2026-12-15 12:00:00');
        $headers = $this->bearer($this->tokenFor());
        $year = EaYear::currentOrLast();
        $name = 'Ausgeschiedenes Gut';
        $asset = $this->createAssetViaApi($headers, 30, $name);
        $this->withHeaders($headers)
            ->postJson('/api/management/ea/assets/'.$asset->id.'/dispose', [
                'disposed_on' => $year.'-06-30',
            ])
            ->assertCreated();

        $this->updateAssetViaApi($headers, $asset, 40, 'Umbenanntes Gut')
            ->assertUnprocessable()
            ->assertJsonPath(
                'error',
                'Bei einem ausgeschiedenen Anlagegut kann nur der Betriebsanteil allein geändert werden.',
            );

        $this->assertSame(30, (int) $asset->refresh()->business_share);
        $this->assertSame($name, $asset->name);

        // A name-only edit without a share change keeps the normal update
        // path on a disposed asset.
        $this->updateAssetViaApi($headers, $asset, 30, 'Nur umbenanntes Gut')
            ->assertOk()
            ->assertJsonPath('asset.name', 'Nur umbenanntes Gut')
            ->assertJsonPath('asset.business_share', 30);
        $this->assertSame('Nur umbenanntes Gut', $asset->refresh()->name);
        $this->assertSame(30, (int) $asset->business_share);
    }

    public function test_disposed_asset_share_simulation_is_limited_to_the_disposal_year(): void
    {
        $headers = $this->bearer($this->tokenFor());
        $asset = $this->createAssetViaApi($headers, 100, 'Simulation Ausscheidungsjahr');
        $year = EaYear::currentOrLast();
        $this->withHeaders($headers)->postJson('/api/management/ea/closing-preparation', [
            'year' => $year,
        ])->assertOk()->assertJsonPath('prepared.afa', 1);

        // A prior booked year remains final but must not prevent a share-only
        // simulation of the asset's open disposal-year plan.
        $this->travelTo(now()->addYear()->endOfYear());
        $disposalYear = EaYear::currentOrLast();
        $headers = $this->bearer($this->tokenFor());
        $this->withHeaders($headers)
            ->postJson('/api/management/ea/assets/'.$asset->id.'/dispose', [
                'disposed_on' => $disposalYear.'-06-30',
            ])
            ->assertCreated();

        $finalRow = $this->yearRow($asset, $disposalYear);
        $depreciationCents = (int) $finalRow->depreciation_cents;
        $privateUseCents = Share::apply($depreciationCents, 20);
        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => $disposalYear,
            'changes' => [['id' => $asset->id, 'business_share' => 80]],
        ])->assertOk()
            ->assertJsonPath('assets.0.simulated_business_use_cents', $depreciationCents - $privateUseCents)
            ->assertJsonPath('assets.0.current_entnahme_cents', 0)
            ->assertJsonPath('assets.0.simulated_entnahme_cents', 0)
            ->assertJsonPath('entnahme_delta_cents', 0);

        $followingYear = $this->withHeaders($headers)->postJson(self::URL, [
            'year' => $disposalYear + 1,
            'changes' => [['id' => $asset->id, 'business_share' => 80]],
        ]);
        $followingYear->assertUnprocessable()->assertJsonValidationErrors('changes.0.id');
        $this->assertStringContainsString(
            'Ein ausgeschiedenes Anlagegut kann nicht geändert werden.',
            (string) $followingYear->json('message'),
        );
    }

    /**
     * #377/D-136: der erste Anteilswechsel bucht den 31.12.-NE-Beleg. Die
     * Vorschau eines weiteren Wechsels bleibt möglich und weist den gebuchten
     * Beleg als previous aus.
     */
    public function test_a_nutzungseinlage_can_be_simulated_after_the_first_automatic_booking(): void
    {
        $year = EaYear::currentOrLast();
        $headers = $this->bearer($this->tokenFor());
        $name = 'NE nach Buchung';
        $asset = $this->createAssetViaApi($headers, 30, $name);

        $this->updateAssetViaApi($headers, $asset, 40, $name)->assertOk();

        $plan = $this->yearRow($asset, $year);
        $this->assertSame('booked', $plan->status);
        $this->assertNotNull($plan->ea_entry_id);
        // #384: die automatische Buchung trägt noch keine Nummer.
        $belegNo = $plan->nutzungseinlage_beleg_no;
        $this->assertNull($belegNo);
        $previous = (int) $plan->nutzungseinlage_beleg_cents;
        $this->assertSame(32000, $previous);
        $simulated = Share::apply(80000, 50);

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => $year,
            'changes' => [['id' => $asset->id, 'business_share' => 50]],
        ])->assertOk()
            ->assertJsonPath('assets.0.id', $asset->id)
            ->assertJsonPath('assets.0.nutzungseinlage_beleg_no', null)
            ->assertJsonPath('assets.0.booking_month', 12)
            ->assertJsonPath('assets.0.nutzungseinlage_previous_cents', $previous)
            ->assertJsonPath('assets.0.nutzungseinlage_cents', $simulated)
            ->assertJsonPath('assets.0.nutzungseinlage_delta_cents', $simulated - $previous);

        $this->assertSame(40000, $simulated);
        $this->assertSame(8000, $simulated - $previous);
        // Die Vorschau bleibt lesend: Beleg und Buchung sind unverändert.
        $this->assertSame((int) $plan->ea_entry_id, (int) $this->yearRow($asset, $year)->ea_entry_id);
        $this->assertSame(32000, (int) EaEntry::forCurrentBrand()->findOrFail($plan->ea_entry_id)->amount_cents);
    }

    public function test_a_business_asset_with_a_booked_afa_year_is_still_rejected_after_a_share_change(): void
    {
        $year = EaYear::currentOrLast();
        $headers = $this->bearer($this->tokenFor());
        $name = 'AV mit gebuchtem Jahr';
        $asset = $this->createAssetViaApi($headers, 70, $name);

        // #396: das gebuchte AfA-Jahr entsteht über die Abschlussvorbereitung.
        $this->withHeaders($headers)->postJson('/api/management/ea/closing-preparation', ['year' => $year])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);
        $this->updateAssetViaApi($headers, $asset, 80, $name)->assertOk();

        $response = $this->withHeaders($headers)->postJson(self::URL, [
            'year' => $year,
            'changes' => [['id' => $asset->id, 'business_share' => 90]],
        ]);

        $response->assertUnprocessable()->assertJsonValidationErrors('changes.0.id');
        $this->assertStringContainsString(
            'Gebuchte AfA-Jahre bleiben unverändert.',
            (string) $response->json('message'),
        );
        $this->assertSame('booked', $this->yearRow($asset, $year)->status);
    }

    /**
     * #377: ein rückwirkender Anteilswechsel (+1000 ct) erhöht den wirksamen
     * Betrag von 3000 auf 4000 ct. Die Vorschau darf den previous nicht aus
     * dem Ursprungsbeleg allein nehmen.
     */
    public function test_the_nutzungseinlage_preview_includes_an_expense_amendment(): void
    {
        $headers = $this->bearer($this->tokenFor());
        $brand = BrandRegistry::currentId();
        $asset = $this->createAssetWithYear($brand, 'NE-Änderung', 40, 12345, [], [
            'theoretical_depreciation_cents' => 10000,
            'nutzungseinlage_beleg_no' => 'NE-2026-AE1',
            'nutzungseinlage_beleg_cents' => 3000,
        ]);
        $this->createAmendment($asset, 2026, 'expense', 1000, '3000:4000');

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 50]],
        ])->assertOk()
            ->assertJsonPath('assets.0.nutzungseinlage_beleg_no', 'NE-2026-AE1')
            ->assertJsonPath('assets.0.nutzungseinlage_cents', 5000)
            ->assertJsonPath('assets.0.nutzungseinlage_previous_cents', 4000)
            ->assertJsonPath('assets.0.nutzungseinlage_delta_cents', 1000);
    }

    /** #377: eine Einnahme aus einer Anteilsenkung mindert den previous. */
    public function test_the_nutzungseinlage_preview_subtracts_an_income_amendment(): void
    {
        $headers = $this->bearer($this->tokenFor());
        $brand = BrandRegistry::currentId();
        $asset = $this->createAssetWithYear($brand, 'NE-Minderung', 40, 12345, [], [
            'theoretical_depreciation_cents' => 10000,
            'nutzungseinlage_beleg_cents' => 3000,
        ]);
        $this->createAmendment($asset, 2026, 'expense', 1000, '3000:4000');
        $this->createAmendment($asset, 2026, 'income', 500, '4000:3500');

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [['id' => $asset->id, 'business_share' => 50]],
        ])->assertOk()
            ->assertJsonPath('assets.0.nutzungseinlage_cents', 5000)
            ->assertJsonPath('assets.0.nutzungseinlage_previous_cents', 3500)
            ->assertJsonPath('assets.0.nutzungseinlage_delta_cents', 1500);
    }

    public function test_year_and_list_bounds_are_validated(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $asset = $this->createAssetWithYear($brand, 'Kamera', 100, 20000);
        $headers = $this->bearer($token);

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2025,
            'changes' => [['id' => $asset->id, 'business_share' => 55]],
        ])->assertUnprocessable()->assertJsonValidationErrors('year');

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [],
        ])->assertUnprocessable()->assertJsonValidationErrors('changes');

        $tooMany = array_map(
            static fn (int $index): array => ['id' => 1000 + $index, 'business_share' => 55],
            range(1, 51),
        );
        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => $tooMany,
        ])->assertUnprocessable()->assertJsonValidationErrors('changes');

        $this->withHeaders($headers)->postJson(self::URL, [
            'year' => 2026,
            'changes' => [
                ['id' => $asset->id, 'business_share' => 55],
                ['id' => $asset->id, 'business_share' => 100],
            ],
        ])->assertUnprocessable()->assertJsonValidationErrors('changes.1.id');
    }

    private function createEntry(string $brand, string $direction, int $cents, string $code = '9000'): void
    {
        EaEntry::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'direction' => $direction,
            'kind_type' => $direction === 'income' ? 'Honorar' : 'Ausgabe',
            'e1a_code' => $code,
            'business_share' => 100,
            'amount_cents' => $cents,
            'business_amount_cents' => $cents,
        ]);
    }

    /** @return array<string, mixed> */
    private function assetPayload(int $share, string $name): array
    {
        return [
            'name' => $name,
            'supplier' => 'Lieferant',
            'purchase_date' => EaYear::currentOrLast().'-01-15',
            'cost_cents' => 240000,
            'asset_kind' => 'movable',
            'useful_life_years' => 3,
            'business_share' => $share,
            'method' => 'linear',
        ];
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function createAssetViaApi(array $headers, int $share, string $name): EaAsset
    {
        $id = $this->withHeaders($headers)->postJson('/api/management/ea/assets', $this->assetPayload($share, $name))
            ->assertCreated()
            ->json('asset.id');

        return EaAsset::forCurrentBrand()->findOrFail($id);
    }

    /**
     * @param  array<string, string>  $headers
     */
    private function updateAssetViaApi(array $headers, EaAsset $asset, int $share, string $name)
    {
        return $this->withHeaders($headers)->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->assetPayload($share, $name),
        );
    }

    private function createAmendment(
        EaAsset $asset,
        int $year,
        string $direction,
        int $cents,
        string $suffix,
    ): EaEntry {
        return EaEntry::create([
            'brand' => $asset->brand,
            'year' => $year,
            'month' => 12,
            'day' => 31,
            'direction' => $direction,
            'kind_type' => 'AfA',
            'category' => 'AfA',
            'description' => 'Änderungsbeleg Nutzungseinlage '.$asset->name,
            'e1a_code' => '9130',
            'business_share' => 100,
            'amount_cents' => $cents,
            'business_amount_cents' => $cents,
            'receipt_no' => 'NEÄ-'.$year.'-'.$suffix,
            'external_id' => EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.$asset->id.':'.$year.':'.$suffix,
        ]);
    }

    /**
     * @param  array<string, mixed>  $assetOverrides
     * @param  array<string, mixed>  $yearOverrides
     */
    private function createAssetWithYear(
        string $brand,
        string $name,
        int $share,
        int $depreciationCents,
        array $assetOverrides = [],
        array $yearOverrides = [],
    ): EaAsset {
        $asset = EaAsset::create(array_merge([
            'brand' => $brand,
            'name' => $name,
            'invoice_no' => 'SIM-'.str_replace(' ', '-', $name),
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'scope' => $share <= 50 ? 'nutzungseinlage' : 'business',
            'method' => 'linear',
        ], $assetOverrides));

        $businessCents = self::businessUseFor($depreciationCents, $share);

        EaAssetYear::create(array_merge([
            'brand' => $brand,
            'ea_asset_id' => $asset->id,
            'year' => 2026,
            'scope' => $asset->scope,
            'method' => 'linear',
            'depreciation_cents' => $depreciationCents,
            'book_value_cents' => 0,
            'private_use_percent' => 100 - $share,
            'private_use_cents' => $depreciationCents - $businessCents,
            'business_use_cents' => $businessCents,
            'status' => 'planned',
        ], $yearOverrides));

        return $asset;
    }

    /**
     * Dieselbe Rechnung wie {@see EaAssetCreationService}:
     * gerundet wird der PRIVATANTEIL, der betriebliche Betrag ist der Rest.
     * Die direkte Multiplikation mit dem Betriebsanteil weicht bei
     * .5-Cent-Fällen um einen Cent ab.
     */
    private static function businessUseFor(int $depreciationCents, int $share): int
    {
        return $depreciationCents - Share::apply($depreciationCents, 100 - $share);
    }

    private function createEntnahme(EaAsset $asset, int $year, int $month, int $cents): EaEntry
    {
        return EaEntry::create([
            'brand' => $asset->brand,
            'year' => $year,
            'month' => $month,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme bei Anschaffung: '.$asset->name,
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => $cents,
            'business_amount_cents' => $cents,
            'receipt_no' => $asset->invoice_no,
        ]);
    }

    private function entnahmeEntry(EaAsset $asset): EaEntry
    {
        return EaEntry::query()
            ->where('receipt_no', $asset->invoice_no)
            ->where('kind_type', 'Entnahme')
            ->firstOrFail();
    }

    private function yearRow(EaAsset $asset, int $year = 2026): EaAssetYear
    {
        return EaAssetYear::query()
            ->where('ea_asset_id', $asset->id)
            ->where('year', $year)
            ->firstOrFail();
    }
}
