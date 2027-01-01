<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaNutzungseinlageBelegService;
use App\Support\BrandRegistry;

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

    public function test_a_private_asset_with_zero_share_creates_no_entnahme_but_an_nutzungseinlage_beleg(): void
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

        // #82/#83: keine Einnahme, kein Monatszähler — nur der Beleg der Nutzungseinlage.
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
            $this->assertSame(0, (int) $year->nutzungseinlage_beleg_cents);
            $this->assertSame(Share::apply((int) $year->depreciation_cents, 0), (int) $year->nutzungseinlage_beleg_cents);
            // #383: genau 0 % erhält keinen Beleg und keine Nummer.
            $this->assertNull($year->nutzungseinlage_beleg_no);
            $this->assertNull($year->nutzungseinlage_beleg_created_at);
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

        // #384: die Entnahme entsteht ohne Nummer am stabilen Schlüssel aus
        // Anlagegut-ID und Kaufjahr; die mitgelieferte `CORR-MIX-1` wird
        // beim Anlegen verworfen.
        $entry = EaEntry::forCurrentBrand()
            ->where('external_id', EaEntnahmeService::externalIdFor((int) $response->json('asset.id'), null, 2026))
            ->firstOrFail();
        $this->assertNull($entry->receipt_no);
        $this->assertSame('Entnahme', $entry->kind_type);
        $this->assertSame('9040', $entry->e1a_code);
        $this->assertSame(108000, (int) $entry->amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_updating_a_mixed_asset_across_the_directory_is_refused_without_writing(): void
    {
        $asset = $this->createAsset([
            'name' => 'Korrektur-Kamera',
            'invoice_no' => 'CORR-UPD-1',
            'business_share' => 55,
        ]);

        $this->assertSame('business', $asset->scope);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $yearsBefore = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->orderBy('year')->get()->toArray();

        // D-131/#289: eine Anteilsänderung, die das Verzeichnis wechseln würde,
        // gehört nicht in den Bearbeitungspfad. Der Wechsel verlangt einen
        // Verzeichniswechsel-Beleg mit Begründung.
        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Korrektur-Kamera',
                'invoice_no' => 'CORR-UPD-1',
                'business_share' => 0,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('Verzeichniswechsel-Beleg', (string) $response->json('error'));
        $this->assertStringContainsString('Begründung', (string) $response->json('error'));

        $fresh = $asset->refresh();
        $this->assertSame('business', $fresh->scope);
        $this->assertSame(55, (int) $fresh->business_share);
        $this->assertSame($yearsBefore, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->orderBy('year')->get()->toArray());
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());

        $this->assertDatabaseMissing('ea_audit_logs', [
            'action' => 'updated',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
    }

    /**
     * D-130 (Repro aus #217): Kauf 2022, 299,12 €, Nutzungsdauer 7 → 3,
     * Betriebsanteil 0 %. Ohne Beleg der Nutzungseinlage gibt es keinen Verbrauch, auf den
     * der Plan laufen könnte: der endliche Festplan aus `linearPlan()` gilt.
     * Die bereits dokumentierten Jahre 2022–2025 bleiben unverändert; jenseits
     * der neuen Nutzungsdauer entstehen keine neuen Zeilen.
     */
    public function test_changing_useful_life_keeps_documented_years_without_nutzungseinlage_beleg(): void
    {
        $this->travelTo('2026-06-15 12:00:00');
        $this->token = $this->tokenFor();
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
        $nutzungseinlageBelegService = app(EaNutzungseinlageBelegService::class);
        foreach ($original->whereIn('year', [2022, 2023, 2024, 2025]) as $row) {
            $nutzungseinlageBelegService->createForYear($asset, $row);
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
            $this->assertSame(0, (int) $row->nutzungseinlage_beleg_cents);
            $this->assertNull($row->nutzungseinlage_beleg_no);
            $this->assertNull($row->nutzungseinlage_beleg_created_at);
        }

        $this->assertSame(0, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)
            ->where('year', '>=', 2026)->count());
    }

    /**
     * D-130/#284: bei einem Betriebsanteil über 0 zählen
     * die kumulierten Belege der Nutzungseinlage, nicht die Nutzungsdauer. Nach einer
     * Verkürzung von 5 auf 3 Jahre bleiben dokumentierte Jahre byte-identisch;
     * der offene Plan schließt am gespeicherten Beleg der Nutzungseinlage an und läuft bis
     * zur Belegsumme weiter.
     */
    public function test_changing_useful_life_keeps_unconsumed_future_year_rows(): void
    {
        $this->travelTo('2026-06-15 12:00:00');
        $this->token = $this->tokenFor();
        $asset = $this->createAsset([
            'name' => 'Repro 226 mit Anteil',
            'invoice_no' => 'CORR-226-30',
            'purchase_date' => '2024-01-15',
            'cost_cents' => 30000,
            'useful_life_years' => 5,
            'business_share' => 30,
        ]);

        $original = $asset->years()->orderBy('year')->get();
        $nutzungseinlageBelegService = app(EaNutzungseinlageBelegService::class);
        foreach ($original->whereIn('year', [2024, 2025]) as $row) {
            $nutzungseinlageBelegService->createForYear($asset, $row);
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
        $this->assertSame(30000, (int) $years->sum('nutzungseinlage_beleg_cents'));
        $this->assertSame(0, (int) $years->last()->book_value_cents);
        // Die neue Jahresrate ist 30000/3 = 10000 ct; der Plan endet erst
        // nach zehn Jahren, nicht nach drei.
        $open = $years->where('year', '>=', 2026);
        $this->assertGreaterThan(0, $open->count());
        $this->assertSame(3000, (int) $open->first()->nutzungseinlage_beleg_cents);
        $this->assertSame(10000, (int) $open->first()->depreciation_cents);
    }

    public function test_updating_an_asset_with_a_booked_year_is_refused_and_changes_nothing(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebuchtes Gut',
            'invoice_no' => 'CORR-BOOKED-1',
            'business_share' => 100,
        ]);

        // #465: Ersteintrag 2025, Buchung 2026 — außerhalb des Eintragejahrs
        // bleibt der D-89-Guard unverändert bestehen.
        $asset->forceFill(['created_at' => '2025-01-15 09:00:00'])->save();

        // #396: das gebuchte Jahr entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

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
                'business_share' => 100,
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

    /**
     * #438: eine reine Namensänderung bleibt nach gebuchten Jahren möglich,
     * ohne Planzeilen, Buchungen oder die Entnahme zu berühren.
     */
    public function test_a_booked_asset_can_be_renamed_without_touching_plan_or_entries(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebuchtes Gut',
            'invoice_no' => 'CORR-RENAME-1',
            'business_share' => 100,
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $yearsBefore = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->orderBy('year')->get()->toArray();
        $entriesBefore = EaEntry::forCurrentBrand()->get()->toArray();

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Umbenannt',
                'invoice_no' => 'CORR-RENAME-1',
                'business_share' => 100,
            ]),
        )->assertOk()->assertJsonPath('asset.name', 'Umbenannt');

        $this->assertSame('Umbenannt', $asset->refresh()->name);
        $this->assertSame(
            $yearsBefore,
            EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)
                ->orderBy('year')->get()->toArray(),
        );
        $this->assertSame($entriesBefore, EaEntry::forCurrentBrand()->get()->toArray());
    }

    public function test_a_booked_asset_rejects_a_rename_combined_with_a_share_change(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebuchtes Gut',
            'invoice_no' => 'CORR-RENAME-2',
            'business_share' => 100,
        ]);

        // #465: Ersteintrag 2025, Buchung 2026 — außerhalb des Eintragejahrs.
        $asset->forceFill(['created_at' => '2025-01-15 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Umbenannt',
                'invoice_no' => 'CORR-RENAME-2',
                'business_share' => 80,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem Jahr', (string) $response->json('error'));
        $this->assertSame('Gebuchtes Gut', $asset->refresh()->name);
        $this->assertSame(100, (int) $asset->business_share);
    }

    public function test_a_booked_asset_rejects_a_rename_combined_with_a_cost_change(): void
    {
        $asset = $this->createAsset([
            'name' => 'Gebuchtes Gut',
            'invoice_no' => 'CORR-RENAME-3',
            'business_share' => 100,
        ]);

        // #465: Ersteintrag 2025, Buchung 2026 — außerhalb des Eintragejahrs.
        $asset->forceFill(['created_at' => '2025-01-15 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Umbenannt',
                'invoice_no' => 'CORR-RENAME-3',
                'cost_cents' => 300000,
                'business_share' => 100,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem Jahr', (string) $response->json('error'));
        $this->assertSame('Gebuchtes Gut', $asset->refresh()->name);
        $this->assertSame(240000, (int) $asset->cost_cents);
    }

    /**
     * D-136: die reine Anteilsänderung bleibt nach gebuchten Jahren möglich.
     * Nur offene Jahreszeilen werden neu geplant; gebuchte Zeilen und die
     * vorhandene Entnahme bleiben byte-identisch. Der Audit trägt bereits die
     * alten Werte und die Monatszuordnung für die spätere Berichtigung.
     */
    public function test_a_pure_share_change_with_a_booked_year_is_allowed_and_audited(): void
    {
        $this->travelTo('2026-05-10 09:00:00');

        $asset = $this->createAsset([
            'name' => 'Anteils-Gut',
            'invoice_no' => 'CORR-SHARE-1',
            'business_share' => 70,
        ]);

        // #396: das gebuchte Jahr entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $booked = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', 2026)
            ->firstOrFail();
        $bookedBefore = $booked->toArray();
        $entriesBefore = EaEntry::forCurrentBrand()->get()->toArray();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Anteils-Gut',
                'invoice_no' => 'CORR-SHARE-1',
                'business_share' => 80,
            ]),
        );

        $response->assertOk()->assertJsonPath('asset.business_share', 80);

        $this->assertSame($bookedBefore, $booked->fresh()->toArray());
        $this->assertSame($entriesBefore, EaEntry::forCurrentBrand()->get()->toArray());

        $audit = EaAuditLog::forCurrentBrand()
            ->where('action', 'updated')
            ->where('subject_type', 'ea_asset')
            ->where('subject_id', $asset->id)
            ->firstOrFail();
        $payload = $audit->payload;

        $this->assertSame(70, (int) $payload['previous_business_share']);
        $this->assertSame(70, (int) $payload['previous_effective_share']);
        $this->assertSame(80, (int) $payload['effective_share']);
        $this->assertSame('business', $payload['previous_scope']);
        $this->assertSame('business', $payload['scope']);
        $this->assertSame(2026, (int) $payload['change_year']);
        $this->assertSame(5, (int) $payload['change_month']);
        // #384/Vertrag §7 + #396: das Audit trägt erst nach der
        // Abschlussvorbereitung eine Nummer. Sie lief oben (sie bucht das
        // Jahr) und hat dem Gut `ANG-2026-0001` gegeben — das Audit führt sie.
        $this->assertSame('ANG-2026-0001', $payload['receipt_no']);
        $this->assertIsInt($payload['amount_delta_cents']);
        $this->assertStringContainsString('70 % auf 80 %', (string) $payload['description']);
        $this->assertContains(['year' => 2027, 'month' => 1], $payload['affected_months']);
        $this->assertContains(['year' => 2026, 'month' => 5], $payload['affected_months']);
    }

    /**
     * D-136: die Anteilsänderung eines Betriebsguts markiert den Januar des
     * Folgejahres, nicht den Dezember der gebuchten AfA. Der Guard ist für
     * diesen Pfad ausgenommen; der Controller markiert mit den Monaten seines
     * Audit-Payloads.
     */
    public function test_a_share_change_dirties_the_effective_january_and_not_the_booked_december(): void
    {
        $this->travelTo('2026-05-10 09:00:00');

        $asset = $this->createAsset([
            'name' => 'AV-Gut',
            'invoice_no' => 'CORR-AV-JAN',
            'purchase_date' => '2025-01-15',
            'business_share' => 70,
        ]);

        // Buchungsjahre beginnen erst 2026; die 2025er AfA wird deshalb wie
        // ein bereits gebuchter Altbestand direkt in der Jahreszeile fixiert.
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2025,
            'month' => 12,
            'day' => 31,
            'direction' => 'expense',
            'kind_type' => 'AfA',
            'category' => 'AfA',
            'description' => 'Jahresabschluss AV 2025',
            'e1a_code' => '9130',
            'business_share' => 100,
            'amount_cents' => 10000,
            'business_amount_cents' => 10000,
            'receipt_no' => 'CORR-AV-BUCHUNG-2025',
        ]);
        $asset->years()->where('year', 2025)->firstOrFail()->forceFill([
            'ea_entry_id' => $entry->id,
            'status' => 'booked',
            'booked_at' => now(),
        ])->save();

        // Beide Monate sind geschlossen und haben einen Nachweis: der
        // Dezember der Buchung und der Januar ihrer betrieblichen Wirkung.
        foreach ([[2025, 12], [2026, 1]] as [$year, $month]) {
            $this->signedMonthlyPdf($year, $month);
            EaMonthlyReport::create([
                'brand' => BrandRegistry::currentId(),
                'year' => $year,
                'month' => $month,
                'status' => 'closed',
                'closed_at' => now(),
            ]);
        }

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'AV-Gut',
                'invoice_no' => 'CORR-AV-JAN',
                'purchase_date' => '2025-01-15',
                'business_share' => 80,
            ]),
        )->assertOk();

        $january = EaMonthlyReport::forCurrentBrand()->where('year', 2026)->where('month', 1)->firstOrFail();
        $december = EaMonthlyReport::forCurrentBrand()->where('year', 2025)->where('month', 12)->firstOrFail();
        $this->assertSame('open', (string) $january->status);
        $this->assertNull($january->closed_at);
        $this->assertSame('closed', (string) $december->status);
        $this->assertNotNull($december->closed_at);

        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->get();
        $this->assertCount(1, $dirtied);
        $payload = $dirtied->firstOrFail()->payload;
        $this->assertSame(2026, (int) $payload['year']);
        $this->assertSame(1, (int) $payload['month']);
        $this->assertContains(['year' => 2026, 'month' => 1], $payload['affected_months']);
        $this->assertNotContains(['year' => 2025, 'month' => 12], $payload['affected_months']);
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

        // #396: das gebuchte Jahr entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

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

        // #396: das gebuchte Jahr entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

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
