<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Reference\EaYear;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Event;
use RuntimeException;

/**
 * #377: der Buchungs-Button entfällt. Eine Anteilsänderung per PUT erzeugt
 * Beleg und 31.12.-Buchung im Hintergrund, aktualisiert er bei offenem
 * Dezember in-place und stellt nach Abschluss einen Änderungsbeleg aus.
 */
final class EaNutzungseinlageAutoBookingSyncApiTest extends EaBookkeepingTestCase
{
    private string $token;

    private int $year;

    protected function setUp(): void
    {
        parent::setUp();
        $this->token = $this->tokenFor();
        $this->year = EaYear::currentOrLast();
    }

    public function test_a_share_change_books_the_december_beleg_without_an_explicit_booking_action(): void
    {
        $asset = $this->createAsset();
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());

        $this->update($asset, 40)->assertOk();

        $plan = $this->planRow($asset);
        $this->assertNotNull($plan->ea_entry_id);
        $this->assertSame('booked', $plan->status);
        // #384: Beleg und Buchung stehen, die Nummer kommt erst aus der Vorbereitung.
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        $this->assertSame(32000, (int) $plan->nutzungseinlage_beleg_cents);
        $this->assertIsInt($plan->nutzungseinlage_beleg_cents);

        $entry = EaEntry::forCurrentBrand()->findOrFail($plan->ea_entry_id);
        $this->assertNull($entry->receipt_no);
        $this->assertSame(32000, (int) $entry->amount_cents);
        $this->assertSame('expense', $entry->direction);
        $this->assertSame('AfA', $entry->kind_type);
        $this->assertSame('9130', $entry->e1a_code);
        $this->assertSame(12, (int) $entry->month);
        $this->assertSame(31, (int) $entry->day);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());

        $this->assertSame(1, $this->prepare()['ne']);
        $this->assertSame('NE-'.$this->year.'-001', $plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame('NE-'.$this->year.'-001', $entry->fresh()->receipt_no);
    }

    public function test_a_second_open_december_change_updates_the_same_number_and_booking(): void
    {
        $asset = $this->createAsset();
        $this->update($asset, 40)->assertOk();

        $before = $this->planRow($asset);
        $entryBefore = EaEntry::forCurrentBrand()->findOrFail($before->ea_entry_id);

        $this->update($asset, 50)->assertOk();

        $after = $this->planRow($asset);
        $this->assertNull($before->nutzungseinlage_beleg_no);
        $this->assertNull($after->nutzungseinlage_beleg_no);
        $this->assertSame((int) $before->ea_entry_id, (int) $after->ea_entry_id);
        $this->assertSame(40000, (int) $after->nutzungseinlage_beleg_cents);
        $this->assertSame(40000, (int) $entryBefore->fresh()->amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', $this->year)
            ->count());

        $this->assertSame(1, $this->prepare()['ne']);
        $this->assertSame('NE-'.$this->year.'-001', $after->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame('NE-'.$this->year.'-001', $entryBefore->fresh()->receipt_no);
    }

    public function test_a_change_after_december_closure_adds_an_amendment_and_keeps_the_original_booking(): void
    {
        $asset = $this->createAsset();
        $this->update($asset, 40)->assertOk();

        $original = $this->planRow($asset)->toArray();
        $originalEntry = EaEntry::forCurrentBrand()->firstOrFail()->toArray();

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $this->year,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->update($asset, 50)->assertOk();

        $this->assertSame($original, $this->planRow($asset)->toArray());
        $this->assertNull($originalEntry['receipt_no']);

        $amendment = EaEntry::forCurrentBrand()->whereNotNull('external_id')->firstOrFail();
        $this->assertNull($amendment->receipt_no);
        $this->assertSame(8000, (int) $amendment->amount_cents);
        $this->assertIsInt($amendment->amount_cents);
        $this->assertSame('expense', $amendment->direction);
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());

        // #384-MEDIUM1: `prepare(Januar)` bei geschlossenem Dezember
        // überspringt die Dezember-Serien (`ne`/`nea` bleiben 0); die
        // `NEÄ`-Nummer vergibt ausschließlich der Berichtigungs-Haken, der
        // Ursprung bleibt ohne nachgezogene Belegnummer.
        $prepared = $this->prepare(1);
        $this->assertSame(0, $prepared['ne']);
        $this->assertSame(0, $prepared['nea']);
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepareForCorrection($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', $amendment->fresh()->receipt_no);
        $originalAfter = EaEntry::forCurrentBrand()->findOrFail($originalEntry['id'])->toArray();
        $originalBefore = $originalEntry;
        unset($originalBefore['receipt_no'], $originalAfter['receipt_no'], $originalBefore['updated_at'], $originalAfter['updated_at']);
        $this->assertSame($originalBefore, $originalAfter);
        $this->assertNull(EaEntry::forCurrentBrand()->findOrFail($originalEntry['id'])->receipt_no);

        // Wiederholter Service-Aufruf derselben Änderung (der PUT mit
        // unverändertem Anteil wird von der bestehenden Validierung abgelehnt):
        // kein zweiter Beleg, keine zweite Buchung, kein zweiter Zählerstand.
        $replay = app(EaNutzungseinlageBookingService::class)
            ->syncAfterShareChange($asset->refresh(), $this->year);
        $this->assertSame('unchanged', $replay['mode']);
        $this->assertSame(0, $replay['entry_delta_cents']);
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());
    }

    /**
     * #374/#377: ein 0-Cent-Beleg aus einer Altzeile ist bereits ausgestellt.
     * Der erste Anteilswechsel per PUT darf seine Nummer nicht durch die
     * Neuerstellung des offenen Plans verlieren. #383 vergibt bei einem frischen
     * 0-%-Gut keine Nummer; die Nummer kommt hier bewusst aus dem Altbestand.
     */
    public function test_a_zero_cent_beleg_keeps_its_legacy_number_across_two_open_december_share_changes(): void
    {
        $asset = $this->createAsset(0);
        $this->planRow($asset)->forceFill([
            'nutzungseinlage_beleg_no' => 'EB-'.$this->year.'-ALT',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
        ])->save();

        $before = $this->planRow($asset);
        $number = $before->nutzungseinlage_beleg_no;
        $this->assertNotNull($number);
        $this->assertSame(0, (int) $before->nutzungseinlage_beleg_cents);
        $this->assertNull($before->ea_entry_id);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());

        // Ein Anteil über 50 % würde den Scope wechseln und ist im
        // Bearbeitungspfad gesperrt (D-131/#289); zwei offene Änderungen
        // bleiben daher innerhalb der Nutzungseinlage.
        $this->update($asset, 40)->assertOk();

        $after = $this->planRow($asset);
        $this->assertSame($number, $after->nutzungseinlage_beleg_no);
        $this->assertSame(32000, (int) $after->nutzungseinlage_beleg_cents);
        $this->assertIsInt($after->nutzungseinlage_beleg_cents);

        $entry = EaEntry::forCurrentBrand()->findOrFail($after->ea_entry_id);
        $entryId = (int) $entry->id;
        $this->assertSame($number, $entry->receipt_no);
        $this->assertSame(32000, (int) $entry->amount_cents);
        $this->assertSame('expense', $entry->direction);
        $this->assertSame(12, (int) $entry->month);
        $this->assertSame(31, (int) $entry->day);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());

        $this->update($asset, 50)->assertOk();

        $again = $this->planRow($asset);
        $this->assertSame($number, $again->nutzungseinlage_beleg_no);
        $this->assertSame($entryId, (int) $again->ea_entry_id);
        $this->assertSame(40000, (int) $again->nutzungseinlage_beleg_cents);
        $this->assertSame(40000, (int) $entry->fresh()->amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    /**
     * #374/#377: nach Abschluss bleibt der Ursprungsbeleg aus einer Altzeile
     * (hier 0 Cent, ungebucht) unverändert; die Anteilsänderung wird als NEÄ
     * über den vollen Betrag gebucht. #383 vergibt bei 0 % keine neue Nummer.
     */
    public function test_a_zero_cent_beleg_after_december_closure_amends_the_full_delta_via_put(): void
    {
        $asset = $this->createAsset(0);
        $this->planRow($asset)->forceFill([
            'nutzungseinlage_beleg_no' => 'EB-'.$this->year.'-ALT',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
        ])->save();

        $before = $this->planRow($asset);
        $number = $before->nutzungseinlage_beleg_no;
        $this->assertNotNull($number);
        $this->assertSame(0, (int) $before->nutzungseinlage_beleg_cents);
        $this->assertNull($before->ea_entry_id);

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $this->year,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->update($asset, 50)->assertOk();

        $after = $this->planRow($asset);
        $this->assertSame($number, $after->nutzungseinlage_beleg_no);
        $this->assertSame(0, (int) $after->nutzungseinlage_beleg_cents);
        $this->assertNull($after->ea_entry_id);

        $amendment = EaEntry::forCurrentBrand()->whereNotNull('external_id')->firstOrFail();
        $this->assertNull($amendment->receipt_no);
        // #384-MEDIUM1: `prepare(Januar)` überspringt die Dezember-Serien;
        // die `NEÄ`-Nummer kommt aus dem Berichtigungs-Haken.
        $this->assertSame(0, $this->prepare(1)['nea']);
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepareForCorrection($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', $amendment->fresh()->receipt_no);
        $this->assertSame(40000, (int) $amendment->amount_cents);
        $this->assertSame('expense', $amendment->direction);
        $this->assertSame(12, (int) $amendment->month);
        $this->assertSame(31, (int) $amendment->day);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    /**
     * #383: genau 0 % erzeugt keinen Eigenbeleg, verbraucht keine Nummer aus
     * `ne`, schreibt keinen Erstellungszeitpunkt und bucht nichts.
     */
    public function test_a_zero_percent_share_creates_no_beleg_number_timestamp_or_booking(): void
    {
        $asset = $this->createAsset(0);

        $plan = $this->planRow($asset);
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        $this->assertNull($plan->nutzungseinlage_beleg_created_at);
        $this->assertNull($plan->ea_entry_id);
        $this->assertSame(0, (int) $plan->nutzungseinlage_beleg_cents);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::whereIn('action', [
            'nutzungseinlage_beleg_created', 'nutzungseinlage_beleg_updated', 'nutzungseinlage_beleg_amended',
        ])->count());
        $this->assertSame(0, (int) EaNumberSequence::whereIn('circle', ['ne', 'nea'])->count());
    }

    /** #383/#384: 5 % erzeugen weiterhin einen Beleg, aber erst die Vorbereitung nummeriert ihn. */
    public function test_a_five_percent_share_creates_a_beleg_numbered_by_preparation(): void
    {
        $asset = $this->createAsset(5);

        $plan = $this->planRow($asset);
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        $this->assertNotNull($plan->nutzungseinlage_beleg_created_at);
        $this->assertSame(5, (int) $plan->usage_percent);
        $this->assertGreaterThan(0, (int) $plan->nutzungseinlage_beleg_cents);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, (int) EaNumberSequence::whereIn('circle', ['ne', 'nea'])->count());

        $this->assertSame(1, $this->prepare()['ne']);
        $this->assertSame('NE-'.$this->year.'-001', $plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /** #383/#384: aus 0 % wird bei 40 % ein Beleg und eine Buchung — die Nummer folgt in der Vorbereitung. */
    public function test_a_later_change_from_zero_to_forty_percent_books_an_unnumbered_beleg(): void
    {
        $asset = $this->createAsset(0);
        $this->assertNull($this->planRow($asset)->nutzungseinlage_beleg_no);

        $this->update($asset, 40)->assertOk();

        $plan = $this->planRow($asset);
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        $this->assertNotNull($plan->nutzungseinlage_beleg_created_at);
        $this->assertNotNull($plan->ea_entry_id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(32000, (int) EaEntry::forCurrentBrand()->firstOrFail()->amount_cents);
        $this->assertNull(EaEntry::forCurrentBrand()->firstOrFail()->receipt_no);

        $this->assertSame(1, $this->prepare()['ne']);
        $this->assertSame('NE-'.$this->year.'-001', $plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame('NE-'.$this->year.'-001', EaEntry::forCurrentBrand()->firstOrFail()->receipt_no);
    }

    /**
     * #383: eine Änderung auf genau 0 % erzeugt weder Nummer noch NEÄ. Die
     * bereits gebuchte 31.12.-Ausgabe bleibt byte-identisch erhalten.
     */
    public function test_changing_a_share_to_zero_creates_no_amendment_and_keeps_the_booking(): void
    {
        $asset = $this->createAsset(30);
        $this->update($asset, 40)->assertOk();
        $originalEntry = EaEntry::forCurrentBrand()->firstOrFail()->toArray();
        $originalNumber = $this->planRow($asset)->nutzungseinlage_beleg_no;

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $this->year,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->update($asset, 0)->assertOk();

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame($originalEntry, EaEntry::forCurrentBrand()->firstOrFail()->toArray());
        $this->assertSame(0, EaEntry::forCurrentBrand()->whereNotNull('external_id')->count());
        $this->assertSame($originalNumber, $this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'nea')->count());
        $this->assertSame(0, EaAuditLog::where('action', 'nutzungseinlage_beleg_amended')->count());
    }

    /**
     * #383 Review: eine 40 %→0 %-Änderung bei offenem Dezember darf keinen
     * positiven Belegbetrag zurücklassen und nichts buchen — weder über den
     * automatischen Sync noch über einen direkten Buchungsaufruf.
     */
    public function test_changing_an_open_share_to_zero_leaves_no_positive_beleg_and_never_books(): void
    {
        $asset = $this->createAsset(40);
        $before = $this->planRow($asset);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertGreaterThan(0, (int) $before->nutzungseinlage_beleg_cents);
        $numberBefore = (string) $before->nutzungseinlage_beleg_no;
        $sequenceBefore = (int) EaNumberSequence::where('circle', 'ne')->where('year', $this->year)->value('current_value');

        $this->update($asset, 0)->assertOk();

        $plan = $this->planRow($asset);
        $this->assertSame(0, (int) $plan->nutzungseinlage_beleg_cents);
        $this->assertNull($plan->ea_entry_id);
        $this->assertSame($numberBefore, (string) $plan->nutzungseinlage_beleg_no);
        $this->assertSame(
            $sequenceBefore,
            (int) EaNumberSequence::where('circle', 'ne')->where('year', $this->year)->value('current_value'),
        );

        app(EaNutzungseinlageBookingService::class)->bookAsset($asset->refresh(), $this->year);

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    /**
     * Die automatische Buchung gehört in denselben Write wie die
     * Anteilsänderung: schlägt der Sync fehl, darf der Anteil nicht gespeichert
     * bleiben und keine Teilbuchung zurückbleiben.
     */
    public function test_a_failing_automatic_sync_rolls_back_the_share_change(): void
    {
        $asset = $this->createAsset(30);

        // Der Buchungsservice und seine Kollaborateure sind final; der
        // Fehler wird daher über das Eloquent-Creating-Event der Buchung
        // ausgelöst, das genau im automatischen Sync feuert.
        EaEntry::creating(static function (): void {
            throw new RuntimeException('sync failed');
        });

        try {
            $this->update($asset, 50)->assertStatus(500);
        } finally {
            Event::forget('eloquent.creating: '.EaEntry::class);
        }

        $this->assertSame(30, (int) $asset->fresh()->business_share);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /** @return array<string, mixed> */
    private function payload(int $share): array
    {
        return [
            'name' => 'Auto-Beleg-Gut',
            'supplier' => 'Lieferant',
            'purchase_date' => $this->year.'-01-15',
            'cost_cents' => 240000,
            'asset_kind' => 'movable',
            'useful_life_years' => 3,
            'business_share' => $share,
            'method' => 'linear',
        ];
    }

    private function createAsset(int $share = 30): EaAsset
    {
        $id = $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets', $this->payload($share))
            ->assertCreated()
            ->json('asset.id');

        return EaAsset::forCurrentBrand()->findOrFail($id);
    }

    private function update(EaAsset $asset, int $share)
    {
        return $this->withHeaders($this->bearer($this->token))
            ->putJson('/api/management/ea/assets/'.$asset->id, $this->payload($share));
    }

    private function planRow(EaAsset $asset): EaAssetYear
    {
        return EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', $this->year)
            ->firstOrFail();
    }

    /** @return array<string, int> */
    private function prepare(?int $month = null): array
    {
        return app(EaClosingPreparationService::class)->prepare($this->year, $month);
    }
}
