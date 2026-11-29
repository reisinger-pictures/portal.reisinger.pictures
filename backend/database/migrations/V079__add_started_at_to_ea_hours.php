<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * EAR · Stunden tragen Datum und Uhrzeit (D-116, Issue #119).
 *
 * `ea_hours` ordnete eine Leistung bisher nur über `year`, `month` und einen
 * Tag 1–31 zu. Der Owner hat am 2026-11-29 entschieden, dass Datum und Uhrzeit
 * die fachliche Quelle sind: Monat und Sortierung leiten sich aus dem
 * Zeitstempel ab. `year`, `month` und `day` bleiben als abgeleitete,
 * kompatible Spalten erhalten, damit bestehende Auswertungen unverändert
 * lesen können.
 *
 * Schema (rein additiv): nullable `started_at` plus Index
 * `(brand, started_at)`. Bestehende Zeilen behalten ihre Dauer; `year`,
 * `month` und `day` werden nicht verändert. Es wird keine Zeile gelöscht.
 *
 * Backfill: jede Zeile mit `day = N` wird auf den *N.* ihres `year`/`month`
 * um 00:00 Uhr abgebildet. Liegt *N* über der Monatslänge (etwa 31. Februar),
 * wird auf den letzten Tag des Monats geklemmt, statt in den Folgemonat zu
 * rollen. Zeilen mit bereits gesetztem `started_at` bleiben unberührt; der
 * Lauf ist damit wiederholbar.
 *
 * Rollback: `down()` ist nach Repository-Policy absichtlich leer. Die Spalte
 * ist nullable und stört keinen älteren Leser.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/tech/07-architectural-decisions.md (AD-2) und
 * features/ea/04-data-model.md, Abschnitt „Schema-Entscheidung V079".
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('ea_hours')) {
            return;
        }

        if (! Schema::hasColumn('ea_hours', 'started_at')) {
            Schema::table('ea_hours', function (Blueprint $table): void {
                $table->timestamp('started_at')->nullable();
            });
        }

        $this->backfill();

        if (! Schema::hasIndex('ea_hours', 'ea_hours_brand_started_at_index')) {
            Schema::table('ea_hours', function (Blueprint $table): void {
                $table->index(['brand', 'started_at'], 'ea_hours_brand_started_at_index');
            });
        }
    }

    private function backfill(): void
    {
        DB::table('ea_hours')
            ->whereNull('started_at')
            ->orderBy('id')
            ->chunkById(200, function ($rows): void {
                foreach ($rows as $row) {
                    $year = (int) $row->year;
                    $month = (int) $row->month;
                    $day = (int) $row->day;

                    if ($month < 1 || $month > 12) {
                        $month = 1;
                    }

                    $daysInMonth = (int) (new DateTimeImmutable(sprintf('%04d-%02d-01', $year, $month)))->format('t');
                    $day = max(1, min($day, $daysInMonth));

                    DB::table('ea_hours')->where('id', $row->id)->update([
                        'started_at' => sprintf('%04d-%02d-%02d 00:00:00', $year, $month, $day),
                    ]);
                }
            });
    }

    public function down(): void
    {
        // Per Repository-Policy werden deployte Migrationen nicht zurückgerollt.
    }
};
