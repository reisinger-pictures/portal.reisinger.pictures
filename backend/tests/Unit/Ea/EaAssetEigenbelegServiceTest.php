<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Support\Share;
use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Services\Ea\EaAssetEigenbelegService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * #241/P3-8: Null- und Grenzwerte des automatischen Eigenbelegs direkt am
 * Service, mit echten Models/Tabellen und ganzen Cent.
 */
final class EaAssetEigenbelegServiceTest extends TestCase
{
    use RefreshDatabase;

    private EaAssetEigenbelegService $service;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::clearCache();
        BrandRegistry::set(Brand::B2B);
        $this->service = new EaAssetEigenbelegService;
    }

    public function test_full_private_use_creates_a_zero_eigenbeleg(): void
    {
        $asset = $this->asset();
        $year = $this->year($asset, [
            'private_use_percent' => 100,
            'depreciation_cents' => 0,
            'book_value_cents' => 1,
        ]);

        $result = $this->service->createForYear($asset, $year);

        $this->assertFalse($result['already_created']);
        $fresh = $year->fresh();
        $this->assertSame(0, $fresh->usage_percent);
        $this->assertSame(0, $fresh->theoretical_depreciation_cents);
        $this->assertSame(0, $fresh->eigenbeleg_cents);
        $this->assertSame(0, $result['eigenbeleg']['usage_percent']);
        $this->assertSame(0, $result['eigenbeleg']['theoretical_depreciation_cents']);
        $this->assertSame(0, $result['eigenbeleg']['eigenbeleg_cents']);
    }

    public function test_serialize_returns_null_for_unset_amount_fields(): void
    {
        $year = $this->year($this->asset(), ['private_use_percent' => 30]);

        $serialized = $this->service->serialize($year);

        $this->assertNull($serialized['theoretical_depreciation_cents']);
        $this->assertNull($serialized['usage_percent']);
        $this->assertNull($serialized['eigenbeleg_cents']);
        $this->assertNull($serialized['eigenbeleg_created_at']);
    }

    public function test_normal_case_applies_the_business_share_to_the_depreciation(): void
    {
        $asset = $this->asset();
        $year = $this->year($asset, [
            'private_use_percent' => 30,
            'depreciation_cents' => 10000,
        ]);

        $result = $this->service->createForYear($asset, $year);

        $this->assertFalse($result['already_created']);
        $fresh = $year->fresh();
        $this->assertSame(70, $fresh->usage_percent);
        $this->assertSame(10000, $fresh->theoretical_depreciation_cents);
        $this->assertSame(Share::apply(10000, 70), $fresh->eigenbeleg_cents);
        $this->assertSame(7000, $result['eigenbeleg']['eigenbeleg_cents']);
        $this->assertIsInt($result['eigenbeleg']['eigenbeleg_cents']);
    }

    /** @param array<string, mixed> $overrides */
    private function asset(array $overrides = []): EaAsset
    {
        return EaAsset::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Eigenbeleg-Gut',
            'invoice_no' => 'UNIT-EB-DEFAULT',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 0,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ], $overrides));
    }

    /** @param array<string, mixed> $overrides */
    private function year(EaAsset $asset, array $overrides = []): EaAssetYear
    {
        return EaAssetYear::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'ea_asset_id' => $asset->id,
            'year' => 2026,
            'scope' => $asset->scope,
            'method' => 'linear',
            'depreciation_cents' => 10000,
            'book_value_cents' => 230000,
            'private_use_percent' => 0,
        ], $overrides));
    }
}
