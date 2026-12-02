<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Services\Ea\EaAssetEigenbelegService;

/**
 * #82–#85: das private Verzeichnis bucht keine Entnahme, 0 % ist ein
 * gültiger Betriebsanteil, und ein noch nicht gebuchtes Anlagegut lässt sich
 * korrigieren (inklusive Wechsel in das private Verzeichnis). Gebuchte Jahre
 * bleiben final; fremde Marken bleiben 404.
 */
class EaAssetCorrectionFlowTest extends EaBookkeepingTestCase
{
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->token = $this->tokenFor();
    }

    public function test_a_private_asset_with_zero_share_creates_no_entnahme_but_an_eigenbeleg(): void
    {
        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets', $this->payload([
                'name' => 'Rein privates Gut',
                'invoice_no' => 'CORR-PRIV-1',
                'business_share' => 0,
                'is_nutzungseinlage' => true,
            ]));

        $response->assertCreated();
        $response->assertJsonPath('asset.scope', 'nutzungseinlage');
        $response->assertJsonPath('asset.business_share', 0);

        $asset = EaAsset::forCurrentBrand()->findOrFail($response->json('asset.id'));

        // #82/#83: keine Einnahme, kein Monatszähler — nur der Eigenbeleg.
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());

        $years = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->orderBy('year')
            ->get();
        $this->assertCount(3, $years);

        foreach ($years as $year) {
            $this->assertSame('nutzungseinlage', $year->scope);
            $this->assertSame('linear', $year->method);
            $this->assertSame(100, (int) $year->private_use_percent);
            $this->assertSame(0, (int) $year->eigenbeleg_cents);
            $this->assertSame(Share::apply((int) $year->depreciation_cents, 0), (int) $year->eigenbeleg_cents);
            $this->assertSame(sprintf('EB-%d-001', $year->year), $year->eigenbeleg_no);
            $this->assertNotNull($year->eigenbeleg_created_at);
        }
    }

    public function test_a_mixed_asset_still_creates_the_entnahme(): void
    {
        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets', $this->payload([
                'name' => 'Mischgut',
                'invoice_no' => 'CORR-MIX-1',
                'business_share' => 55,
            ]));

        $response->assertCreated();
        $response->assertJsonPath('asset.scope', 'business');
        $response->assertJsonPath('asset.entnahme.done', true);
        // D-130: 55 % betrieblich lässt 45 % Privatanteil — die Entnahme
        // beträgt 45 % der 240000 ct (= 108000 ct).
        $response->assertJsonPath('asset.entnahme.amount_cents', 108000);

        $entry = EaEntry::forCurrentBrand()->where('receipt_no', 'CORR-MIX-1')->firstOrFail();
        $this->assertSame('Entnahme', $entry->kind_type);
        $this->assertSame('9040', $entry->e1a_code);
        $this->assertSame(108000, (int) $entry->amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_updating_a_mixed_asset_to_zero_share_moves_it_into_the_private_directory(): void
    {
        $asset = $this->createAsset([
            'name' => 'Korrektur-Kamera',
            'invoice_no' => 'CORR-UPD-1',
            'business_share' => 55,
        ]);

        $this->assertSame('business', $asset->scope);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Korrektur-Kamera',
                'invoice_no' => 'CORR-UPD-1',
                'business_share' => 0,
            ]),
        );

        $response->assertOk();
        $response->assertJsonPath('asset.id', $asset->id);
        $response->assertJsonPath('asset.scope', 'nutzungseinlage');
        $response->assertJsonPath('asset.business_share', 0);

        $fresh = $asset->refresh();
        $this->assertSame('nutzungseinlage', $fresh->scope);
        $this->assertSame(0, (int) $fresh->business_share);

        // Der offene Plan folgt dem korrigierten Anteil; der Eigenbeleg
        // entsteht für jedes Jahr genau einmal.
        $years = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->orderBy('year')
            ->get();
        $this->assertCount(3, $years);
        $this->assertSame(3, $years->pluck('year')->unique()->count());

        foreach ($years as $year) {
            $this->assertSame('nutzungseinlage', $year->scope);
            $this->assertSame(100, (int) $year->private_use_percent);
            $this->assertSame(0, (int) $year->business_use_cents);
            $this->assertSame(sprintf('EB-%d-001', $year->year), $year->eigenbeleg_no);
        }

        // Die alte Einnahme gehört nicht in das private Verzeichnis.
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());

        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'updated',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
    }

    /**
     * D-130 (Repro aus #217): Kauf 2022, 299,12 €, Nutzungsdauer 7 → 3,
     * Betriebsanteil 0 %. Ohne Eigenbeleg gibt es keinen Verbrauch, auf den
     * der Plan laufen könnte: der endliche Festplan aus `linearPlan()` gilt.
     * Die bereits dokumentierten Jahre 2022–2025 bleiben unverändert; jenseits
     * der neuen Nutzungsdauer entstehen keine neuen Zeilen.
     */
    public function test_changing_useful_life_keeps_documented_years_without_eigenbeleg(): void
    {
        $asset = $this->createAsset([
            'name' => 'Repro 226',
            'invoice_no' => 'CORR-226-1',
            'purchase_date' => '2022-01-15',
            'cost_cents' => 29912,
            'useful_life_years' => 7,
            'business_share' => 0,
        ]);

        $original = $asset->years()->orderBy('year')->get();
        $this->assertSame(
            [2022, 2023, 2024, 2025, 2026, 2027, 2028],
            $original->pluck('year')->all(),
        );
        $this->assertSame(
            [4273, 4273, 4273, 4273, 4273, 4273, 4273],
            $original->pluck('depreciation_cents')->map(static fn (mixed $cents): int => (int) $cents)->all(),
        );

        // Im privaten Verzeichnis sind 2022–2025 bereits dokumentiert; diese
        // Jahre sind gebucht und dürfen nicht umgeschrieben werden.
        $eigenbelegService = app(EaAssetEigenbelegService::class);
        foreach ($original->whereIn('year', [2022, 2023, 2024, 2025]) as $row) {
            $eigenbelegService->createForYear($asset, $row);
        }
        $bookedBefore = $asset->years()->whereIn('year', [2022, 2023, 2024, 2025])
            ->orderBy('year')->get()->toArray();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Repro 226',
                'invoice_no' => 'CORR-226-1',
                'purchase_date' => '2022-01-15',
                'cost_cents' => 29912,
                'useful_life_years' => 3,
                'business_share' => 0,
            ]),
        );

        $response->assertOk()->assertJsonPath('asset.useful_life_years', 3);

        $bookedAfter = $asset->years()->whereIn('year', [2022, 2023, 2024, 2025])
            ->orderBy('year')->get()->toArray();
        $this->assertSame($bookedBefore, $bookedAfter);

        // Der neue Festplan endet nach drei Jahren; alle diese Jahre sind
        // bereits dokumentiert und werden nicht umgeschrieben.
        $this->assertSame([2022, 2023, 2024, 2025], $asset->years()->orderBy('year')
            ->pluck('year')->map(static fn (mixed $year): int => (int) $year)->all());
        foreach ($asset->years()->orderBy('year')->get() as $row) {
            $this->assertSame(0, (int) $row->eigenbeleg_cents);
            $this->assertNotNull($row->eigenbeleg_created_at);
        }

        $this->assertSame(0, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)
            ->where('year', '>=', 2026)->count());
    }

    /**
     * D-130/#284: bei einem Betriebsanteil über 0 zählen
     * die kumulierten Eigenbelege, nicht die Nutzungsdauer. Nach einer
     * Verkürzung von 5 auf 3 Jahre bleiben dokumentierte Jahre byte-identisch;
     * der offene Plan schließt am gespeicherten Eigenbeleg an und läuft bis
     * zur Belegsumme weiter.
     */
    public function test_changing_useful_life_keeps_unconsumed_future_year_rows(): void
    {
        $asset = $this->createAsset([
            'name' => 'Repro 226 mit Anteil',
            'invoice_no' => 'CORR-226-30',
            'purchase_date' => '2024-01-15',
            'cost_cents' => 30000,
            'useful_life_years' => 5,
            'business_share' => 30,
        ]);

        $original = $asset->years()->orderBy('year')->get();
        $eigenbelegService = app(EaAssetEigenbelegService::class);
        foreach ($original->whereIn('year', [2024, 2025]) as $row) {
            $eigenbelegService->createForYear($asset, $row);
        }
        $documented = $asset->years()->whereIn('year', [2024, 2025])
            ->orderBy('year')->get()->toArray();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Repro 226 mit Anteil',
                'invoice_no' => 'CORR-226-30',
                'purchase_date' => '2024-01-15',
                'cost_cents' => 30000,
                'useful_life_years' => 3,
                'business_share' => 30,
            ]),
        );
        $response->assertOk()->assertJsonPath('asset.useful_life_years', 3);

        $this->assertSame($documented, $asset->years()->whereIn('year', [2024, 2025])
            ->orderBy('year')->get()->toArray());

        $years = $asset->years()->orderBy('year')->get();
        $this->assertSame(30000, (int) $years->sum('eigenbeleg_cents'));
        $this->assertSame(0, (int) $years->last()->book_value_cents);
        // Die neue Jahresrate ist 30000/3 = 10000 ct; der Plan endet erst
        // nach zehn Jahren, nicht nach drei.
        $open = $years->where('year', '>=', 2026);
        $this->assertGreaterThan(0, $open->count());
        $this->assertSame(3000, (int) $open->first()->eigenbeleg_cents);
        $this->assertSame(10000, (int) $open->first()->depreciation_cents);
    }

    public function test_updating_an_asset_with_a_booked_year_is_refused_and_changes_nothing(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebuchtes Gut',
            'invoice_no' => 'CORR-BOOKED-1',
            'business_share' => 100,
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets/'.$asset->id.'/book-depreciation', ['year' => 2026])
            ->assertCreated();

        $booked = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', 2026)
            ->firstOrFail();
        $yearCount = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count();
        $entryCount = EaEntry::forCurrentBrand()->count();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Umbenannt',
                'invoice_no' => 'CORR-BOOKED-1',
                'cost_cents' => 300000,
                'business_share' => 0,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem Jahr', (string) $response->json('error'));

        $fresh = $asset->refresh();
        $this->assertSame('Gebuchtes Gut', $fresh->name);
        $this->assertSame(240000, (int) $fresh->cost_cents);
        $this->assertSame(100, (int) $fresh->business_share);
        $this->assertSame('business', $fresh->scope);

        $unchanged = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->findOrFail($booked->id);
        $this->assertSame('booked', $unchanged->status);
        $this->assertSame((int) $booked->ea_entry_id, (int) $unchanged->ea_entry_id);
        $this->assertSame((int) $booked->depreciation_cents, (int) $unchanged->depreciation_cents);
        $this->assertTrue($booked->booked_at->equalTo($unchanged->booked_at));

        $this->assertSame($yearCount, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());
        $this->assertSame($entryCount, EaEntry::forCurrentBrand()->count());
        $this->assertDatabaseMissing('ea_audit_logs', [
            'action' => 'updated',
            'subject_id' => $asset->id,
        ]);
    }

    public function test_updating_an_asset_of_another_brand_is_not_found(): void
    {
        $foreign = EaAsset::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdgut',
            'invoice_no' => 'CORR-FOREIGN-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 50,
            'scope' => 'business',
            'method' => 'linear',
        ]);

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$foreign->id,
            $this->payload([
                'name' => 'Übernommen',
                'invoice_no' => 'CORR-FOREIGN-1',
                'business_share' => 0,
            ]),
        )->assertNotFound();

        $unchanged = EaAsset::findOrFail($foreign->id);
        $this->assertSame('Fremdgut', $unchanged->name);
        $this->assertSame(self::OTHER_BRAND, $unchanged->brand);
    }

    /**
     * #85: das Kaufdatum ist eine Anschaffungsinformation, kein Buchungsjahr.
     * Der Plan folgt dem Jahr des Kaufdatums, auch wenn es weit zurückliegt.
     */
    public function test_the_plan_follows_a_purchase_date_before_the_bookkeeping_year(): void
    {
        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets', $this->payload([
                'name' => 'Altes Privatgut',
                'invoice_no' => 'CORR-OLD-1',
                'business_share' => 0,
                'purchase_date' => '1998-06-10',
            ]));

        $response->assertCreated();
        $response->assertJsonPath('asset.purchase_date', '1998-06-10');

        $years = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $response->json('asset.id'))
            ->orderBy('year')
            ->pluck('year')
            ->all();

        $this->assertSame([1998, 1999, 2000], $years);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /**
     * #82: 0 % ist als Betriebsanteil zulässig, degressiv bleibt es nicht.
     */
    public function test_degressive_depreciation_is_refused_for_a_zero_share(): void
    {
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets', $this->payload([
                'name' => 'Privat degressiv',
                'invoice_no' => 'CORR-DEG-1',
                'business_share' => 0,
                'method' => 'degressive',
                'degressive_rate' => 3000,
            ]))
            ->assertUnprocessable();

        $this->assertSame(0, EaAsset::forCurrentBrand()->count());

        $asset = $this->createAsset([
            'name' => 'Betrieblich linear',
            'invoice_no' => 'CORR-DEG-2',
            'business_share' => 55,
        ]);

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Betrieblich linear',
                'invoice_no' => 'CORR-DEG-2',
                'business_share' => 0,
                'method' => 'degressive',
                'degressive_rate' => 3000,
            ]),
        )->assertUnprocessable();

        $this->assertSame(55, (int) $asset->refresh()->business_share);
        $this->assertSame('linear', $asset->method);
    }

    /**
     * #84: ein gebuchtes AfA-Jahr hängt an einer Buchung. Das Löschen des
     * Stamms würde sie verwaisen lassen und wird fail closed abgelehnt.
     */
    public function test_deleting_an_asset_with_a_booked_year_is_refused_and_keeps_everything(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebuchtes Löschgut',
            'invoice_no' => 'CORR-DEL-1',
            'business_share' => 100,
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets/'.$asset->id.'/book-depreciation', ['year' => 2026])
            ->assertCreated();

        $yearCount = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count();
        $entryCount = EaEntry::forCurrentBrand()->count();

        $response = $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id);

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem AfA-Jahr', (string) $response->json('error'));

        $this->assertDatabaseHas('ea_assets', ['id' => $asset->id]);
        $this->assertSame($yearCount, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());
        $this->assertSame($entryCount, EaEntry::forCurrentBrand()->count());
        $this->assertDatabaseMissing('ea_audit_logs', [
            'action' => 'deleted',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
    }

    /**
     * #84: auch ein Jahr, das nur eine `ea_entry_id` trägt, bindet eine
     * Buchung — unabhängig vom gespeicherten Status. Der Guard prüft beides.
     */
    public function test_deleting_an_asset_with_a_year_carrying_an_entry_id_is_refused(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebundenes Löschgut',
            'invoice_no' => 'CORR-DEL-2',
            'business_share' => 100,
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets/'.$asset->id.'/book-depreciation', ['year' => 2026])
            ->assertCreated();

        $year = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', 2026)
            ->firstOrFail();
        $this->assertNotNull($year->ea_entry_id);

        // Nur der Status wird zurückgesetzt: die Buchungsbindung bleibt.
        $year->forceFill(['status' => 'planned', 'booked_at' => null])->save();

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id)
            ->assertUnprocessable();

        $this->assertDatabaseHas('ea_assets', ['id' => $asset->id]);
        $this->assertDatabaseHas('ea_asset_years', ['id' => $year->id, 'ea_entry_id' => $year->ea_entry_id]);
    }

    public function test_deleting_an_unbooked_asset_is_allowed_and_audited(): void
    {
        $asset = $this->createAsset([
            'name' => 'Löschbares Gut',
            'invoice_no' => 'CORR-DEL-3',
            'business_share' => 100,
        ]);

        $this->assertGreaterThan(0, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());

        $response = $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id);

        $response->assertOk();
        $response->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_assets', ['id' => $asset->id]);
        $this->assertSame(0, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'deleted',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
    }

    public function test_deleting_an_asset_of_another_brand_is_not_found(): void
    {
        $foreign = EaAsset::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdes Löschgut',
            'invoice_no' => 'CORR-DEL-4',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$foreign->id)
            ->assertNotFound();

        $unchanged = EaAsset::findOrFail($foreign->id);
        $this->assertSame(self::OTHER_BRAND, $unchanged->brand);
        $this->assertSame('Fremdes Löschgut', $unchanged->name);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Testgut',
            'invoice_no' => 'CORR-TEST-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 0,
            'method' => 'linear',
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function createAsset(array $overrides = []): EaAsset
    {
        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets', $this->payload($overrides));
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail($response->json('asset.id'));
    }
}
