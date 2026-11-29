<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * D-128 (#151): Wirtschaftsgutart am Anlagegut.
 *
 * `movable` bleibt der Default und damit das Verhalten des Altbestands;
 * `building` trägt einen festen AfA-Satz (2,5 % oder 1,5 % pro Jahr als
 * Basispunkte), `land` hat weder Nutzungsdauer noch AfA-Kennzahl und damit
 * keinen Jahresplan. Die Spalte `useful_life_years` wird nullable, weil
 * Grund und Boden keine Nutzungsdauer besitzt; bestehende Zeilen behalten
 * ihren Wert.
 *
 * Rein additiv, kein Backfill. `down()` bleibt nach Repository-Policy leer.
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md,
 * Abschnitt „Schema-Entscheidung V082".
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('ea_assets')) {
            return;
        }

        $add = array_values(array_filter(
            ['asset_kind', 'building_rate_per_10000'],
            static fn (string $column): bool => ! Schema::hasColumn('ea_assets', $column),
        ));

        if ($add !== []) {
            Schema::table('ea_assets', function (Blueprint $table) use ($add): void {
                if (in_array('asset_kind', $add, true)) {
                    // Default `movable`: der Altbestand ist beweglich, und ein
                    // älterer Schreibpfad ohne die Spalte bleibt gültig.
                    $table->string('asset_kind', 16)->default('movable');
                }
                if (in_array('building_rate_per_10000', $add, true)) {
                    // 250 = 2,5 %, 150 = 1,5 % (Basispunkte, ganze Zahl).
                    $table->integer('building_rate_per_10000')->nullable();
                }
            });
        }

        $usefulLife = collect(Schema::getColumns('ea_assets'))->firstWhere('name', 'useful_life_years');

        if ($usefulLife !== null && ($usefulLife['nullable'] ?? false) === false) {
            Schema::table('ea_assets', function (Blueprint $table): void {
                $table->integer('useful_life_years')->nullable()->change();
            });
        }
    }

    public function down(): void
    {
        // Rollback wird nach Repository-Policy nicht ausgeführt.
    }
};
