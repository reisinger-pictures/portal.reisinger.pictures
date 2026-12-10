<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Support\Share;
use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaNutzungseinlageBelegService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * #241/P3-8: Null- und Grenzwerte des automatischen Belegs der Nutzungseinlage direkt am
 * Service, mit echten Models/Tabellen und ganzen Cent.
 */
final class EaNutzungseinlageBelegServiceTest extends TestCase
{
    use RefreshDatabase;

    private EaNutzungseinlageBelegService $service;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::clearCache();
        BrandRegistry::set(Brand::B2B);
        $this->service = new EaNutzungseinlageBelegService;
    }

    /**
     * #383: genau 0 % betrieblich erzeugt keinen Eigenbeleg, keine Nummer und
     * keinen Erstellungszeitpunkt. Der Aufrufer sieht „nichts zu tun".
     */
    public function test_zero_business_share_creates_no_beleg_and_consumes_no_number(): void
    {
        $asset = $this->asset();
        $year = $this->year($asset, [
            'private_use_percent' => 100,
            'depreciation_cents' => 0,
            'book_value_cents' => 1,
        ]);

        $result = $this->service->createForYear($asset, $year);

        $this->assertTrue($result['already_created']);
        $fresh = $year->fresh();
        $this->assertNull($fresh->nutzungseinlage_beleg_no);
        $this->assertNull($fresh->nutzungseinlage_beleg_created_at);
        $this->assertNull($result['nutzungseinlage_beleg']['nutzungseinlage_beleg_no']);
        $this->assertNull($result['nutzungseinlage_beleg']['nutzungseinlage_beleg_created_at']);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    /**
     * #383/#384: 5 % liegen über der 0-%-Grenze und erzeugen weiterhin einen
     * Beleg — aber ohne Nummer. Erst der Allokator der Abschlussvorbereitung
     * vergibt `NE-…`, und zwar genau einmal.
     */
    public function test_five_percent_creates_a_beleg_and_only_preparation_assigns_a_number(): void
    {
        $asset = $this->asset(['business_share' => 5]);
        $year = $this->year($asset, [
            'private_use_percent' => 95,
            'depreciation_cents' => 10000,
        ]);

        $result = $this->service->createForYear($asset, $year);

        $this->assertFalse($result['already_created']);
        $fresh = $year->fresh();
        $this->assertSame(5, (int) $fresh->usage_percent);
        $this->assertSame(500, (int) $fresh->nutzungseinlage_beleg_cents);
        $this->assertNull($fresh->nutzungseinlage_beleg_no);
        $this->assertNull($result['nutzungseinlage_beleg']['nutzungseinlage_beleg_no']);
        $this->assertNotNull($fresh->nutzungseinlage_beleg_created_at);
        $this->assertSame(0, EaNumberSequence::where('brand', BrandRegistry::currentId())
            ->where('circle', 'ne')->where('year', 2026)->count());

        $this->assertSame('NE-2026-001', $this->service->allocateForYear($asset, $fresh));
        $this->assertSame('NE-2026-001', $fresh->fresh()->nutzungseinlage_beleg_no);
        $this->assertNull($this->service->allocateForYear($asset, $fresh->fresh()));
        $this->assertSame(1, (int) EaNumberSequence::where('brand', BrandRegistry::currentId())
            ->where('circle', 'ne')->where('year', 2026)->value('current_value'));
    }

    /**
     * #383: eine rein private Gruppe erhält ebenfalls keine NE-Nummer und
     * keinen Erstellungszeitpunkt; die Gruppenjahreszeile selbst bleibt als
     * Planzeile erhalten.
     */
    public function test_a_private_group_with_zero_share_creates_no_beleg_number(): void
    {
        $group = EaAssetGroup::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Rein private Gruppe',
            'business_share' => 0,
        ]);
        $this->asset(['ea_asset_group_id' => $group->id]);

        app(EaAssetGroupService::class)->sync($group);

        $years = EaAssetGroupYear::forCurrentBrand()->where('ea_asset_group_id', $group->id)->get();
        $this->assertNotEmpty($years);
        foreach ($years as $row) {
            $this->assertNull($row->nutzungseinlage_beleg_no);
            $this->assertNull($row->nutzungseinlage_beleg_created_at);
        }
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    /** #384: ein Bestandsbeleg behält seine Nummer auch in der Vorbereitung. */
    public function test_allocation_keeps_an_existing_number_without_consuming_a_counter(): void
    {
        $asset = $this->asset(['business_share' => 100]);
        $year = $this->year($asset, ['nutzungseinlage_beleg_no' => 'EB-3-2026']);

        $this->assertNull($this->service->allocateForYear($asset, $year));
        $this->assertSame('EB-3-2026', $year->fresh()->nutzungseinlage_beleg_no);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    /** #384: genau 0 % erhält auch in der Vorbereitung keine Nummer. */
    public function test_allocation_skips_a_zero_percent_year(): void
    {
        $asset = $this->asset();
        $year = $this->year($asset, ['private_use_percent' => 100, 'usage_percent' => 0]);

        $this->assertNull($this->service->allocateForYear($asset, $year));
        $this->assertNull($year->fresh()->nutzungseinlage_beleg_no);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    public function test_serialize_returns_null_for_unset_amount_fields(): void
    {
        $year = $this->year($this->asset(), ['private_use_percent' => 30]);

        $serialized = $this->service->serialize($year);

        $this->assertNull($serialized['theoretical_depreciation_cents']);
        $this->assertNull($serialized['usage_percent']);
        $this->assertNull($serialized['nutzungseinlage_beleg_cents']);
        $this->assertNull($serialized['nutzungseinlage_beleg_created_at']);
    }

    public function test_normal_case_applies_the_business_share_to_the_depreciation(): void
    {
        $asset = $this->asset(['business_share' => 70]);
        $year = $this->year($asset, [
            'private_use_percent' => 30,
            'depreciation_cents' => 10000,
        ]);

        $result = $this->service->createForYear($asset, $year);

        $this->assertFalse($result['already_created']);
        $fresh = $year->fresh();
        $this->assertSame(70, $fresh->usage_percent);
        $this->assertSame(10000, $fresh->theoretical_depreciation_cents);
        $this->assertSame(Share::apply(10000, 70), $fresh->nutzungseinlage_beleg_cents);
        $this->assertSame(7000, $result['nutzungseinlage_beleg']['nutzungseinlage_beleg_cents']);
        $this->assertIsInt($result['nutzungseinlage_beleg']['nutzungseinlage_beleg_cents']);
    }

    /**
     * #267: eine Bestandsnummer bleibt unverändert und verbraucht keinen
     * Zählerstand — auch dann nicht, wenn die übrigen Felder des Belegs der Nutzungseinlage noch
     * nicht gefüllt sind.
     */
    public function test_an_existing_nutzungseinlage_beleg_number_is_kept_without_consuming_a_number(): void
    {
        $asset = $this->asset(['business_share' => 100]);
        $year = $this->year($asset, ['nutzungseinlage_beleg_no' => 'EB-3-2026']);

        $result = $this->service->createForYear($asset, $year);

        $this->assertFalse($result['already_created']);
        $this->assertSame('EB-3-2026', $year->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame('EB-3-2026', $result['nutzungseinlage_beleg']['nutzungseinlage_beleg_no']);
        $this->assertNotNull($year->fresh()->nutzungseinlage_beleg_created_at);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    /**
     * #267: ein bereits fertiger Beleg der Nutzungseinlage wird vollständig übersprungen;
     * die alte Nummer bleibt auch bei mehrfachem Aufruf erhalten.
     */
    public function test_a_finished_nutzungseinlage_beleg_is_not_rewritten(): void
    {
        $asset = $this->asset(['business_share' => 100]);
        $year = $this->year($asset, [
            'nutzungseinlage_beleg_no' => 'EB-2026-05-17',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
        ]);
        $createdAt = $year->nutzungseinlage_beleg_created_at?->toIso8601String();

        $result = $this->service->createForYear($asset, $year);

        $this->assertTrue($result['already_created']);
        $this->assertSame('EB-2026-05-17', $result['nutzungseinlage_beleg']['nutzungseinlage_beleg_no']);
        $this->assertSame($createdAt, $year->fresh()->nutzungseinlage_beleg_created_at?->toIso8601String());
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    /**
     * #383: eine Altzeile mit Nummer, aber ohne Erstellungszeitpunkt bleibt bei
     * 0 % byte-identisch — auch sie bekommt keinen neuen Zähler und kein Datum.
     */
    public function test_zero_business_share_keeps_an_legacy_number_untouched(): void
    {
        $asset = $this->asset();
        $year = $this->year($asset, [
            'private_use_percent' => 100,
            'nutzungseinlage_beleg_no' => 'EB-2026-ALT',
        ]);

        $result = $this->service->createForYear($asset, $year);

        $this->assertTrue($result['already_created']);
        $this->assertSame('EB-2026-ALT', $year->fresh()->nutzungseinlage_beleg_no);
        $this->assertNull($year->fresh()->nutzungseinlage_beleg_created_at);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ne', 'year' => 2026,
        ]);
    }

    /** @param array<string, mixed> $overrides */
    private function asset(array $overrides = []): EaAsset
    {
        return EaAsset::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Beleg der Nutzungseinlage-Gut',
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
