<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Services\Ea\EaNutzungseinlageBookingService;

/**
 * #464 Finding 6: a fully consumed single-asset Nutzungseinlage is disposed
 * automatically when its final capped year is first booked. Replays and
 * unchanged share syncs after an undo must not re-trigger the disposal.
 */
class EaNutzungseinlageAutoDisposalTest extends EaBookkeepingTestCase
{
    public function test_final_booking_auto_disposes_and_undo_retains_the_booking_without_retriggering_on_unchanged_sync(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Verbrauchs-Gut', 50);
        $booking = app(EaNutzungseinlageBookingService::class);

        // 30000 ct / 3 Jahre = 10000 ct theoretical AfA; 50 % beleg = 5000 ct
        // in each of six consumption years (2026-2031).
        foreach ([2026, 2027, 2028, 2029, 2030] as $year) {
            $result = $booking->bookAsset($asset->refresh(), $year);
            $this->assertFalse($result['already_booked']);
            $this->assertSame('active', $asset->refresh()->status);
            $this->assertNull($asset->refresh()->disposed_on);
        }

        $final = $booking->bookAsset($asset->refresh(), 2031);
        $this->assertFalse($final['already_booked']);
        $entry = $final['entry'];
        $this->assertNotNull($entry);
        $this->assertSame(5000, (int) $entry->amount_cents);

        $disposed = $asset->fresh();
        $this->assertSame('disposed', $disposed->status);
        $this->assertSame('2031-12-31', $disposed->disposed_on?->toDateString());
        $this->assertSame(0, (int) $disposed->disposal_proceeds_cents);
        $this->assertSame((int) $entry->id, (int) $this->row($disposed, 2031)->ea_entry_id);

        $audit = EaAuditLog::where('action', 'disposed')
            ->where('subject_type', 'ea_asset')
            ->where('subject_id', $asset->id)
            ->firstOrFail();
        $this->assertTrue($audit->payload['auto_disposal']);
        $this->assertTrue($audit->payload['auto_consumed']);
        $this->assertSame(2031, $audit->payload['final_year']);
        $this->assertSame('2031-12-31', $audit->payload['disposed_on']);
        $this->assertStringContainsString(
            'vollständig verbraucht',
            (string) $audit->payload['reason'],
        );
        $this->assertStringContainsString(
            'automatisch ausgeschieden',
            (string) $audit->payload['description'],
        );
        $this->assertSame([$entry->id], $audit->payload['entry_ids']);

        // Replay: already booked, no second entry and no second disposal audit.
        $replay = $booking->bookAsset($asset->refresh(), 2031);
        $this->assertTrue($replay['already_booked']);
        $this->assertSame(1, EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->count());
        $this->assertSame(6, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());

        // Existing undo path restores the asset; the final booking remains.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$asset->id.'/dispose/undo')
            ->assertOk()
            ->assertJsonPath('asset.status', 'active')
            ->assertJsonPath('asset.disposed_on', null)
            ->assertJsonPath('asset.disposal_proceeds_cents', null);

        $restored = $asset->fresh();
        $this->assertSame('active', $restored->status);
        $this->assertNull($restored->disposed_on);
        $this->assertNull($restored->disposal_proceeds_cents);
        $this->assertSame((int) $entry->id, (int) $this->row($restored, 2031)->ea_entry_id);
        $this->assertNotNull(EaEntry::forCurrentBrand()->find($entry->id));

        // An unchanged sync after undo must not re-dispose the asset.
        $sync = $booking->syncAfterShareChange($restored, 2031);
        $this->assertSame('unchanged', $sync['mode']);
        $this->assertSame('active', $asset->fresh()->status);
        $this->assertSame(1, EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->count());
        $this->assertSame(1, EaAuditLog::where('action', 'disposal_undone')
            ->where('subject_id', $asset->id)->count());
    }

    /** #464 redo MEDIUM B: booking the final row first, then completing a prior row disposes exactly once. */
    public function test_out_of_order_booking_completes_auto_disposal_exactly_once(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Reihenfolge-Gut', 50);
        $booking = app(EaNutzungseinlageBookingService::class);

        // Final consuming row (2031) booked first: still active, no disposal.
        $finalFirst = $booking->bookAsset($asset->refresh(), 2031);
        $this->assertFalse($finalFirst['already_booked']);
        $this->assertSame('active', $asset->refresh()->status);
        $this->assertNull($asset->refresh()->disposed_on);

        foreach ([2026, 2027, 2028, 2029] as $year) {
            $booking->bookAsset($asset->refresh(), $year);
            $this->assertSame('active', $asset->refresh()->status);
        }

        // Completing the missing prior row (2030) triggers disposal dated at
        // the final consuming year, exactly once.
        $completing = $booking->bookAsset($asset->refresh(), 2030);
        $this->assertFalse($completing['already_booked']);
        $disposed = $asset->fresh();
        $this->assertSame('disposed', $disposed->status);
        $this->assertSame('2031-12-31', $disposed->disposed_on?->toDateString());

        $audits = EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->get();
        $this->assertCount(1, $audits);
        $this->assertSame(2031, $audits[0]->payload['final_year']);
        // #464 redo round3: final_depreciation is the FINAL consuming row's
        // depreciation (2031, booked first), not the completing row's (2030).
        $this->assertSame(
            (int) $this->row($disposed, 2031)->depreciation_cents,
            $audits[0]->payload['final_depreciation_cents'],
        );
        $this->assertSame([$completing['entry']->id], $audits[0]->payload['entry_ids']);

        $replay = $booking->bookAsset($asset->refresh(), 2030);
        $this->assertTrue($replay['already_booked']);
        $this->assertSame(1, EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->count());
    }

