<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V082 (#151/D-128): additive Wirtschaftsgutart am Anlagegut.
 *
 * Der Altbestand bleibt unberührt: `asset_kind` hat den Default `movable`,
 * `useful_life_years` ist nullable (nur Grund und Boden nutzt das), und ein
 * zweiter Migrationslauf ändert keine Zeile.
 */
class EaAssetKindMigrationTest extends EaBookkeepingTestCase
{
    public function test_the_migration_defaults_the_existing_stock_to_movable_and_is_idempotent(): void
    {
        $id = (int) DB::table('ea_assets')->insertGetId([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Altbestand',
            'invoice_no' => 'MIG-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 10,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
            'status' => 'active',
            'created_at' => '2026-11-29 00:00:00',
            'updated_at' => '2026-11-29 00:00:00',
        ]);

        $migration = require database_path('migrations/V082__ea_asset_kinds.php');
        $migration->up();
        $migration->up();

        $row = DB::table('ea_assets')->where('id', $id)->first();
        $this->assertSame('movable', $row->asset_kind);
        $this->assertNull($row->building_rate_per_10000);
        $this->assertSame(10, (int) $row->useful_life_years);

        $columns = collect(Schema::getColumns('ea_assets'))->keyBy('name');
        $this->assertStringContainsString('movable', (string) $columns['asset_kind']['default']);
        $this->assertTrue((bool) $columns['useful_life_years']['nullable']);
        $this->assertTrue((bool) $columns['building_rate_per_10000']['nullable']);
    }

    public function test_land_can_store_a_null_useful_life_without_touching_other_rows(): void
    {
        $id = (int) DB::table('ea_assets')->insertGetId([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Grundstück',
            'invoice_no' => 'MIG-2',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 500000,
            'asset_kind' => 'land',
            'useful_life_years' => null,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
            'status' => 'active',
            'created_at' => '2026-11-29 00:00:00',
            'updated_at' => '2026-11-29 00:00:00',
        ]);

        $row = DB::table('ea_assets')->where('id', $id)->first();
        $this->assertSame('land', $row->asset_kind);
        $this->assertNull($row->useful_life_years);
    }
}
