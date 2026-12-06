<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V093 · Bestandsmonate mit gespeicherter signierter Monats-PDF abschließen (D-135).
 *
 * Entscheidung: eine gespeicherte signierte Monatsbericht-PDF bedeutet fachlich,
 * dass der Monat abgeschlossen ist. Der Upload-Pfad schließt den Monat künftig
 * selbst; dieser einmalige Backfill zieht die Bestandsmonate nach.
 *
 * Schema: keines. `ea_monthly_reports` trägt `(brand, year, month)`, `status`
 * und `closed_at` bereits; es wird keine Spalte, kein Index und keine Tabelle
 * angefasst. Insbesondere bleibt `note` unverändert.
 *
 * Backfill: nur bestehende Zeilen mit `status <> 'closed'`, zu denen in
 * `ea_documents` im selben Brand, Jahr und Monat eine signierte Monatsfassung
 * liegt — `Monatsbericht-<J>-<MM>.pdf` oder der Altname
 * `Berichtigung-monthly-<J>-<MM>.pdf`, `signed_storage_path` nicht null,
 * neueste Zeile zuerst (höchste `id`), wie in `EaMonthLockService`. `closed_at`
 * ist das `signed_at` dieser Fassung, bei null der Migrationszeitpunkt. Andere
 * Brands, andere Monate, die gesonderte Berichtigung und nicht signierte
 * Fassungen zählen nicht. Geschlossene Zeilen behalten ihren Zeitpunkt; ohne
 * Nachweis bleibt die Zeile offen; neue Zeilen werden nicht erfunden. Der Lauf
 * ist idempotent.
 *
 * Rollback: `down()` ist leer, ein Rückwärts-Backfill gibt es nicht. Wieder-
 * öffnen bleibt der eigene, auditierte Weg (D-97/D-135).
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md,
 * Abschnitt „Schema-Entscheidung V093". Migrationsfrontier / AD-2:
 * features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    private const DOCUMENTS = 'ea_documents';

    private const REPORTS = 'ea_monthly_reports';

    public function up(): void
    {
        if (! Schema::hasTable(self::DOCUMENTS) || ! Schema::hasTable(self::REPORTS)) {
            return;
        }

        DB::table(self::REPORTS)
            ->where('status', '!=', 'closed')
            ->chunkById(100, function (Collection $reports): void {
                foreach ($reports as $report) {
                    $year = (int) $report->year;
                    $month = (int) $report->month;
                    $names = [
                        sprintf('Monatsbericht-%d-%02d.pdf', $year, $month),
                        sprintf('Berichtigung-monthly-%d-%02d.pdf', $year, $month),
                    ];

                    $document = DB::table(self::DOCUMENTS)
                        ->where('brand', $report->brand)
                        ->where('year', $year)
                        ->where('month', $month)
                        ->whereIn('original_name', $names)
                        ->whereNotNull('signed_storage_path')
                        ->orderByDesc('id')
                        ->first(['signed_at']);

                    if ($document === null) {
                        continue;
                    }

                    DB::table(self::REPORTS)
                        ->where('id', $report->id)
                        ->where('status', '!=', 'closed')
                        ->update([
                            'status' => 'closed',
                            'closed_at' => $document->signed_at ?? now(),
                        ]);
                }
            });
    }

    public function down(): void
    {
        // Deployte Migrationen werden nicht zurückgerollt; kein Rückwärts-Backfill.
    }
};
