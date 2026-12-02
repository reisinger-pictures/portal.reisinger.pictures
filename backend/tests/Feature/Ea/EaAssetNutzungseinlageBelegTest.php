<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Support\BrandRegistry;

/** D-85: privater Beleg der Nutzungseinlage dokumentiert die fiktive AfA ohne Buchung. */
class EaAssetNutzungseinlageBelegTest extends EaBookkeepingTestCase
{
    public function test_a_private_nutzungseinlage_beleg_creates_no_journal_entry_and_is_idempotent(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Privates Gut', 25);
        // 240000 ct / 3 = 80000 ct im ersten Jahr (Januar, keine Halbjahresregel).
        $expected = 80000;

        $first = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $first->assertCreated();
        $first->assertJsonPath('already_created', false);
        $first->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_no', 'NE-2026-001');
        $first->assertJsonPath('nutzungseinlage_beleg.theoretical_depreciation_cents', $expected);
        $first->assertJsonPath('nutzungseinlage_beleg.usage_percent', 25);
        $first->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_cents', Share::apply($expected, 25));
        $this->assertNotNull($first->json('nutzungseinlage_beleg.nutzungseinlage_beleg_created_at'));

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAssetYear::forCurrentBrand()->whereNotNull('ea_entry_id')->count());
        $this->assertSame(0, EaAssetYear::forCurrentBrand()->where('status', 'booked')->count());
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'nutzungseinlage_beleg_created', 'subject_id' => $asset->id]);

        $plan = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets/'.$asset->id.'/plan');
        $plan->assertOk();
        $plan->assertJsonPath('asset.years.0.nutzungseinlage_beleg_no', 'NE-2026-001');
        $plan->assertJsonPath('asset.years.0.nutzungseinlage_beleg_cents', Share::apply($expected, 25));
        $this->assertArrayNotHasKey('entry', $first->json());

        $row = EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $createdAt = $row->nutzungseinlage_beleg_created_at?->toIso8601String();

        $second = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $second->assertOk();
        $second->assertJsonPath('already_created', true);
        $second->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_cents', Share::apply($expected, 25));
        $this->assertSame($createdAt, $row->refresh()->nutzungseinlage_beleg_created_at?->toIso8601String());
        $this->assertSame(0, EaEntry::count());
        $this->assertSame(1, EaAuditLog::where('action', 'nutzungseinlage_beleg_created')->count());
    }

    public function test_a_business_asset_still_creates_a_deductible_journal_entry(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Betriebliches Gut', 100);

        $response = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/book-depreciation',
            ['year' => 2026],
        );
        $response->assertCreated();
        $this->assertNotNull($response->json('entry.id'));
        $this->assertArrayNotHasKey('nutzungseinlage_beleg', $response->json());
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());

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
