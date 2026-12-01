<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Support\BrandRegistry;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V084 (#D-129): echte Umbenennung des Nutzungseinlagen-Flags und set-basierter
 * Scope-Wechsel in `ea_assets` und `ea_asset_years`.
 *
 * Der Test-Database ist V084 bereits angewendet. Der Altzustand wird daher
 * explizit nachgebaut (Spalte zurückbenennen, Scope-Werte zurücksetzen) und
 * nach jedem Test wieder in den kanonischen Zustand überführt, damit kein
 * nachfolgender Test die simulierte alte Spalte sieht.
 */
class EaNutzungseinlageMigrationTest extends EaBookkeepingTestCase
{
    private const ASSETS = 'ea_assets';

    private const YEARS = 'ea_asset_years';

    private const OLD_COLUMN = 'is_private_investment';

    private const NEW_COLUMN = 'is_nutzungseinlage';

    private const OLD_SCOPE = 'private';

    private const NEW_SCOPE = 'nutzungseinlage';

    private const BUSINESS_SCOPE = 'business';

    private const PRIVATE_COST_CENTS = 123456;

    private const BUSINESS_COST_CENTS = 654321;

    private const PRIVATE_DEPRECIATION_CENTS = 11111;

    private const BUSINESS_DEPRECIATION_CENTS = 22222;

    private const PRIVATE_BOOK_VALUE_CENTS = 33333;

    private const BUSINESS_BOOK_VALUE_CENTS = 44444;

    public function test_up_renames_the_column_converts_both_scopes_and_is_idempotent(): void
    {
        $migration = $this->migration();

        try {
            $this->simulatePreV084State();
            $rows = $this->insertLegacyRows();
            $countsBefore = $this->counts();

            $this->assertTrue(Schema::hasColumn(self::ASSETS, self::OLD_COLUMN));
            $this->assertFalse(Schema::hasColumn(self::ASSETS, self::NEW_COLUMN));
            $this->assertSame(self::OLD_SCOPE, DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value('scope'));
            $this->assertSame(self::OLD_SCOPE, DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('scope'));

            $migration->up();

            // Die Umbenennung ist echt: alter Name weg, neuer Name da.
            $this->assertFalse(Schema::hasColumn(self::ASSETS, self::OLD_COLUMN));
            $this->assertTrue(Schema::hasColumn(self::ASSETS, self::NEW_COLUMN));

            // Beide Tabellen werden umgestellt, `business` bleibt unberührt.
            $this->assertSame(self::NEW_SCOPE, DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value('scope'));
            $this->assertSame(self::NEW_SCOPE, DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('scope'));
            $this->assertSame(self::BUSINESS_SCOPE, DB::table(self::ASSETS)->where('id', $rows['businessAsset'])->value('scope'));
            $this->assertSame(self::BUSINESS_SCOPE, DB::table(self::YEARS)->where('id', $rows['businessYear'])->value('scope'));
            $this->assertSame(0, DB::table(self::ASSETS)->where('scope', self::OLD_SCOPE)->count());
            $this->assertSame(0, DB::table(self::YEARS)->where('scope', self::OLD_SCOPE)->count());

            // Der umbenannte Boolean und alle Cent-Beträge bleiben erhalten.
            $this->assertSame(1, (int) DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value(self::NEW_COLUMN));
            $this->assertSame(0, (int) DB::table(self::ASSETS)->where('id', $rows['businessAsset'])->value(self::NEW_COLUMN));
            $this->assertSame(self::PRIVATE_COST_CENTS, (int) DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value('cost_cents'));
            $this->assertSame(self::BUSINESS_COST_CENTS, (int) DB::table(self::ASSETS)->where('id', $rows['businessAsset'])->value('cost_cents'));
            $this->assertSame(self::PRIVATE_DEPRECIATION_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('depreciation_cents'));
            $this->assertSame(self::BUSINESS_DEPRECIATION_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['businessYear'])->value('depreciation_cents'));
            $this->assertSame(self::PRIVATE_BOOK_VALUE_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('book_value_cents'));
            $this->assertSame(self::BUSINESS_BOOK_VALUE_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['businessYear'])->value('book_value_cents'));
            $this->assertSame($countsBefore, $this->counts());

            $afterFirstRun = $this->snapshot();

            // Ein zweiter Lauf matcht keine Zeile mehr und ändert nichts.
            $migration->up();

            $this->assertSame($afterFirstRun, $this->snapshot());
        } finally {
            $migration->up();
        }
    }

    public function test_down_reverses_the_column_and_the_scopes_without_touching_money(): void
    {
        $migration = $this->migration();

        try {
            $this->simulatePreV084State();
            $rows = $this->insertLegacyRows();
            $countsBefore = $this->counts();

            $migration->up();
            $migration->down();

            $this->assertTrue(Schema::hasColumn(self::ASSETS, self::OLD_COLUMN));
            $this->assertFalse(Schema::hasColumn(self::ASSETS, self::NEW_COLUMN));
            $this->assertSame(self::OLD_SCOPE, DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value('scope'));
            $this->assertSame(self::OLD_SCOPE, DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('scope'));
            $this->assertSame(self::BUSINESS_SCOPE, DB::table(self::ASSETS)->where('id', $rows['businessAsset'])->value('scope'));
            $this->assertSame(self::BUSINESS_SCOPE, DB::table(self::YEARS)->where('id', $rows['businessYear'])->value('scope'));
            $this->assertSame(0, DB::table(self::ASSETS)->where('scope', self::NEW_SCOPE)->count());
            $this->assertSame(0, DB::table(self::YEARS)->where('scope', self::NEW_SCOPE)->count());

            $this->assertSame(1, (int) DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value(self::OLD_COLUMN));
            $this->assertSame(self::PRIVATE_COST_CENTS, (int) DB::table(self::ASSETS)->where('id', $rows['privateAsset'])->value('cost_cents'));
            $this->assertSame(self::BUSINESS_COST_CENTS, (int) DB::table(self::ASSETS)->where('id', $rows['businessAsset'])->value('cost_cents'));
            $this->assertSame(self::PRIVATE_DEPRECIATION_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('depreciation_cents'));
            $this->assertSame(self::BUSINESS_DEPRECIATION_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['businessYear'])->value('depreciation_cents'));
            $this->assertSame(self::PRIVATE_BOOK_VALUE_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['privateYear'])->value('book_value_cents'));
            $this->assertSame(self::BUSINESS_BOOK_VALUE_CENTS, (int) DB::table(self::YEARS)->where('id', $rows['businessYear'])->value('book_value_cents'));
            $this->assertSame($countsBefore, $this->counts());
        } finally {
            $migration->up();
        }
    }

    /** Simuliert den Zustand vor V084: alte Spalte und alter Scope-Wert. */
    private function simulatePreV084State(): void
    {
        if (Schema::hasColumn(self::ASSETS, self::NEW_COLUMN)) {
            Schema::table(self::ASSETS, static function (Blueprint $table): void {
                $table->renameColumn(self::NEW_COLUMN, self::OLD_COLUMN);
            });
        }

        foreach ([self::ASSETS, self::YEARS] as $table) {
            DB::table($table)->where('scope', self::NEW_SCOPE)->update(['scope' => self::OLD_SCOPE]);
        }
    }

    /** @return array{privateAsset: int, businessAsset: int, privateYear: int, businessYear: int} */
    private function insertLegacyRows(): array
    {
        $brand = BrandRegistry::currentId();
        $now = '2026-12-01 00:00:00';

        $privateAsset = (int) DB::table(self::ASSETS)->insertGetId([
            'brand' => $brand,
            'name' => 'Nutzungseinlage Altbestand',
            'invoice_no' => 'MIG-V084-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => self::PRIVATE_COST_CENTS,
            'useful_life_years' => 10,
            'business_share' => 40,
            'scope' => self::OLD_SCOPE,
            self::OLD_COLUMN => true,
            'method' => 'linear',
            'status' => 'active',
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        $businessAsset = (int) DB::table(self::ASSETS)->insertGetId([
            'brand' => $brand,
            'name' => 'Betriebsgut Altbestand',
            'invoice_no' => 'MIG-V084-2',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => self::BUSINESS_COST_CENTS,
            'useful_life_years' => 10,
            'business_share' => 100,
            'scope' => self::BUSINESS_SCOPE,
            self::OLD_COLUMN => false,
            'method' => 'linear',
            'status' => 'active',
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        $privateYear = (int) DB::table(self::YEARS)->insertGetId([
            'brand' => $brand,
            'ea_asset_id' => $privateAsset,
            'year' => 2026,
            'scope' => self::OLD_SCOPE,
            'method' => 'linear',
            'depreciation_cents' => self::PRIVATE_DEPRECIATION_CENTS,
            'book_value_cents' => self::PRIVATE_BOOK_VALUE_CENTS,
            'private_use_percent' => 60,
            'private_use_cents' => 1000,
            'business_use_cents' => 2000,
            'status' => 'planned',
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        $businessYear = (int) DB::table(self::YEARS)->insertGetId([
            'brand' => $brand,
            'ea_asset_id' => $businessAsset,
            'year' => 2026,
            'scope' => self::BUSINESS_SCOPE,
            'method' => 'linear',
            'depreciation_cents' => self::BUSINESS_DEPRECIATION_CENTS,
            'book_value_cents' => self::BUSINESS_BOOK_VALUE_CENTS,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 3000,
            'status' => 'planned',
            'created_at' => $now,
            'updated_at' => $now,
        ]);

        return [
            'privateAsset' => $privateAsset,
            'businessAsset' => $businessAsset,
            'privateYear' => $privateYear,
            'businessYear' => $businessYear,
        ];
    }

    /** @return array{assets: int, years: int} */
    private function counts(): array
    {
        return [
            'assets' => DB::table(self::ASSETS)->count(),
            'years' => DB::table(self::YEARS)->count(),
        ];
    }

    /** @return array{assets: list<array<string, mixed>>, years: list<array<string, mixed>>} */
    private function snapshot(): array
    {
        return [
            'assets' => DB::table(self::ASSETS)->orderBy('id')->get()
                ->map(static fn (object $row): array => (array) $row)->all(),
            'years' => DB::table(self::YEARS)->orderBy('id')->get()
                ->map(static fn (object $row): array => (array) $row)->all(),
        ];
    }

    private function migration(): Migration
    {
        $migration = require database_path('migrations/V084__nutzungseinlage_identifiers.php');

        if (! $migration instanceof Migration) {
            $this->fail('V084 did not return a Migration instance.');
        }

        return $migration;
    }
}