    /** #464 redo NEW-1: an open-December share-sync rewrite completing Σ=cost auto-disposes exactly once. */
    public function test_share_sync_rewrite_completes_auto_disposal_exactly_once(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Sync-Vervollständigung', 50);
        $booking = app(EaNutzungseinlageBookingService::class);

        foreach ([2026, 2027, 2028, 2029, 2030, 2031] as $year) {
            $booking->bookAsset($asset->refresh(), $year);
        }
        $this->assertSame('disposed', $asset->fresh()->status);

        // Undo restores activity with bookings retained; then simulate the
        // booked Σ below cost by lowering the final row's beleg/entry to
        // 4000 ct (Σ = 29000 ct < 30000 ct) in an open December.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$asset->id.'/dispose/undo')
            ->assertOk();
        $this->assertSame('active', $asset->fresh()->status);

        $finalRow = $this->row($asset->fresh(), 2031);
        $entry = EaEntry::forCurrentBrand()->findOrFail((int) $finalRow->ea_entry_id);
        $finalRow->forceFill(['nutzungseinlage_beleg_cents' => 4000])->save();
        $entry->forceFill(['amount_cents' => 4000, 'business_amount_cents' => 4000])->save();

        // The sync rewrites the open-December beleg/entry in place back to
        // the 50 % target (5000 ct) — Σ booked reaches cost through the sync.
        $sync = $booking->syncAfterShareChange($asset->fresh(), 2031);
        $this->assertSame('updated', $sync['mode']);

        $disposed = $asset->fresh();
        $this->assertSame('disposed', $disposed->status);
        $this->assertSame('2031-12-31', $disposed->disposed_on?->toDateString());
        $audits = EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->orderBy('id')->get();
        $this->assertCount(2, $audits);
        $this->assertSame(2031, $audits->last()->payload['final_year']);
        $this->assertSame(10000, $audits->last()->payload['final_depreciation_cents']);
        $this->assertSame([$entry->id], $audits->last()->payload['entry_ids']);

        // Replay/no-change sync must not trigger a second disposal.
        $again = $booking->syncAfterShareChange($asset->fresh(), 2031);
        $this->assertSame('unchanged', $again['mode']);
        $this->assertSame(2, EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->count());
    }

    /** #464 redo HIGH2 backend pins: R1 booked consumption and LP-E6NH 0 % stay open. */
    public function test_owner_vectors_r1_and_lp_e6nh_booked_consumption(): void
    {
        $token = $this->tokenFor();
        $booking = app(EaNutzungseinlageBookingService::class);

        $r1 = $this->createAsset($token, 'Canon R1 Vektor', 40, 749900, 5);
        $result = $booking->bookAsset($r1->refresh(), 2026);
        $this->assertSame(59992, (int) $result['entry']->amount_cents);
        $this->assertSame('active', $r1->fresh()->status);
        $bookedConsumption = (int) $r1->fresh()->years()
            ->whereNotNull('ea_entry_id')
            ->where('year', '<=', 2026)
            ->sum('nutzungseinlage_beleg_cents');
        $this->assertSame(59992, $bookedConsumption);
        $this->assertSame(689908, 749900 - $bookedConsumption);

        $lp = $this->createAsset($token, 'LP-E6NH Vektor', 0, 9990, 3);
        $zero = $booking->bookAsset($lp->refresh(), 2028);
        $this->assertNull($zero['entry']);
        $this->assertSame('active', $lp->fresh()->status);
        $lpBooked = (int) $lp->fresh()->years()
            ->whereNotNull('ea_entry_id')
            ->sum('nutzungseinlage_beleg_cents');
        $this->assertSame(0, $lpBooked);
        $this->assertSame(9990, 9990 - $lpBooked);
    }

    public function test_zero_percent_asset_never_auto_disposes(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Null-Verbrauchs-Gut', 0);
        $booking = app(EaNutzungseinlageBookingService::class);

        // The finite 0 % plan ends in 2028; booking creates no entry there.
        $result = $booking->bookAsset($asset->refresh(), 2028);
        $this->assertNull($result['entry']);
        $this->assertSame('active', $asset->fresh()->status);
        $this->assertNull($asset->fresh()->disposed_on);
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(0, EaAuditLog::where('action', 'disposed')
            ->where('subject_id', $asset->id)->count());
    }

    private function createAsset(
        string $token,
        string $name,
        int $share,
        int $cost = 30000,
        int $life = 3,
    ): EaAsset {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => $name,
            'invoice_no' => 'D-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-01',
            'cost_cents' => $cost,
            'useful_life_years' => $life,
            'business_share' => $share,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]);
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
    }

    private function row(EaAsset $asset, int $year): EaAssetYear
    {
        return EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', $year)
            ->firstOrFail();
    }
}
