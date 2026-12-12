<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BrandRegistry;

/**
 * #465 (Eintragejahr-Ausnahme von D-89): ein Einzelgut, dessen gebuchte
 * Jahre sämtlich im Jahr seiner Ersteintragung (`created_at`) liegen,
 * bleibt bis zum Abschluss des Eintragejahr-Dezembers voll editierbar.
 * Die gebuchte Eintragejahr-Zeile behält ihre `EaEntry` (gleiche ID) mit
 * umgeschriebenem Betrag; Retro-Zeilen vor dem Eintragejahr werden mit
 * neu geplant. Dezember-Sperre, gebuchte Zeile außerhalb des
 * Eintragejahrs, Änderungsbelege, Verzeichnis- und Methodenwechsel
 * bleiben gesperrt — beidseitig (`business` + `nutzungseinlage`).
 */
class EaAssetEntryYearExceptionTest extends EaBookkeepingTestCase
{
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->token = $this->tokenFor();
    }

    /**
     * Retro-Fall der Nutzungseinlage: Kauf 2021 (Halbjahr), Ersteintrag
     * 2026, gebuchte 2026-Zeile. Nutzungsdauer 5 → 10 und Kosten
     * 120000 → 200000: Gesamtplan ab 2021 neu, Eintragejahr-Zeile mit
     * gleicher EaEntry und neuem Belegbetrag.
     */
    public function test_retro_nutzungseinlage_can_be_fully_edited_in_its_entry_year(): void
    {
        $asset = $this->createAsset([
            'name' => 'Retro-Gut',
            'purchase_date' => '2021-08-15',
            'cost_cents' => 120000,
            'useful_life_years' => 5,
            'business_share' => 40,
        ]);
        $asset->forceFill(['created_at' => '2026-02-10 09:00:00'])->save();

        $retroBefore = $asset->years()->where('year', 2022)->firstOrFail();
        $this->assertSame(24000, (int) $retroBefore->depreciation_cents);

        $booked = app(EaNutzungseinlageBookingService::class)->bookAsset($asset, 2026);
        $entryId = (int) $booked['entry']->id;
        $this->assertSame(9600, (int) $booked['entry']->amount_cents);

        $bookedBefore = $asset->years()->where('year', 2026)->firstOrFail();
        $belegCreatedAtBefore = $bookedBefore->nutzungseinlage_beleg_created_at;
        // Redo N4: die Herkunft einer übernommenen Zeile überlebt den
        // Snapshot/Restore der Ausnahme.
        $bookedBefore->forceFill(['carry_over_from_year' => 2025])->save();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 200000,
                'useful_life_years' => 10,
                'business_share' => 40,
            ]),
        );

        $response->assertOk()->assertJsonPath('asset.useful_life_years', 10);
        $response->assertJsonPath('asset.cost_cents', 200000);
        $this->assertStringStartsWith('2026-02-10', (string) $response->json('asset.created_at'));

        // Gebuchte Eintragejahr-Zeile: gleiche EaEntry, neuer Planbetrag
        // (200000/10 = 20000 ct AfA, 40 % Beleg = 8000 ct).
        $row2026 = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame('booked', $row2026->status);
        $this->assertSame($entryId, (int) $row2026->ea_entry_id);
        $this->assertSame(20000, (int) $row2026->depreciation_cents);
        $this->assertSame(8000, (int) $row2026->nutzungseinlage_beleg_cents);
        $this->assertTrue($belegCreatedAtBefore->equalTo($row2026->nutzungseinlage_beleg_created_at));
        $this->assertSame(2025, (int) $row2026->carry_over_from_year);

        $entry = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame(8000, (int) $entry->amount_cents);
        $this->assertSame(8000, (int) $entry->business_amount_cents);

        // Retro-Zeilen vor dem Eintragejahr sind mit neu geplant.
        $row2021 = $asset->years()->where('year', 2021)->firstOrFail();
        $this->assertSame(10000, (int) $row2021->depreciation_cents);
        $this->assertSame(4000, (int) $row2021->nutzungseinlage_beleg_cents);

        $row2022 = $asset->years()->where('year', 2022)->firstOrFail();
        $this->assertSame(20000, (int) $row2022->depreciation_cents);
        $this->assertTrue($retroBefore->nutzungseinlage_beleg_created_at->equalTo($row2022->nutzungseinlage_beleg_created_at));

        // Der Verbrauchsplan endet bei kumulierten Belegen = Kosten mit
        // gekappter Schlusszeile (2046: 4000 ct Beleg auf 9999 ct AfA —
        // der kleinste Ganzcent-Betrag, dessen 40-%-Anteil 4000 ergibt).
        $years = $asset->years()->orderBy('year')->get();
        $this->assertSame(200000, (int) $years->sum('nutzungseinlage_beleg_cents'));
        $last = $years->last();
        $this->assertSame(2046, (int) $last->year);
        $this->assertSame(4000, (int) $last->nutzungseinlage_beleg_cents);
        $this->assertSame(9999, (int) $last->depreciation_cents);
    }

    /**
     * Business-Fall: Kauf und Ersteintrag 2026, Abschlussvorbereitung
     * bucht 2026 (Halbjahr). Nutzungsdauer 3 → 4 schreibt Plan, Schluss-
     * Halbjahr und Buchungsbetrag um — gleiche EaEntry.
     */
    public function test_business_asset_booked_in_entry_year_can_change_cost_and_life(): void
    {
        $asset = $this->createAsset([
            'name' => 'Betriebs-Gut',
            'purchase_date' => '2026-08-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
        ]);
        $asset->forceFill(['created_at' => '2026-03-01 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $bookedBefore = $asset->years()->where('year', 2026)->firstOrFail();
        $entryId = (int) $bookedBefore->ea_entry_id;
        $this->assertSame(40000, (int) EaEntry::forCurrentBrand()->findOrFail($entryId)->amount_cents);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Betriebs-Gut',
                'purchase_date' => '2026-08-15',
                'cost_cents' => 240000,
                'useful_life_years' => 4,
                'business_share' => 100,
            ]),
        );

        $response->assertOk()->assertJsonPath('asset.useful_life_years', 4);
        $this->assertStringStartsWith('2026-03-01', (string) $response->json('asset.created_at'));

        $row2026 = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame('booked', $row2026->status);
        $this->assertSame($entryId, (int) $row2026->ea_entry_id);
        $this->assertSame(30000, (int) $row2026->depreciation_cents);
        $this->assertSame(30000, (int) $row2026->business_use_cents);

        $entry = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame(30000, (int) $entry->amount_cents);
        $this->assertSame(30000, (int) $entry->business_amount_cents);

        // Schluss-Halbjahr des neuen Plans: 2030 mit dem halben Jahressatz
        // (240000 − 30000 − 3 × 60000 = 30000, 1-ct-Rest bleibt).
        $stub = $asset->years()->where('year', 2030)->firstOrFail();
        $this->assertSame(29999, (int) $stub->depreciation_cents);
        $this->assertSame(1, (int) $stub->book_value_cents);
    }

    public function test_closed_entry_year_december_blocks_a_nutzungseinlage_edit(): void
    {
        $asset = $this->bookedRetroNutzungseinlage();
        $this->closeDecember(2026);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 200000,
                'useful_life_years' => 10,
                'business_share' => 40,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('Dezember des Eintragejahrs', (string) $response->json('error'));
        $this->assertSame(5, (int) $asset->refresh()->useful_life_years);
    }

    public function test_closed_entry_year_december_blocks_a_business_edit(): void
    {
        $asset = $this->createAsset([
            'name' => 'Betriebs-Gut',
            'purchase_date' => '2026-08-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
        ]);
        $asset->forceFill(['created_at' => '2026-03-01 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $this->closeDecember(2026);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Betriebs-Gut',
                'purchase_date' => '2026-08-15',
                'cost_cents' => 300000,
                'useful_life_years' => 4,
                'business_share' => 100,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('Dezember des Eintragejahrs', (string) $response->json('error'));
        $this->assertSame(240000, (int) $asset->refresh()->cost_cents);
    }

    /**
     * D-89-Bestand: eine gebuchte Zeile außerhalb des Eintragejahrs
     * sperrt den Voll-Edit weiterhin.
     */
    public function test_booked_year_outside_the_entry_year_stays_blocked(): void
    {
        $asset = $this->createAsset([
            'name' => 'Alt-Gut',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
        ]);
        $asset->forceFill(['created_at' => '2025-01-15 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Alt-Gut',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 300000,
                'useful_life_years' => 3,
                'business_share' => 100,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem Jahr', (string) $response->json('error'));
        $this->assertSame(240000, (int) $asset->refresh()->cost_cents);
    }

    /**
     * D-131 bleibt: die Ausnahme öffnet kein Verzeichniswechsel per PUT.
     */
    public function test_scope_change_via_put_stays_blocked_under_the_exception(): void
    {
        $asset = $this->bookedRetroNutzungseinlage();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 120000,
                'useful_life_years' => 5,
                'business_share' => 80,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('Verzeichniswechsel-Beleg', (string) $response->json('error'));
        $this->assertSame(40, (int) $asset->refresh()->business_share);
    }

    /**
     * Der Methodenwechsel ist nicht Teil der Ausnahme (#465 Punkt 3):
     * degressiv → linear per PUT bleibt unter der Ausnahme gesperrt.
     */
    public function test_method_switch_is_not_part_of_the_entry_year_exception(): void
    {
        $asset = $this->createAsset([
            'name' => 'Degressiv-Gut',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'degressive',
            'degressive_rate' => 3000,
        ]);
        $asset->forceFill(['created_at' => '2026-03-01 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Degressiv-Gut',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 300000,
                'useful_life_years' => 5,
                'business_share' => 100,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('Abschreibungsmethode', (string) $response->json('error'));

        $fresh = $asset->refresh();
        $this->assertSame('degressive', $fresh->method);
        $this->assertSame(240000, (int) $fresh->cost_cents);
    }

    /**
     * Ein ausgestellter Änderungsbeleg der Nutzungseinlage sperrt die
     * Ausnahme — der Ursprung bleibt unveränderlich (#377-Prädikat).
     */
    public function test_existing_amendment_blocks_the_entry_year_exception(): void
    {
        $asset = $this->bookedRetroNutzungseinlage();

        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 12, 'day' => 31,
            'direction' => 'expense', 'kind_type' => 'AfA', 'category' => 'AfA',
            'description' => 'Änderungsbeleg Nutzungseinlage Retro-Gut 2026',
            'e1a_code' => '9130', 'business_share' => 100,
            'amount_cents' => 1000, 'business_amount_cents' => 1000,
            'external_id' => EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.$asset->id.':2026:9600:10600:0',
        ]);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 200000,
                'useful_life_years' => 10,
                'business_share' => 40,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem Jahr', (string) $response->json('error'));
        $this->assertSame(5, (int) $asset->refresh()->useful_life_years);
    }

    /**
     * Löschen bleibt auch in der Eintragejahr-Konstellation gesperrt.
     */
    public function test_delete_stays_blocked_in_the_entry_year_constellation(): void
    {
        $asset = $this->bookedRetroNutzungseinlage();

        $response = $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id);

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem AfA-Jahr', (string) $response->json('error'));
        $this->assertDatabaseHas('ea_assets', ['id' => $asset->id]);
    }

    /**
     * Redo F1: die betriebliche Buchung friert die `e1a_code` aus der
     * Kategorie beim Buchen ein — ein Kategoriewechsel unter der
     * Ausnahme schreibt sie an derselben EaEntry mit um.
     */
    public function test_category_change_updates_the_booked_entry_e1a_code(): void
    {
        $asset = $this->createAsset([
            'name' => 'Kategorie-Gut',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'category' => 'Laptop',
        ]);
        $asset->forceFill(['created_at' => '2026-03-01 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $bookedBefore = $asset->years()->where('year', 2026)->firstOrFail();
        $entryId = (int) $bookedBefore->ea_entry_id;
        $entryBefore = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame('9130', $entryBefore->e1a_code);
        $this->assertSame(80000, (int) $entryBefore->amount_cents);

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Kategorie-Gut',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 300000,
                'useful_life_years' => 3,
                'business_share' => 100,
                'category' => 'E1B 9500 - Werbungskosten Vermietung',
            ]),
        )->assertOk();

        $entry = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame(100000, (int) $entry->amount_cents);
        $this->assertSame('E1B 9500', $entry->e1a_code);

        $audit = EaAuditLog::forCurrentBrand()
            ->where('action', 'nutzungseinlage_beleg_updated')
            ->where('subject_type', 'ea_asset')
            ->where('subject_id', $asset->id)
            ->firstOrFail();
        $this->assertSame(80000, (int) $audit->payload['previous_amount_cents']);
        $this->assertSame(100000, (int) $audit->payload['amount_cents']);
        $this->assertSame('9130', $audit->payload['previous_e1a_code']);
        $this->assertSame('E1B 9500', $audit->payload['e1a_code']);
    }

    /**
     * General MEDIUM-1/#465 redo F8: eine Anteilsänderung unter der
     * Ausnahme schreibt die Buchung genau einmal um — kein
     * Änderungsbeleg, keine zweite Buchung; der Vorher-Betrag steht im
     * Audit des Buchungsservice (F2).
     */
    public function test_share_change_under_exception_rewrites_once_without_amendment(): void
    {
        $asset = $this->bookedRetroNutzungseinlage();
        $bookedBefore = $asset->years()->where('year', 2026)->firstOrFail();
        $entryId = (int) $bookedBefore->ea_entry_id;
        $this->assertSame(9600, (int) EaEntry::forCurrentBrand()->findOrFail($entryId)->amount_cents);

        // Kostenänderung dazu: die reine Anteilsänderung liefe über den
        // D-136-Pfad und nicht über die Ausnahme.
        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 200000,
                'useful_life_years' => 5,
                'business_share' => 45,
            ]),
        )->assertOk();

        $row2026 = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame($entryId, (int) $row2026->ea_entry_id);
        $this->assertSame('booked', $row2026->status);
        $this->assertSame(18000, (int) $row2026->nutzungseinlage_beleg_cents);

        $entry = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame(18000, (int) $entry->amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.'%')
            ->count());

        $audit = EaAuditLog::forCurrentBrand()
            ->where('action', 'nutzungseinlage_beleg_updated')
            ->where('subject_type', 'ea_asset')
            ->where('subject_id', $asset->id)
            ->firstOrFail();
        $this->assertSame(9600, (int) $audit->payload['previous_amount_cents']);
        $this->assertSame(18000, (int) $audit->payload['amount_cents']);
    }

    /**
     * General MEDIUM-1 (Eintragejahr vor dem laufenden Buchungsjahr):
     * der Share-Sync wird unter der Ausnahme vollständig übersprungen —
     * keine Buchung des laufenden Jahrs als Seiteneffekt (F8).
     */
    public function test_share_change_under_exception_with_earlier_entry_year(): void
    {
        $asset = $this->createAsset([
            'name' => 'Alt-Retro-Gut',
            'purchase_date' => '2021-08-15',
            'cost_cents' => 120000,
            'useful_life_years' => 5,
            'business_share' => 40,
        ]);
        $asset->forceFill(['created_at' => '2024-02-10 09:00:00'])->save();

        $booked = app(EaNutzungseinlageBookingService::class)->bookAsset($asset, 2024);
        $entryId = (int) $booked['entry']->id;
        $this->assertSame(9600, (int) $booked['entry']->amount_cents);

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Alt-Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 200000,
                'useful_life_years' => 5,
                'business_share' => 45,
            ]),
        )->assertOk();

        $row2024 = $asset->years()->where('year', 2024)->firstOrFail();
        $this->assertSame($entryId, (int) $row2024->ea_entry_id);
        $this->assertSame(18000, (int) $row2024->nutzungseinlage_beleg_cents);
        $this->assertSame(18000, (int) EaEntry::forCurrentBrand()->findOrFail($entryId)->amount_cents);

        // Keine zweite Buchung (laufendes Jahr) und kein Änderungsbeleg.
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.'%')
            ->count());
    }

    /**
     * General MEDIUM-2: Anschaffungsdatum über die Halbjahresgrenze —
     * der Plan folgt dem neuen Kaufmonat (erste Jahreshälfte fällt weg),
     * die Eintragejahr-Buchung wird auf den neuen Halbjahresbetrag
     * umgeschrieben.
     */
    public function test_purchase_date_move_across_half_year_boundary_replans(): void
    {
        $asset = $this->createAsset([
            'name' => 'Halbjahr-Gut',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
        ]);
        $asset->forceFill(['created_at' => '2026-03-01 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $bookedBefore = $asset->years()->where('year', 2026)->firstOrFail();
        $entryId = (int) $bookedBefore->ea_entry_id;
        $this->assertSame(80000, (int) $bookedBefore->depreciation_cents);

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Halbjahr-Gut',
                'purchase_date' => '2026-08-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 100,
            ]),
        )->assertOk();

        $row2026 = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame('booked', $row2026->status);
        $this->assertSame($entryId, (int) $row2026->ea_entry_id);
        $this->assertSame(40000, (int) $row2026->depreciation_cents);
        $this->assertSame(40000, (int) EaEntry::forCurrentBrand()->findOrFail($entryId)->amount_cents);

        $this->assertSame(80000, (int) $asset->years()->where('year', 2027)->firstOrFail()->depreciation_cents);
        $this->assertSame(39999, (int) $asset->years()->where('year', 2029)->firstOrFail()->depreciation_cents);
    }

    /**
     * General LOW-1: endet der neue Plan vor dem Eintragejahr, schlägt
     * der Edit fail closed fehl — Stamm, Zeilen und Buchung bleiben
     * byte-identisch.
     */
    public function test_edit_without_entry_year_row_in_new_plan_fails_closed(): void
    {
        $asset = $this->createAsset([
            'name' => 'Kurz-Gut',
            'purchase_date' => '2021-01-15',
            'cost_cents' => 120000,
            'useful_life_years' => 5,
            'business_share' => 40,
        ]);
        $asset->forceFill(['created_at' => '2026-02-10 09:00:00'])->save();

        $booked = app(EaNutzungseinlageBookingService::class)->bookAsset($asset, 2026);
        $entryId = (int) $booked['entry']->id;

        $yearsBefore = $asset->years()->orderBy('year')->get()->toArray();
        $entryBefore = EaEntry::forCurrentBrand()->findOrFail($entryId)->toArray();

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Kurz-Gut',
                'purchase_date' => '2021-01-15',
                'cost_cents' => 120000,
                'useful_life_years' => 2,
                'business_share' => 40,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('Eintragejahr', (string) $response->json('message'));

        $this->assertSame(5, (int) $asset->refresh()->useful_life_years);
        $this->assertSame($yearsBefore, $asset->years()->orderBy('year')->get()->toArray());
        $this->assertSame($entryBefore, EaEntry::forCurrentBrand()->findOrFail($entryId)->toArray());
    }

    /**
     * Redo F4/R2-M1: der Wechsel auf genau 0 % unter der Ausnahme folgt
     * dem 0-%-Noop-Vertrag für die Buchung (Betrag bleibt), aber ein
     * bereits ausgestellter Beleg bleibt unverändert (#383) — Nummer
     * und Erstellungszeitpunkt werden mit wiederhergestellt, nur der
     * neu geplante Belegbetrag ist 0; der Edit gelingt mit dem 0-%-Plan.
     */
    public function test_zero_share_under_exception_leaves_booked_entry_untouched(): void
    {
        $asset = $this->bookedRetroNutzungseinlage();
        $bookedBefore = $asset->years()->where('year', 2026)->firstOrFail();
        $entryId = (int) $bookedBefore->ea_entry_id;
        $belegCreatedAtBefore = $bookedBefore->nutzungseinlage_beleg_created_at;
        $bookedBefore->forceFill(['nutzungseinlage_beleg_no' => 'NE-2026-9999'])->save();

        $retroBefore = $asset->years()->where('year', 2022)->firstOrFail();
        $retroCreatedAtBefore = $retroBefore->nutzungseinlage_beleg_created_at;
        $retroBefore->forceFill(['nutzungseinlage_beleg_no' => 'NE-2022-1111'])->save();

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Retro-Gut',
                'purchase_date' => '2021-08-15',
                'cost_cents' => 200000,
                'useful_life_years' => 5,
                'business_share' => 0,
            ]),
        )->assertOk()->assertJsonPath('asset.business_share', 0);

        $entry = EaEntry::forCurrentBrand()->findOrFail($entryId);
        $this->assertSame(9600, (int) $entry->amount_cents);

        $row2026 = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame('booked', $row2026->status);
        $this->assertSame($entryId, (int) $row2026->ea_entry_id);
        // 0-%-Festplan: 2026 ist die Schlusszeile (Restbuchwert − 1 ct).
        $this->assertSame(19999, (int) $row2026->depreciation_cents);
        $this->assertSame(0, (int) $row2026->nutzungseinlage_beleg_cents);
        $this->assertSame('NE-2026-9999', $row2026->nutzungseinlage_beleg_no);
        $this->assertTrue($belegCreatedAtBefore->equalTo($row2026->nutzungseinlage_beleg_created_at));

        $row2022 = $asset->years()->where('year', 2022)->firstOrFail();
        $this->assertSame('NE-2022-1111', $row2022->nutzungseinlage_beleg_no);
        $this->assertTrue($retroCreatedAtBefore->equalTo($row2022->nutzungseinlage_beleg_created_at));
    }

    /**
     * Redo F5: ein Artenwechsel umgeht das Methodenwechsel-Verbot nicht —
     * degressiv-beweglich → Gebäude bleibt unter der Ausnahme gesperrt.
     */
    public function test_kind_change_under_exception_stays_blocked(): void
    {
        $asset = $this->createAsset([
            'name' => 'Degressiv-Gut',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'degressive',
            'degressive_rate' => 3000,
        ]);
        $asset->forceFill(['created_at' => '2026-03-01 09:00:00'])->save();

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Degressiv-Gut',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 5,
                'business_share' => 100,
                'asset_kind' => 'building',
                'building_rate_per_10000' => 250,
            ]),
        );

        $response->assertUnprocessable();
        $this->assertStringContainsString('gebuchtem Jahr', (string) $response->json('error'));

        $fresh = $asset->refresh();
        $this->assertSame('movable', $fresh->asset_kind);
        $this->assertSame('degressive', $fresh->method);
    }

    /**
     * Setzt das Retro-Gut der übrigen Tests auf: Kauf 2021-08-15,
     * 120000 ct, 5 Jahre, 40 %; Ersteintrag 2026; 2026 gebucht (9600 ct).
     */
    private function bookedRetroNutzungseinlage(): EaAsset
    {
        $asset = $this->createAsset([
            'name' => 'Retro-Gut',
            'purchase_date' => '2021-08-15',
            'cost_cents' => 120000,
            'useful_life_years' => 5,
            'business_share' => 40,
        ]);
        $asset->forceFill(['created_at' => '2026-02-10 09:00:00'])->save();

        app(EaNutzungseinlageBookingService::class)->bookAsset($asset, 2026);

        return $asset->refresh();
    }

    private function closeDecember(int $year): void
    {
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $year,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Testgut',
            'invoice_no' => 'ENTRY-YEAR-1',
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
