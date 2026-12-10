<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Services\Ea\EaClosingPreparationService;
use App\Support\BrandRegistry;

/** D-133: der Beleg der Nutzungseinlage bleibt bestehen und zusätzlich wird eine AfA-Ausgabe gebucht. */
class EaAssetNutzungseinlageBelegTest extends EaBookkeepingTestCase
{
    public function test_a_private_nutzungseinlage_keeps_its_beleg_and_books_the_capped_share_idempotently(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Privates Gut', 25);
        // 240000 ct / 3 = 80000 ct im ersten Jahr (Januar, keine Halbjahresregel).
        $expected = 80000;
        $belegCents = Share::apply($expected, 25);

        $first = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $first->assertCreated();
        $first->assertJsonPath('already_created', false);
        $first->assertJsonPath('already_booked', false);
        // #384: Beleg und Buchung entstehen ohne Nummer.
        $first->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_no', null);
        $first->assertJsonPath('nutzungseinlage_beleg.theoretical_depreciation_cents', $expected);
        $first->assertJsonPath('nutzungseinlage_beleg.usage_percent', 25);
        $first->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_cents', $belegCents);
        $this->assertNotNull($first->json('nutzungseinlage_beleg.nutzungseinlage_beleg_created_at'));
        // D-133: Betrag ist der gekappte Betriebsanteil, nicht business_use_cents (60000 ct).
        $first->assertJsonPath('entry.amount_cents', $belegCents);
        $first->assertJsonPath('entry.business_amount_cents', $belegCents);
        $first->assertJsonPath('entry.receipt_no', null);
        $entryId = (int) $first->json('entry.id');

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaAssetYear::forCurrentBrand()->whereNotNull('ea_entry_id')->count());
        $this->assertSame(1, EaAssetYear::forCurrentBrand()->where('status', 'booked')->count());
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'nutzungseinlage_beleg_created', 'subject_id' => $asset->id]);
        $belegAudit = EaAuditLog::where('action', 'nutzungseinlage_beleg_created')
            ->where('subject_id', $asset->id)->firstOrFail();
        $this->assertSame(2026, $belegAudit->payload['year']);
        $this->assertSame(12, $belegAudit->payload['month']);
        $this->assertSame([['year' => 2026, 'month' => 12]], $belegAudit->payload['affected_months']);
        $this->assertSame($belegCents, (int) $belegAudit->payload['amount_cents']);
        $this->assertNull($belegAudit->payload['receipt_no']);

        $bookingAudit = EaAuditLog::where('action', 'booked_depreciation')
            ->where('subject_id', $asset->id)->firstOrFail();
        $this->assertSame(2026, $bookingAudit->payload['year']);
        $this->assertSame(12, $bookingAudit->payload['month']);
        $this->assertSame([['year' => 2026, 'month' => 12]], $bookingAudit->payload['affected_months']);
        $this->assertSame($belegCents, (int) $bookingAudit->payload['amount_cents']);
        $this->assertNull($bookingAudit->payload['receipt_no']);
        $this->assertSame($entryId, $bookingAudit->payload['entry_id']);
        $this->assertNull($bookingAudit->payload['nutzungseinlage_beleg_no']);

        // Erst die Abschlussvorbereitung vergibt die Nummer und zieht sie in
        // Jahreszeile und Buchung nach; die Audit-Historie bleibt unverändert.
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepare(2026)['ne']);
        $this->assertSame('NE-2026-001', EaAssetYear::where('ea_asset_id', $asset->id)
            ->where('year', 2026)->firstOrFail()->nutzungseinlage_beleg_no);
        $this->assertSame('NE-2026-001', EaEntry::findOrFail($entryId)->receipt_no);

        $plan = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets/'.$asset->id.'/plan');
        $plan->assertOk();
        $plan->assertJsonPath('asset.years.0.nutzungseinlage_beleg_no', 'NE-2026-001');
        // Die erste Buchung selbst bleibt idempotent und nummeriert nicht neu.
        $plan->assertJsonPath('asset.years.0.nutzungseinlage_beleg_cents', $belegCents);
        $plan->assertJsonPath('asset.years.0.ea_entry_id', $entryId);
        $plan->assertJsonPath('asset.years.0.status', 'booked');

        $row = EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $createdAt = $row->nutzungseinlage_beleg_created_at?->toIso8601String();

        $second = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $second->assertOk();
        $second->assertJsonPath('already_created', true);
        $second->assertJsonPath('already_booked', true);
        $second->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_cents', $belegCents);
        $second->assertJsonPath('entry.id', $entryId);
        $this->assertSame($createdAt, $row->refresh()->nutzungseinlage_beleg_created_at?->toIso8601String());
        $this->assertSame(1, EaEntry::count());
        $this->assertSame(1, EaAuditLog::where('action', 'nutzungseinlage_beleg_created')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    /** #396: ein Betriebsgut bucht nur in der Abschlussvorbereitung. */
    public function test_a_business_asset_books_only_in_the_closing_preparation(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Betriebliches Gut', 100);

        $rejected = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $rejected->assertUnprocessable();
        $this->assertStringContainsString('Abschlussvorbereitung', (string) $rejected->json('error'));
        $this->assertArrayNotHasKey('nutzungseinlage_beleg', $rejected->json());
        $this->assertSame(0, EaEntry::count());

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);

        $entry = EaEntry::forCurrentBrand()->findOrFail(
            EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail()->ea_entry_id,
        );
        $this->assertSame(1, EaEntry::count());
        $this->assertSame('AfA', $entry->kind_type);

        $row = EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $this->assertNull($row->nutzungseinlage_beleg_no);
        $this->assertNull($row->nutzungseinlage_beleg_cents);
        $this->assertNotNull($row->ea_entry_id);
    }

    private function asset(string $name, int $share): EaAsset
    {
        $asset = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => $name,
            'invoice_no' => 'R-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'scope' => $share < 50 ? 'nutzungseinlage' : 'business',
            'method' => 'linear',
        ]);

        // 240000 ct / 3 = 80000 ct je Jahr; letztes Jahr 79999 ct auf 1 ct Rest.
        $plan = [
            ['depreciation_cents' => 80000, 'book_value_cents' => 160000],
            ['depreciation_cents' => 80000, 'book_value_cents' => 80000],
            ['depreciation_cents' => 79999, 'book_value_cents' => 1],
        ];
        $privatePercent = 100 - $share;

        foreach ([0, 1, 2] as $index) {
            $depreciation = (int) $plan[$index]['depreciation_cents'];
            $privateCents = Share::apply($depreciation, $privatePercent);

            EaAssetYear::create([
                'brand' => $asset->brand,
                'ea_asset_id' => $asset->id,
                'year' => 2026 + $index,
                'scope' => $asset->scope,
                'method' => 'linear',
                'depreciation_cents' => $depreciation,
                'book_value_cents' => (int) $plan[$index]['book_value_cents'],
                'private_use_percent' => $privatePercent,
                'private_use_cents' => $privateCents,
                'business_use_cents' => $depreciation - $privateCents,
                'status' => 'planned',
            ]);
        }

        return $asset;
    }
}
