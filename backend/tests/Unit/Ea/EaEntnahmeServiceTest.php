<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaEntry;
use App\Services\Ea\EaEntnahmeService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * #241/P3-7: Null- und Grenzwerte der automatischen Entnahme direkt am
 * Service. Alle Beträge bleiben ganze Cent; es wird nicht über Euro gerechnet.
 */
final class EaEntnahmeServiceTest extends TestCase
{
    use RefreshDatabase;

    private EaEntnahmeService $service;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::clearCache();
        BrandRegistry::set(Brand::B2B);
        $this->service = new EaEntnahmeService;
    }

    public function test_zero_business_share_creates_no_entnahme(): void
    {
        $asset = $this->asset([
            'business_share' => 0,
            'invoice_no' => 'UNIT-ENT-0',
        ]);

        $this->assertNull($this->service->createForAsset($asset));
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    public function test_purchase_year_outside_the_booking_years_creates_no_entnahme(): void
    {
        $asset = $this->asset([
            'purchase_date' => '2025-01-15',
            'invoice_no' => 'UNIT-ENT-2025',
        ]);

        $this->assertNull($this->service->createForAsset($asset));
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    public function test_one_cent_at_half_private_share_rounds_to_one_cent(): void
    {
        $asset = $this->asset([
            'cost_cents' => 1,
            'business_share' => 50,
            'invoice_no' => 'UNIT-ENT-1',
        ]);

        $entry = $this->service->createForAsset($asset);

        $this->assertNotNull($entry);
        $this->assertSame(1, $entry->amount_cents);
        $this->assertSame(1, $entry->business_amount_cents);
        $this->assertIsInt($entry->amount_cents);
    }

    public function test_normal_case_creates_an_income_entry_with_code_9040_in_whole_cents(): void
    {
        $asset = $this->asset([
            'cost_cents' => 240000,
            'business_share' => 70,
            'invoice_no' => 'UNIT-ENT-NORMAL',
        ]);

        $entry = $this->service->createForAsset($asset);

        $this->assertNotNull($entry);
        $this->assertSame('income', $entry->direction);
        $this->assertSame('Entnahme', $entry->kind_type);
        $this->assertSame('9040', $entry->e1a_code);
        // 240000 ct × 30 % privat = 72000 ct, kaufmännisch auf ganze Cent.
        $this->assertSame(72000, $entry->amount_cents);
        $this->assertSame(72000, $entry->business_amount_cents);
        $this->assertIsInt($entry->amount_cents);
        $this->assertSame(2026, $entry->year);
        $this->assertSame(5, $entry->month);
    }

    /** @param array<string, mixed> $overrides */
    private function asset(array $overrides = []): EaAsset
    {
        return EaAsset::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Entnahme-Gut',
            'invoice_no' => 'UNIT-ENT-DEFAULT',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-05-04',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 50,
            'scope' => 'business',
            'method' => 'linear',
        ], $overrides));
    }
}
