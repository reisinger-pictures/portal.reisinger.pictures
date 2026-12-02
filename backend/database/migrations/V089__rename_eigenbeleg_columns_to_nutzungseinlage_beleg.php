<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V089 · interne Belege: `eigenbeleg_*` → `nutzungseinlage_beleg_*` (D-131, #289).
 *
 * Schema: sechs echte `renameColumn`-Umbenennungen — je drei Spalten auf
 * `ea_asset_years` und `ea_asset_group_years`. Spaltentyp, Nullability,
 * Indizes und alle gespeicherten Werte bleiben unverändert; es entsteht keine
 * zweite Spalte und keine Kopie.
 *
 * Backfill: keiner. Vergebene Nummern (`EB-…`, `EBG-…`) und vorhandene
 * `ea_number_sequences.eb`-Zeilen bleiben byte-identisch; neue Nummern kommen
 * aus den Kreisen `ne` (Beleg der Nutzungseinlage) und `ia` (interne Ausgabe).
 * Audit-Zeilen mit den Altnamen `eigenbeleg_created` werden nicht umgeschrieben.
 * Abgelegte PDF-Namen/-Pfade und gepinnte EUE-Texte bleiben unverändert.
 *
 * Rollback: `down()` kehrt die sechs Umbenennungen in umgekehrter Reihenfolge
 * zurück, wiederum nur für tatsächlich vorhandene Spalten.
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md,
 * Abschnitt „Schema-Entscheidung V089". Migrationsfrontier / AD-2:
 * features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    /** @var array<string, array<string, string>> */
    private const RENAMES = [
        'ea_asset_years' => [
            'eigenbeleg_no' => 'nutzungseinlage_beleg_no',
            'eigenbeleg_cents' => 'nutzungseinlage_beleg_cents',
            'eigenbeleg_created_at' => 'nutzungseinlage_beleg_created_at',
        ],
        'ea_asset_group_years' => [
            'eigenbeleg_no' => 'nutzungseinlage_beleg_no',
            'eigenbeleg_cents' => 'nutzungseinlage_beleg_cents',
            'eigenbeleg_created_at' => 'nutzungseinlage_beleg_created_at',
        ],
    ];

    public function up(): void
    {
        $this->rename(true);
    }

    public function down(): void
    {
        $this->rename(false);
    }

    private function rename(bool $toCanonical): void
    {
        foreach (self::RENAMES as $table => $columns) {
            if (! Schema::hasTable($table)) {
                continue;
            }

            foreach ($columns as $old => $new) {
                $from = $toCanonical ? $old : $new;
                $to = $toCanonical ? $new : $old;
                if (! Schema::hasColumn($table, $from) || Schema::hasColumn($table, $to)) {
                    continue;
                }

                Schema::table($table, static function (Blueprint $blueprint) use ($from, $to): void {
                    $blueprint->renameColumn($from, $to);
                });
            }
        }
    }
};
