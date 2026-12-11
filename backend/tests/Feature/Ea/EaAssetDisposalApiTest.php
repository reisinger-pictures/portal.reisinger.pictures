<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaAssetDisposalService;
use App\Services\Ea\EaClosingPreparationService;
use App\Support\BrandRegistry;

/**
 * #348: Ausscheiden mit Stichtag in beiden Verzeichnissen, AfA-Halbjahresregel,
 * idempotente Buchungen und die 409-Grenze der Rücknahme.
 */
class EaAssetDisposalApiTest extends EaBookkeepingTestCase
{
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->token = $this->tokenFor();
    }

    public function test_disposal_keeps_the_final_year_and_removes_only_unbooked_following_years(): void
    {
        $asset = $this->createAsset();
        $booked = $this->bookRow($asset, 2027, 80000);

        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), [
                'disposed_on' => '2026-06-30',
                'disposal_proceeds_cents' => 271000,
                'reason' => 'Verkauf über MPB, Transaktion tx-at-7051505.',
            ]);

        $response->assertCreated()
            ->assertJsonPath('asset.status', 'disposed')
            ->assertJsonPath('asset.disposed_on', '2026-06-30')
            ->assertJsonPath('asset.disposal_proceeds_cents', 271000)
            ->assertJsonPath('asset.disposal_can_undo', false)
            ->assertJsonPath('final_year', 2026)
            ->assertJsonPath('final_depreciation_cents', 40000)
            ->assertJsonPath('residual_book_value_cents', 200000)
            ->assertJsonPath('removed_years', 1);

        // 30.06. → 50 % der 80.000 ct Jahres-AfA; Rest 240000 - 40000 (erstes Jahr).
        $row2026 = $this->row($asset, 2026);
        $this->assertSame(40000, (int) $row2026->depreciation_cents);
        $this->assertSame(200000, (int) $row2026->book_value_cents);
        // Gebuchte Jahre bleiben byte-identisch, ungebuchte Folgejahre weichen.
        $this->assertSame((int) $booked->depreciation_cents, (int) $this->row($asset, 2027)->depreciation_cents);
        $this->assertSame($booked->ea_entry_id, $this->row($asset, 2027)->ea_entry_id);
        $this->assertSame(0, EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2028)->count());

        // Der Jahreswechsel darf für ein ausgeschiedenes Gut nichts anlegen.
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027])
            ->assertOk()
            ->assertJsonPath('created', 0);
        $this->assertSame(1, EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2027)->count());
    }

    public function test_business_disposal_books_proceeds_and_residual_exactly_once(): void
    {
        $asset = $this->createAsset();

        $first = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-07-01', 'disposal_proceeds_cents' => 271000]);
        $first->assertCreated()
            ->assertJsonPath('already_booked', false)
            ->assertJsonPath('asset.disposal_can_undo', true);

        $bookings = $first->json('bookings');
        $this->assertCount(2, $bookings);
        $this->assertSame('9060', $bookings[0]['e1a_code']);
        $this->assertSame('income', $bookings[0]['direction']);
        $this->assertSame(271000, $bookings[0]['amount_cents']);
        $this->assertSame('9210', $bookings[1]['e1a_code']);
        $this->assertSame('expense', $bookings[1]['direction']);
        $this->assertSame(160000, $bookings[1]['amount_cents']);

        $second = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-07-01', 'disposal_proceeds_cents' => 271000]);
        $second->assertOk()->assertJsonPath('already_booked', true);
        $this->assertSame($bookings[0]['id'], $second->json('bookings.0.id'));
        $this->assertSame(2, EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaAssetDisposalService::EXTERNAL_PREFIX.$asset->id.':%')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->count());
    }

    public function test_nutzungseinlage_disposal_has_no_booking(): void
    {
        $asset = $this->createAsset(25);

        // #441: der Erlös wird für eine Nutzungseinlage immer auf 0 gesetzt,
        // auch wenn der Client einen Wert mitsendet.
        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-06-30', 'disposal_proceeds_cents' => 5000]);

        $response->assertCreated()
            ->assertJsonPath('asset.status', 'disposed')
            ->assertJsonPath('asset.disposal_proceeds_cents', 0)
            ->assertJsonCount(0, 'bookings');
        $this->assertSame(0, (int) $asset->fresh()->disposal_proceeds_cents);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaAssetDisposalService::EXTERNAL_PREFIX.$asset->id.':%')->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
    }

    public function test_disposal_keeps_following_years_that_carry_an_issued_nutzungseinlage_beleg(): void
    {
        // Nutzungseinlage: der Plan erzeugt für jede Jahreszeile einen Beleg der
        // Nutzungseinlage. Eine ausgestellte Nummer ist ein Dokument und darf
        // durch die Ausscheidung nicht verschwinden (D-129/D-131).
        $asset = $this->createAsset(30);
        // #384: Nummern entstehen erst in der Vorbereitung; danach sind sie
        // ausgestellte Belege und bleiben bei der Ausscheidung erhalten.
        app(EaClosingPreparationService::class)->prepare(2026);
        app(EaClosingPreparationService::class)->prepare(2027);
        $before = $asset->years()->orderBy('year')->get();
        $this->assertGreaterThan(1, $before->count());
        $future = $before->firstWhere('year', 2027);
        $this->assertNotNull($future?->nutzungseinlage_beleg_no);

        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-06-15', 'disposal_proceeds_cents' => 0]);

        $response->assertCreated()->assertJsonPath('removed_years', 0);
        $this->assertSame(
            $before->map(fn (EaAssetYear $row): string => $row->year.':'.$row->nutzungseinlage_beleg_no)->all(),
            $asset->years()->orderBy('year')->get()
                ->map(fn (EaAssetYear $row): string => $row->year.':'.$row->nutzungseinlage_beleg_no)->all(),
        );
    }

    public function test_undo_restores_the_shortened_year_without_a_new_number(): void
    {
        $asset = $this->createAsset(30);
        app(EaClosingPreparationService::class)->prepare(2026);
        $row = $this->row($asset, 2026);
        $originalDepreciation = (int) $row->depreciation_cents;
        $originalBookValue = (int) $row->book_value_cents;
        $number = $row->nutzungseinlage_beleg_no;
        $this->assertNotNull($number);
        $sequenceBefore = $this->sequenceValue('ne', 2026);

        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-06-15', 'disposal_proceeds_cents' => 0])
            ->assertCreated();

        $shortened = $this->row($asset, 2026);
        $this->assertSame($number, $shortened->nutzungseinlage_beleg_no);
        $this->assertLessThan($originalDepreciation, (int) $shortened->depreciation_cents);

        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->undoUrl($asset))
            ->assertOk();

        $restored = $this->row($asset, 2026);
        $this->assertSame($originalDepreciation, (int) $restored->depreciation_cents);
        $this->assertSame($originalBookValue, (int) $restored->book_value_cents);
        $this->assertSame($number, $restored->nutzungseinlage_beleg_no);
        $this->assertSame($sequenceBefore, $this->sequenceValue('ne', 2026));
    }

    public function test_zero_residual_book_value_has_no_residual_booking(): void
    {
        // GWG, dessen Plan im Ausscheidungsjahr auf 0 ct Rest läuft.
        $asset = $this->createAsset(100, 99000, '2025-01-15', 2);
        $this->row($asset, 2026)->forceFill([
            'depreciation_cents' => 49500,
            'book_value_cents' => 0,
        ])->save();

        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-07-15', 'disposal_proceeds_cents' => 1000]);

        $response->assertCreated()
            ->assertJsonPath('residual_book_value_cents', 0)
            ->assertJsonCount(1, 'bookings');
        $this->assertSame('9060', $response->json('bookings.0.e1a_code'));
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('e1a_code', '9210')->count());
    }

    public function test_undo_restores_status_plan_and_bookings_in_the_open_year(): void
    {
        $asset = $this->createAsset();
        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-06-30', 'disposal_proceeds_cents' => 100000])
            ->assertCreated();

        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->undoUrl($asset));

        $response->assertOk()
            ->assertJsonPath('asset.status', 'active')
            ->assertJsonPath('asset.disposed_on', null)
            ->assertJsonPath('removed_entries', 2);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaAssetDisposalService::EXTERNAL_PREFIX.$asset->id.':%')->count());
        $this->assertSame(3, EaAssetYear::where('ea_asset_id', $asset->id)->count());
        $this->assertSame(80000, (int) $this->row($asset, 2026)->depreciation_cents);
        $this->assertSame(1, EaAuditLog::where('action', 'disposal_undone')
            ->where('subject_id', $asset->id)->count());
    }

    public function test_undo_in_an_open_month_does_not_dirty_any_month(): void
    {
        // Die Rücknahme ist nur möglich, solange der Stichtagsmonat weder
        // geschlossen noch signiert ist (`assertUndoable()`); ein
        // Abschlussnachweis, den der Guard verwerfen müsste, kann dort also
        // nicht existieren. Der Guard löst den Monat trotzdem auf — dieser
        // Test hält fest, dass er dabei keinen fremden Monat verunreinigt und
        // kein `month_dirtied` erfindet.
        $asset = $this->createAsset();
        EaMonthlyReport::create([
            'brand' => 'rp',
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-06-30', 'disposal_proceeds_cents' => 100000])
            ->assertCreated();
        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->undoUrl($asset))
            ->assertOk();

        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    public function test_undo_after_month_close_returns_409_with_a_german_message(): void
    {
        $asset = $this->createAsset();
        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), ['disposed_on' => '2026-06-30', 'disposal_proceeds_cents' => 100000])
            ->assertCreated();

        EaMonthlyReport::create([
            'brand' => 'rp',
            'year' => 2026,
            'month' => 6,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson($this->undoUrl($asset));

        $response->assertConflict()
            ->assertJsonPath('error', 'Die Ausscheidung dieses Anlageguts ist nach dem Jahresabschluss nicht mehr zurücknehmbar. Korrekturen erfolgen über einen Korrekturbeleg.');
        $this->assertSame('disposed', $asset->fresh()->status);
        $this->withHeaders($this->bearer($this->token))
            ->getJson('/api/management/ea/assets')
            ->assertOk()
            ->assertJsonPath('assets.0.disposal_can_undo', false);
    }

    public function test_future_disposal_date_is_rejected(): void
    {
        $asset = $this->createAsset();

        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($asset), [
                'disposed_on' => now()->addDay()->toDateString(),
                'disposal_proceeds_cents' => 100,
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('disposed_on');
        $this->assertNull($asset->fresh()->disposed_on);
    }

    public function test_a_foreign_brand_asset_is_not_reachable(): void
    {
        $foreign = EaAsset::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremd',
            'invoice_no' => 'R-FREMD',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->url($foreign), ['disposed_on' => '2026-06-30'])
            ->assertNotFound();
        $this->withHeaders($this->bearer($this->token))
            ->postJson($this->undoUrl($foreign))
            ->assertNotFound();
    }

    private function createAsset(
        int $share = 100,
        int $cost = 240000,
        string $purchase = '2026-01-15',
        int $life = 3,
    ): EaAsset {
        $response = $this->withHeaders($this->bearer($this->token))->postJson('/api/management/ea/assets', [
            'name' => 'Abgangsgut',
            'invoice_no' => 'ANG-TEST-'.$share.'-'.$cost,
            'supplier' => 'Lieferant',
            'purchase_date' => $purchase,
            'cost_cents' => $cost,
            'useful_life_years' => $life,
            'business_share' => $share,
            'method' => 'linear',
        ]);
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail($response->json('asset.id'));
    }

    private function url(EaAsset $asset): string
    {
        return '/api/management/ea/assets/'.$asset->id.'/dispose';
    }

    private function sequenceValue(string $circle, int $year): int
    {
        return (int) EaNumberSequence::query()
            ->where('brand', BrandRegistry::currentId())
            ->where('circle', $circle)
            ->where('year', $year)
            ->value('current_value');
    }

    private function undoUrl(EaAsset $asset): string
    {
        return '/api/management/ea/assets/'.$asset->id.'/dispose/undo';
    }

    private function row(EaAsset $asset, int $year): EaAssetYear
    {
        return EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', $year)->firstOrFail();
    }

    private function bookRow(EaAsset $asset, int $year, int $amount): EaAssetYear
    {
        $entry = EaEntry::create([
            'brand' => 'rp',
            'year' => $year,
            'month' => 12,
            'day' => 31,
            'direction' => 'expense',
            'kind_type' => 'AfA',
            'category' => 'AfA',
            'description' => 'Gebuchtes Jahr',
            'e1a_code' => '9130',
            'business_share' => 100,
            'amount_cents' => $amount,
            'business_amount_cents' => $amount,
            'receipt_no' => 'AV-'.$asset->id.'-'.$year,
        ]);
        $row = $this->row($asset, $year);
        $row->forceFill(['status' => 'booked', 'ea_entry_id' => $entry->id])->save();

        return $row->fresh();
    }
}
