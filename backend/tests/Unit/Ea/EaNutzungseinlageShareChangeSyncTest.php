<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaNutzungseinlageBelegService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * #377: Beleg und 31.12.-Buchung einer Nutzungseinlage folgen der
 * Anteilsänderung. Offener Dezember = In-place mit gleicher Nummer,
 * geschlossener Dezember = Änderungsbeleg mit Delta-Buchung. Alles in
 * ganzen Cent, ohne neues Schema und ohne zweiten Belegkreis.
 */
final class EaNutzungseinlageShareChangeSyncTest extends TestCase
{
    use RefreshDatabase;

    private EaNutzungseinlageBookingService $service;

    private int $year;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::clearCache();
        BrandRegistry::set(Brand::B2B);
        $this->year = EaYear::currentOrLast();
        $this->service = new EaNutzungseinlageBookingService;
    }

    protected function tearDown(): void
    {
        BrandRegistry::set(Brand::B2B);
        parent::tearDown();
    }

    public function test_the_beleg_service_exposes_the_same_sync_api(): void
    {
        $asset = $this->asset(30);
        $this->plan($asset, 30);

        $result = (new EaNutzungseinlageBelegService)->syncAfterShareChange($asset, $this->year);

        $this->assertSame('created', $result['mode']);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_open_december_creates_once_and_updates_the_same_beleg_and_booking_in_place(): void
    {
        $asset = $this->asset(30);
        $plan = $this->plan($asset, 30);

        $created = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('created', $created['mode']);
        // #384: Anlage und Buchung entstehen ohne Nummer.
        $this->assertNull($created['beleg']['nutzungseinlage_beleg_no']);
        $this->assertSame(3000, $created['beleg']['nutzungseinlage_beleg_cents']);
        $this->assertIsInt($created['beleg']['nutzungseinlage_beleg_cents']);
        $original = EaEntry::forCurrentBrand()->firstOrFail();
        $this->assertSame(3000, (int) $original->amount_cents);
        $this->assertSame('expense', $original->direction);
        $this->assertNull($original->receipt_no);

        $asset->forceFill(['business_share' => 40])->save();
        $updated = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('updated', $updated['mode']);
        $this->assertSame(1000, $updated['entry_delta_cents']);
        $this->assertIsInt($updated['entry_delta_cents']);
        $this->assertNull($updated['beleg']['nutzungseinlage_beleg_no']);
        $this->assertSame(4000, $updated['beleg']['nutzungseinlage_beleg_cents']);

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame((int) $original->id, (int) EaEntry::forCurrentBrand()->firstOrFail()->id);
        $this->assertSame(4000, (int) EaEntry::forCurrentBrand()->firstOrFail()->amount_cents);
        $this->assertSame(1, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());
        $this->assertNull($plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame(1, EaAuditLog::where('action', 'nutzungseinlage_beleg_created')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'nutzungseinlage_beleg_updated')->count());

        // Erst die Vorbereitung vergibt genau eine Nummer und zieht sie in die
        // bereits vorhandene Buchung nach.
        $prepared = app(EaClosingPreparationService::class)->prepare($this->year, 1);
        $this->assertSame(1, $prepared['ne']);
        $this->assertSame('NE-'.$this->year.'-001', $plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame('NE-'.$this->year.'-001', EaEntry::forCurrentBrand()->firstOrFail()->receipt_no);
        $this->assertSame(0, app(EaClosingPreparationService::class)->prepare($this->year, 1)['ne']);
    }

    public function test_a_repeated_call_without_a_share_change_is_a_noop(): void
    {
        $asset = $this->asset(30);
        $this->plan($asset, 30);

        $this->service->syncAfterShareChange($asset, $this->year);
        $again = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('unchanged', $again['mode']);
        $this->assertSame(0, $again['entry_delta_cents']);
        $this->assertNull($again['amendment_no']);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    public function test_closed_december_keeps_the_original_row_and_booking_and_amends_the_delta(): void
    {
        $asset = $this->asset(30);
        $plan = $this->plan($asset, 30);
        $this->service->syncAfterShareChange($asset, $this->year);

        $originalPlan = $plan->fresh()->toArray();
        $originalEntry = EaEntry::forCurrentBrand()->firstOrFail()->toArray();
        $this->closeDecember();

        $asset->forceFill(['business_share' => 40])->save();
        $amended = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('amended', $amended['mode']);
        $this->assertNull($amended['amendment_no']);
        $this->assertSame(1000, $amended['entry_delta_cents']);
        $this->assertIsInt($amended['entry_delta_cents']);

        $this->assertSame($originalPlan, $plan->fresh()->toArray());
        $this->assertSame($originalEntry, EaEntry::forCurrentBrand()->findOrFail($originalEntry['id'])->toArray());
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());

        $delta = EaEntry::forCurrentBrand()->whereNotNull('external_id')->firstOrFail();
        $this->assertSame('expense', $delta->direction);
        $this->assertSame(1000, (int) $delta->amount_cents);
        $this->assertNull($delta->receipt_no);
        $this->assertSame('9130', $delta->e1a_code);
        $this->assertSame(100, (int) $delta->business_share);
        $this->assertSame(12, (int) $delta->month);
        $this->assertSame(31, (int) $delta->day);
        $this->assertSame(1, EaAuditLog::where('action', 'nutzungseinlage_beleg_amended')->count());

        // Ein Replay desselben Schritts erzeugt weder Nummer noch Buchung.
        $replay = $this->service->syncAfterShareChange($asset, $this->year);
        $this->assertSame('unchanged', $replay['mode']);
        $this->assertSame(0, $replay['entry_delta_cents']);
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaAuditLog::where('action', 'nutzungseinlage_beleg_amended')->count());

        $this->assertSame(1, $this->service->allocateAmendments($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', $delta->fresh()->receipt_no);
        $this->assertSame(0, $this->service->allocateAmendments($this->year));
    }

    public function test_a_closed_december_without_a_booking_books_the_original_and_amends_the_delta(): void
    {
        $asset = $this->asset(30);
        $plan = $this->plan($asset, 30);
        $this->closeDecember();
        $asset->forceFill(['business_share' => 40])->save();

        $result = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('amended', $result['mode']);
        $this->assertSame(1000, $result['entry_delta_cents']);
        $this->assertNull($plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame(3000, (int) $plan->fresh()->nutzungseinlage_beleg_cents);

        $entries = EaEntry::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(2, $entries);
        $this->assertSame(3000, (int) $entries[0]->amount_cents);
        $this->assertNull($entries[0]->receipt_no);
        $this->assertSame(1000, (int) $entries[1]->amount_cents);
        $this->assertNull($entries[1]->receipt_no);

        // #384-MEDIUM1: `prepare(Januar)` bei geschlossenem Dezember
        // überspringt `ne`/`nea`; der Berichtigungs-Haken nummeriert nur
        // die Änderung — Ursprung und Jahreszeile bleiben ohne Nummer.
        $prepared = app(EaClosingPreparationService::class)->prepare($this->year, 1);
        $this->assertSame(0, $prepared['ne']);
        $this->assertSame(0, $prepared['nea']);
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepareForCorrection($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', EaEntry::forCurrentBrand()->findOrFail($entries[1]->id)->receipt_no);
        $this->assertNull($plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertNull(EaEntry::forCurrentBrand()->findOrFail($entries[0]->id)->receipt_no);
    }

    /**
     * Zwei parallele Anteilsänderungen: der Stamm steht in der Datenbank
     * bereits auf 50 %, der Aufrufer hält noch den Anteil 40 % seines eigenen
     * Requests. Der Delta darf nicht aus dem veralteten Objekt berechnet
     * werden, sonst entsteht eine zweite Buchung gegen denselben Ursprung.
     */
    public function test_a_stale_share_is_corrected_from_the_locked_database_state(): void
    {
        $asset = $this->asset(30);
        $this->plan($asset, 30);
        $this->closeDecember();

        $stale = $asset->fresh();
        $asset->forceFill(['business_share' => 50])->save();
        $stale->forceFill(['business_share' => 40]);

        $result = $this->service->syncAfterShareChange($stale, $this->year);

        $this->assertSame('amended', $result['mode']);
        $this->assertSame(2000, $result['entry_delta_cents']);
        $this->assertNull($result['amendment_no']);
        $this->assertIsInt($result['entry_delta_cents']);

        $entries = EaEntry::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(2, $entries);
        $this->assertSame(3000, (int) $entries[0]->amount_cents);
        $this->assertSame(2000, (int) $entries[1]->amount_cents);
        $this->assertSame(5000, (int) $entries->sum('amount_cents'));
        $this->assertStringContainsString(':3000:5000', (string) $entries[1]->external_id);
        $this->assertSame(1, $this->service->allocateAmendments($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', $entries[1]->fresh()->receipt_no);

        // Ein Replay mit demselben veralteten Objekt bleibt idempotent: nach
        // der Sperre ist der Zielbetrag bereits erreicht.
        $replay = $this->service->syncAfterShareChange($stale, $this->year);
        $this->assertSame('unchanged', $replay['mode']);
        $this->assertSame(0, $replay['entry_delta_cents']);
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());
    }

    /**
     * #377: eine Umkehrung darf die Wiederholung derselben Anteilsänderung
     * nicht als Replay unterdrücken. Der Zähler im Schlüssel unterscheidet
     * 3000 → 4000 nach der Rückkehr zu 3000 von der ersten Erhöhung.
     */
    public function test_a_reversed_transition_is_amended_again_and_a_direct_replay_stays_idempotent(): void
    {
        $asset = $this->asset(30);
        $this->plan($asset, 30);
        $this->service->syncAfterShareChange($asset, $this->year);
        $this->closeDecember();

        $asset->forceFill(['business_share' => 40])->save();
        $first = $this->service->syncAfterShareChange($asset, $this->year);
        $this->assertSame('amended', $first['mode']);
        $this->assertSame(1000, $first['entry_delta_cents']);

        $asset->forceFill(['business_share' => 30])->save();
        $back = $this->service->syncAfterShareChange($asset, $this->year);
        $this->assertSame('amended', $back['mode']);
        $this->assertSame(-1000, $back['entry_delta_cents']);

        $asset->forceFill(['business_share' => 40])->save();
        $again = $this->service->syncAfterShareChange($asset, $this->year);
        $this->assertSame('amended', $again['mode']);
        $this->assertSame(1000, $again['entry_delta_cents']);
        $this->assertNull($again['amendment_no']);

        $entries = EaEntry::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(4, $entries);
        $this->assertSame([3000, 1000, -1000, 1000], $entries->map(
            static fn (EaEntry $entry): int => $entry->direction === 'income'
                ? -(int) $entry->amount_cents : (int) $entry->amount_cents,
        )->all());
        $this->assertSame(4000, (int) $entries->where('direction', 'expense')->sum('amount_cents')
            - (int) $entries->where('direction', 'income')->sum('amount_cents'));
        $this->assertSame(3, $this->service->allocateAmendments($this->year));
        $this->assertSame([
            'NEÄ-'.$this->year.'-001',
            'NEÄ-'.$this->year.'-002',
            'NEÄ-'.$this->year.'-003',
        ], EaEntry::forCurrentBrand()->whereNotNull('external_id')->orderBy('id')
            ->pluck('receipt_no')->all());

        $replay = $this->service->syncAfterShareChange($asset, $this->year);
        $this->assertSame('unchanged', $replay['mode']);
        $this->assertSame(0, $replay['entry_delta_cents']);
        $this->assertCount(4, EaEntry::forCurrentBrand()->get());
    }

    public function test_a_decrease_after_closure_books_an_income_delta_against_the_amended_total(): void
    {
        $asset = $this->asset(30);
        $plan = $this->plan($asset, 30);
        $this->service->syncAfterShareChange($asset, $this->year);
        $this->closeDecember();

        $asset->forceFill(['business_share' => 40])->save();
        $this->service->syncAfterShareChange($asset, $this->year);

        // 3000 Ursprung + 1000 Erhöhung = 4000; Ziel 20 % von 10000 = 2000.
        $asset->forceFill(['business_share' => 20])->save();
        $decrease = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('amended', $decrease['mode']);
        $this->assertNull($decrease['amendment_no']);
        $this->assertSame(-2000, $decrease['entry_delta_cents']);

        $entries = EaEntry::forCurrentBrand()->whereNotNull('external_id')->orderBy('id')->get();
        $this->assertCount(2, $entries);
        $this->assertSame('expense', $entries[0]->direction);
        $this->assertSame(1000, (int) $entries[0]->amount_cents);
        $this->assertSame('income', $entries[1]->direction);
        $this->assertSame(2000, (int) $entries[1]->amount_cents);
        $this->assertNull($entries[1]->receipt_no);
        $this->assertNull($plan->fresh()->nutzungseinlage_beleg_no);

        // #384-MEDIUM1: wie oben — `prepare(Januar)` überspringt die
        // Dezember-Serien, der Berichtigungs-Haken nummeriert beide Änderungen.
        $prepared = app(EaClosingPreparationService::class)->prepare($this->year, 1);
        $this->assertSame(0, $prepared['ne']);
        $this->assertSame(0, $prepared['nea']);
        $this->assertSame(2, app(EaClosingPreparationService::class)->prepareForCorrection($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', $entries[0]->fresh()->receipt_no);
        $this->assertSame('NEÄ-'.$this->year.'-002', $entries[1]->fresh()->receipt_no);
        $this->assertNull($plan->fresh()->nutzungseinlage_beleg_no);
    }

    /**
     * #383: genau 0 % ist rein privat. Der Sync ist ein vollständiger Noop —
     * ohne Beleg, ohne Nummer, ohne Buchung, ohne NEÄ und ohne Audit-Schreibzugriff.
     */
    public function test_zero_share_is_a_complete_noop_without_beleg_entry_or_amendment(): void
    {
        $asset = $this->asset(0);
        $this->plan($asset, 0);

        $result = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('unchanged', $result['mode']);
        $this->assertSame([], $result['beleg']);
        $this->assertNull($result['amendment_no']);
        $this->assertSame(0, $result['entry_delta_cents']);
        $this->assertIsInt($result['entry_delta_cents']);

        $fresh = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->firstOrFail();
        $this->assertNull($fresh->nutzungseinlage_beleg_no);
        $this->assertNull($fresh->nutzungseinlage_beleg_created_at);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::count());
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'ne')->count());
        $this->assertSame(0, $this->sequenceCount(Brand::B2B->value));

        // Ein erneuter Aufruf bleibt ebenfalls ohne jeden Schreibzugriff.
        $again = $this->service->syncAfterShareChange($asset, $this->year);
        $this->assertSame('unchanged', $again['mode']);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /**
     * #383: der Wechsel von einem positiven Anteil auf genau 0 % darf keine
     * neue Nummer und keinen Änderungsbeleg erzeugen. Die historische Buchung
     * bleibt byte-identisch.
     */
    public function test_transition_to_zero_share_keeps_the_original_booking_and_creates_no_amendment(): void
    {
        $asset = $this->asset(30);
        $plan = $this->plan($asset, 30);
        $this->service->syncAfterShareChange($asset, $this->year);
        $originalPlan = $plan->fresh()->toArray();
        $originalEntry = EaEntry::forCurrentBrand()->firstOrFail()->toArray();
        $this->closeDecember();

        $asset->forceFill(['business_share' => 0])->save();
        $result = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('unchanged', $result['mode']);
        $this->assertSame([], $result['beleg']);
        $this->assertNull($result['amendment_no']);
        $this->assertSame(0, $result['entry_delta_cents']);
        $this->assertSame($originalPlan, $plan->fresh()->toArray());
        $this->assertSame($originalEntry, EaEntry::forCurrentBrand()->firstOrFail()->toArray());
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()->whereNotNull('external_id')->count());
        $this->assertSame(0, $this->sequenceCount(Brand::B2B->value));
        $this->assertSame(0, (int) EaNumberSequence::where('brand', BrandRegistry::currentId())
            ->where('circle', 'ne')->where('year', $this->year)->count());
    }

    /** #383: nach 0 % muss eine spätere Anhebung auf 40 % weiterhin buchen. */
    public function test_a_zero_share_can_change_to_forty_percent_later(): void
    {
        $asset = $this->asset(0);
        $plan = $this->plan($asset, 0);

        $this->assertSame('unchanged', $this->service->syncAfterShareChange($asset, $this->year)['mode']);

        $asset->forceFill(['business_share' => 40])->save();
        $plan->forceFill(['usage_percent' => 40, 'private_use_percent' => 60])->save();

        $result = $this->service->syncAfterShareChange($asset, $this->year);

        $this->assertSame('created', $result['mode']);
        $this->assertNull($result['beleg']['nutzungseinlage_beleg_no']);
        $this->assertSame(4000, (int) $result['beleg']['nutzungseinlage_beleg_cents']);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(4000, (int) EaEntry::forCurrentBrand()->firstOrFail()->amount_cents);
        $this->assertNull($plan->fresh()->nutzungseinlage_beleg_no);

        $this->assertSame(1, app(EaClosingPreparationService::class)->prepare($this->year, 1)['ne']);
        $this->assertSame('NE-'.$this->year.'-001', $plan->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame('NE-'.$this->year.'-001', EaEntry::forCurrentBrand()->firstOrFail()->receipt_no);
    }

    public function test_amendment_numbers_are_isolated_per_brand_and_never_reused(): void
    {
        $rp = $this->asset(30, Brand::B2B->value);
        $this->plan($rp, 30);
        $this->service->syncAfterShareChange($rp, $this->year);
        $this->closeDecember();
        $rp->forceFill(['business_share' => 40])->save();
        $rpResult = $this->service->syncAfterShareChange($rp, $this->year);
        $rpAmendmentId = EaEntry::forCurrentBrand()->whereNotNull('external_id')->firstOrFail()->id;

        BrandRegistry::set(new BrandConfig('srp', 'SRP', 'light', 'SRP', null, null));
        $srp = $this->asset(30, 'srp');
        $this->plan($srp, 30);
        $this->service->syncAfterShareChange($srp, $this->year);
        $this->closeDecember();
        $srp->forceFill(['business_share' => 50])->save();
        $srpResult = $this->service->syncAfterShareChange($srp, $this->year);
        $srpAmendmentId = EaEntry::forCurrentBrand()->whereNotNull('external_id')->firstOrFail()->id;

        $this->assertNull($rpResult['amendment_no']);
        $this->assertNull($srpResult['amendment_no']);
        $this->assertSame(1000, $rpResult['entry_delta_cents']);
        $this->assertSame(2000, $srpResult['entry_delta_cents']);
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, (int) EaEntry::forCurrentBrand()->whereNotNull('external_id')->count());

        BrandRegistry::set(Brand::B2B);
        $this->assertSame(1, $this->service->allocateAmendments($this->year));
        BrandRegistry::set(new BrandConfig('srp', 'SRP', 'light', 'SRP', null, null));
        $this->assertSame(1, $this->service->allocateAmendments($this->year));
        $this->assertSame('NEÄ-'.$this->year.'-001', EaEntry::findOrFail($rpAmendmentId)->receipt_no);
        $this->assertSame('NEÄ-'.$this->year.'-001', EaEntry::findOrFail($srpAmendmentId)->receipt_no);
        $this->assertSame(1, (int) $this->sequenceCount('rp'));
        $this->assertSame(1, (int) $this->sequenceCount('srp'));
    }

    public function test_grouped_and_business_assets_are_never_synced(): void
    {
        $group = EaAssetGroup::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Nutzungsgruppe',
            'business_share' => 30,
        ]);
        $grouped = $this->asset(30);
        $grouped->forceFill(['ea_asset_group_id' => $group->id])->save();
        $this->plan($grouped, 30);

        $business = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Betriebsgut',
            'invoice_no' => 'SYNC-BUSINESS',
            'supplier' => 'Lieferant',
            'purchase_date' => $this->year.'-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ]);
        $this->plan($business, 100);

        $this->assertSame('unchanged', $this->service->syncAfterShareChange($grouped, $this->year)['mode']);
        $this->assertSame('unchanged', $this->service->syncAfterShareChange($business, $this->year)['mode']);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /** @param array<string, mixed> $overrides */
    private function asset(int $share, string $brand = Brand::B2B->value): EaAsset
    {
        return EaAsset::create(array_merge([
            'brand' => $brand,
            'name' => 'Nutzungseinlage Sync',
            'invoice_no' => 'SYNC-'.$brand,
            'supplier' => 'Lieferant',
            'purchase_date' => $this->year.'-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]));
    }

    private function plan(EaAsset $asset, int $share): EaAssetYear
    {
        return EaAssetYear::create([
            'brand' => $asset->brand,
            'ea_asset_id' => $asset->id,
            'year' => $this->year,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
            'depreciation_cents' => 10000,
            'book_value_cents' => 230000,
            'private_use_percent' => 100 - $share,
            'usage_percent' => $share,
            'theoretical_depreciation_cents' => 10000,
            'nutzungseinlage_beleg_cents' => Share::apply(10000, $share),
            'status' => 'planned',
        ]);
    }

    private function closeDecember(): void
    {
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $this->year,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);
    }

    private function sequenceCount(string $brand): int
    {
        return (int) EaNumberSequence::where('brand', $brand)
            ->where('circle', EaNutzungseinlageBookingService::AMENDMENT_CIRCLE)
            ->where('year', $this->year)
            ->count();
    }
}
