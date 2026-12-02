<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaEntry;
use App\Services\Ea\EaAssetGroupService;

/**
 * D-128 (#151): Wirtschaftsgutarten in Anlagegruppen.
 *
 * Der Beleg der Nutzungseinlage der Gruppe (D-85) trägt nur die fiktive AfA der abschreibbaren
 * Mitglieder: Grund und Boden liefert weder Basis noch Startjahr noch
 * Obergrenze, Gebäude folgen ihrem festen Satzplan und enden mit ihm. Die
 * Entnahme (EUE-055) summiert weiterhin die Kosten ALLER Mitglieder.
 */
class EaAssetGroupKindTest extends EaBookkeepingTestCase
{
    public function test_a_building_in_a_private_group_uses_the_rate_and_stops_at_the_plan_end(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $building = $this->createAsset($token, [
            'name' => 'Bürogebäude',
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
            'cost_cents' => 12000000,
            'purchase_date' => '2026-01-15',
        ]);
        $groupId = $this->createGroup($token, 'Gebäude-Set', 30);
        $this->assign($token, $groupId, $building);

        // 12.000.000 × 2,5 % = 300.000 ct; 30 % Beleg der Nutzungseinlage = 90.000 ct.
        $row = EaAssetGroup::findOrFail($groupId)->years()->where('year', 2026)->firstOrFail();
        $this->assertSame(300000, (int) $row->depreciation_cents);
        $this->assertSame(90000, (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame([2026], $this->groupYears($groupId));

        // Ein Jahreswechsel weit über das Planende hinaus darf keine
        // Belege der Nutzungseinlage jenseits der 40 Gebäudejahre anlegen.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2070])
            ->assertSuccessful();

        $years = $this->groupYears($groupId);
        $this->assertCount(40, $years);
        $this->assertSame(2026, $years[0]);
        $this->assertSame(2065, $years[array_key_last($years)]);
        $last = EaAssetGroup::findOrFail($groupId)->years()->where('year', 2065)->firstOrFail();
        // Letztes Planjahr schreibt den Rest bis auf 1 ct ab (EUE-050).
        $this->assertSame(299999, (int) $last->depreciation_cents);
        $this->assertSame(0, EaAssetGroup::findOrFail($groupId)->years()->where('year', 2066)->count());
    }

    public function test_land_in_a_group_contributes_neither_start_year_nor_base(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $land = $this->createAsset($token, [
            'name' => 'Grundstück',
            'asset_kind' => 'land',
            'cost_cents' => 50000000,
            'purchase_date' => '2010-01-15',
        ]);
        $building = $this->createAsset($token, [
            'name' => 'Wohngebäude',
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
            'cost_cents' => 50000000,
            'purchase_date' => '2026-01-15',
        ]);
        $groupId = $this->createGroup($token, 'Gemischt-Set', 40);
        $this->assign($token, $groupId, $land);
        $this->assign($token, $groupId, $building);

        // Das Grundstück liegt 16 Jahre vor dem Gebäude, liefert aber weder
        // Startjahr (2010) noch AfA-Basis. Nur das Gebäude zählt.
        $this->assertSame([2026], $this->groupYears($groupId));
        $row = EaAssetGroup::findOrFail($groupId)->years()->where('year', 2026)->firstOrFail();
        // 50.000.000 × 2,5 % = 1.250.000 ct; 40 % Beleg der Nutzungseinlage = 500.000 ct.
        $this->assertSame(1250000, (int) $row->depreciation_cents);
        $this->assertSame(500000, (int) $row->nutzungseinlage_beleg_cents);
    }

    public function test_a_business_group_entnahme_includes_land(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $land = $this->createAsset($token, [
            'name' => 'Betriebsgrundstück',
            'asset_kind' => 'land',
            'cost_cents' => 10000000,
            'purchase_date' => '2010-01-15',
        ]);
        $building = $this->createAsset($token, [
            'name' => 'Betriebsgebäude',
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
            'cost_cents' => 12000000,
            'purchase_date' => '2026-01-15',
        ]);
        $groupId = $this->createGroup($token, 'Betriebs-Set', 60);
        $this->assign($token, $groupId, $land);
        $this->assign($token, $groupId, $building);

        // EUE-055/D-85: die Entnahme summiert die Kosten ALLER Mitglieder —
        // (10.000.000 + 12.000.000) × 40 % privat = 8.800.000 ct — auch des
        // Grundstücks, das selbst keine AfA trägt.
        $entry = EaEntry::forCurrentBrand()
            ->where('receipt_no', EaAssetGroupService::RECEIPT_PREFIX.$groupId)
            ->where('kind_type', 'Entnahme')
            ->firstOrFail();
        $this->assertSame(8800000, (int) $entry->amount_cents);

        // Betriebliche Gruppen tragen keinen Beleg der Nutzungseinlage.
        $this->assertSame(0, EaAssetGroup::findOrFail($groupId)->years()->count());
    }

    public function test_a_land_only_group_removes_its_existing_nutzungseinlage_belege(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Wird Grundstück',
            'cost_cents' => 1200000,
        ]);
        $groupId = $this->createGroup($token, 'Einzel-Set', 30);
        $this->assign($token, $groupId, $asset);
        $this->assertCount(1, $this->groupYears($groupId));

        $this->updateAsset($token, $asset->id, [
            'asset_kind' => 'land',
            'useful_life_years' => null,
            'category' => null,
        ]);

        $this->assertSame(0, EaAssetGroup::findOrFail($groupId)->years()->count());
    }

