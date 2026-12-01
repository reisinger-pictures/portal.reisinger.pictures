<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V084 · deutsche Bezeichner der Nutzungseinlage (Nutzungseinlage statt Privatanlage).
 *
 * Schema decision: `ea_assets.is_private_investment` wird mit `renameColumn`
 * in `is_nutzungseinlage` umbenannt. Das ist eine echte Umbenennung und keine
 * neue Spalte: der Boolean-Wert, seine Nullability und der Eloquent-Cast bleiben
 * erhalten. Die `scope`-Spalten behalten Typ und Länge (15 Zeichen passen in
 * varchar(16)); nur ihr gespeicherter Wert ändert sich. Die 50-%-Grenze des
 * Betriebsanteils bleibt unverändert — es wird keine Zuordnung neu berechnet.
 *
 * Backfill decision: set-basiertes UPDATE aller Zeilen, deren `scope` in
 * `ea_assets.scope` oder `ea_asset_years.scope` den Altwert 'private' trägt,
 * auf 'nutzungseinlage'. Beide Tabellen werden ohne Chunking aktualisiert; die
 * Operation ist idempotent, weil bereits kanonische Zeilen nicht gematcht
 * werden. Es werden keine Werte erfunden und keine Zeilen angelegt. Nach up()
 * gibt es weder den alten Spaltennamen noch einen Alt-Scope-Wert.
 *
 * Rollback decision: anders als bei additiven Migrationen ist die Umbenennung
 * nicht folgenlos ignorierbar, daher stellt down() den alten Zustand her:
 * zuerst werden alle kanonischen Scope-Werte in beiden Tabellen auf 'private'
 * zurückgesetzt, dann wird die Spalte zurück in `is_private_investment`
 * umbenannt.
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md, §V084.
 * Migrationsfrontier / AD-2: features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    private const ASSETS = 'ea_assets';

    private const YEARS = 'ea_asset_years';

    private const OLD_COLUMN = 'is_private_investment';

    private const NEW_COLUMN = 'is_nutzungseinlage';

    private const OLD_SCOPE = 'private';

    private const NEW_SCOPE = 'nutzungseinlage';

    public function up(): void
    {
        if (Schema::hasTable(self::ASSETS)
            && Schema::hasColumn(self::ASSETS, self::OLD_COLUMN)
            && ! Schema::hasColumn(self::ASSETS, self::NEW_COLUMN)) {
            Schema::table(self::ASSETS, static function (Blueprint $table): void {
                $table->renameColumn(self::OLD_COLUMN, self::NEW_COLUMN);
            });
        }

        $this->convertScopes(self::OLD_SCOPE, self::NEW_SCOPE);
    }

    public function down(): void
    {
        $this->convertScopes(self::NEW_SCOPE, self::OLD_SCOPE);

        if (Schema::hasTable(self::ASSETS)
            && Schema::hasColumn(self::ASSETS, self::NEW_COLUMN)
            && ! Schema::hasColumn(self::ASSETS, self::OLD_COLUMN)) {
            Schema::table(self::ASSETS, static function (Blueprint $table): void {
                $table->renameColumn(self::NEW_COLUMN, self::OLD_COLUMN);
            });
        }
    }

    private function convertScopes(string $from, string $to): void
    {
        foreach ([self::ASSETS, self::YEARS] as $table) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, 'scope')) {
                continue;
            }

            DB::table($table)->where('scope', $from)->update(['scope' => $to]);
        }
    }
};
