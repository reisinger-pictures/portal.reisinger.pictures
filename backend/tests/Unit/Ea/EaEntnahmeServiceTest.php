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
        // #384: stabiler Schlüssel ohne Nummer; eine am Modell gesetzte
        // Bestandsnummer bleibt die `receipt_no` der Entnahme.
        $this->assertSame('entnahme:'.$asset->id.':-:2026', $entry->external_id);
        $this->assertSame('UNIT-ENT-NORMAL', $entry->receipt_no);
    }

    /** #384: ohne `invoice_no` (neues Gut) entsteht die Entnahme ohne Nummer, idempotent über `external_id`. */
    public function test_without_an_invoice_number_the_entry_has_no_receipt_no_and_is_idempotent(): void
    {
        $asset = $this->asset([
            'invoice_no' => null,
        ]);

        $entry = $this->service->createForAsset($asset);
        $this->assertNotNull($entry);
        $this->assertNull($entry->receipt_no);
        $this->assertSame('entnahme:'.$asset->id.':-:2026', $entry->external_id);

        $replay = $this->service->createForAsset($asset->refresh());
        $this->assertSame((int) $entry->id, (int) $replay?->id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame((int) $entry->id, $this->service->status($asset->refresh())['entry_id']);
    }

    /**
     * #384-Regression: beim Gruppieren wird die Entnahme soft-gelöscht; beim
     * Zurücksetzen auf die Einzelabrechnung muss dieselbe Zeile
     * wiederhergestellt werden — ein Neu-Insert mit demselben stabilen
     * `external_id` würde den Unique-Index verletzen.
     */
    public function test_a_soft_deleted_entry_is_restored_instead_of_duplicated(): void
    {
        $asset = $this->asset(['invoice_no' => null]);

        $entry = $this->service->createForAsset($asset);
        $this->assertNotNull($entry);
        $entry->delete();
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(false, $this->service->status($asset->refresh())['done']);

        $restored = $this->service->createForAsset($asset->refresh());
        $this->assertSame((int) $entry->id, (int) $restored?->id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertNull($restored?->deleted_at);
        $this->assertSame('entnahme:'.$asset->id.':-:2026', $restored?->external_id);
        $this->assertSame(true, $this->service->status($asset->refresh())['done']);
    }

    /**
     * #384-MEDIUM3: die Entnahme entstand mit Positionsschlüssel; ein
     * späterer Aufruf ohne Schlüssel muss dieselbe Zeile finden (Asset-
     * Präfixsuche) statt eine zweite Entnahme zu erzeugen.
     */
    public function test_create_without_position_key_finds_the_positioned_entry(): void
    {
        $asset = $this->asset(['invoice_no' => null]);

        $positioned = $this->service->createForAsset($asset, 'POS-1');
        $this->assertNotNull($positioned);
        $this->assertSame('entnahme:'.$asset->id.':POS-1:2026', $positioned->external_id);

        $replay = $this->service->createForAsset($asset->refresh());
        $this->assertSame((int) $positioned->id, (int) $replay?->id);
        $this->assertSame('entnahme:'.$asset->id.':POS-1:2026', $replay?->external_id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame((int) $positioned->id, $this->service->status($asset->refresh())['entry_id']);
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