    public function test_a_building_rate_change_resyncs_the_group(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $building = $this->createAsset($token, [
            'name' => 'Satzwechsel',
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
            'cost_cents' => 12000000,
        ]);
        $groupId = $this->createGroup($token, 'Satz-Set', 30);
        $this->assign($token, $groupId, $building);
        $this->assertSame(300000, (int) EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2026)->firstOrFail()->depreciation_cents);

        // 12.000.000 × 1,5 % = 180.000 ct.
        $this->updateAsset($token, $building->id, [
            'asset_kind' => 'building',
            'building_rate_per_10000' => 150,
        ]);

        $this->assertSame(180000, (int) EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2026)->firstOrFail()->depreciation_cents);
    }

    public function test_a_kind_change_from_movable_to_building_resyncs_the_group(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Wird Gebäude',
            'cost_cents' => 1200000,
            'useful_life_years' => 10,
        ]);
        $groupId = $this->createGroup($token, 'Art-Set', 30);
        $this->assign($token, $groupId, $asset);
        // 1.200.000 / 10 = 120.000 ct.
        $this->assertSame(120000, (int) EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2026)->firstOrFail()->depreciation_cents);

        // 1.200.000 × 2,5 % = 30.000 ct. Die Nutzungsdauer bleibt bei 10 —
        // als Stammdatum für Gebäude zulässig und für den Satzplan irrelevant,
        // damit nur der Kind-Wechsel den Resync auslöst.
        $this->updateAsset($token, $asset->id, [
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
        ]);

        $this->assertSame(30000, (int) EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2026)->firstOrFail()->depreciation_cents);
    }

    public function test_a_later_member_joins_the_group_nutzungseinlage_beleg_only_from_its_acquisition_year(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $older = $this->createAsset($token, [
            'name' => 'Älteres Gut',
            'cost_cents' => 2500000,
            'useful_life_years' => 10,
            'purchase_date' => '2020-01-15',
        ]);
        $newer = $this->createAsset($token, [
            'name' => 'Neueres Gut',
            'cost_cents' => 2500000,
            'useful_life_years' => 10,
            'purchase_date' => '2026-01-15',
        ]);
        $groupId = $this->createGroup($token, 'Zuwachs-Set', 40);
        $this->assign($token, $groupId, $older);
        $this->assign($token, $groupId, $newer);

        // Je Gut 2.500.000 / 10 = 250.000 ct AfA, 40 % = 100.000 ct
        // Beleg der Nutzungseinlage. 2020–2025 trägt nur das ältere Gut; ab 2026 beide.
        $rows = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->get();
        $this->assertSame([2020, 2021, 2022, 2023, 2024, 2025, 2026], $rows->pluck('year')
            ->map(static fn (mixed $year): int => (int) $year)->all());
        $this->assertSame(
            [100000, 100000, 100000, 100000, 100000, 100000, 200000],
            $rows->pluck('nutzungseinlage_beleg_cents')->map(static fn (mixed $cents): int => (int) $cents)->all(),
        );
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function createAsset(string $token, array $overrides = []): EaAsset
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', array_merge([
            'name' => 'Gruppengut',
            'invoice_no' => 'GK-'.uniqid(),
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => 'linear',
        ], $overrides));
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
    }

    private function createGroup(string $token, string $name, int $share): int
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => $name, 'business_share' => $share,
        ]);
        $response->assertCreated();

        return (int) $response->json('group.id');
    }

    private function assign(string $token, int $groupId, EaAsset $asset): void
    {
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
            ->assertOk();
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function updateAsset(string $token, int $assetId, array $overrides): void
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($assetId);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$assetId}", array_merge([
                'name' => $asset->name,
                'invoice_no' => $asset->invoice_no,
                'supplier' => $asset->supplier,
                'purchase_date' => $asset->purchase_date->format('Y-m-d'),
                'cost_cents' => (int) $asset->cost_cents,
                'useful_life_years' => $asset->useful_life_years,
                'business_share' => (int) $asset->business_share,
                'method' => $asset->method,
                'degressive_rate' => $asset->degressive_rate,
                'category' => $asset->category,
                'is_nutzungseinlage' => (bool) $asset->is_nutzungseinlage,
            ], $overrides))
            ->assertOk();
    }

    /**
     * @return list<int>
     */
    private function groupYears(int $groupId): array
    {
        return EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->pluck('year')
            ->map(static fn (mixed $year): int => (int) $year)
            ->values()
            ->all();
    }
}
