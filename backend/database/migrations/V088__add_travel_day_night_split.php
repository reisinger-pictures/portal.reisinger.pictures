<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V088 · Tages-/Nachtaufteilung gespeicherter Reisen (Issue #285,
 * Owner-Entscheidung 2026-12-02).
 *
 * Schema: additive Spalten an `ea_travel_trips` — `nights`, `business_days`
 * und `business_nights` (ganze Einheiten), `day_plan` und `night_plan` (JSON
 * mit je Zeile Nutzung, Ist-Cent und Grund) sowie `night_business_cents`
 * (ganze Cent für die Buchung mit eigenem Übernachtungsbeleg). Kein Index:
 * die Werte werden angezeigt und gebucht, aber nicht als Suchschlüssel
 * verwendet.
 *
 * Backfill: keiner. Bestandsreisen ohne Aufteilung behalten null und werden
 * als Aggregatzeilen angezeigt (`Keine Tages-/Nachtaufteilung gespeichert`);
 * bei der Monatskappung zählt bei ihnen weiterhin `days` als Nächte.
 *
 * Rollback: `down()` bleibt nach Repository-Policy leer; alter Code liest die
 * bisherigen Spalten und ignoriert die neuen.
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md.
 * Migrationsfrontier / AD-2: features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    private const TABLE = 'ea_travel_trips';

    private const COLUMNS = [
        'nights', 'business_days', 'business_nights',
        'day_plan', 'night_plan', 'night_business_cents',
    ];

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }

        $add = array_values(array_filter(
            self::COLUMNS,
            static fn (string $column): bool => ! Schema::hasColumn(self::TABLE, $column),
        ));

        if ($add === []) {
            return;
        }

        Schema::table(self::TABLE, function (Blueprint $table) use ($add): void {
            foreach ($add as $column) {
                match ($column) {
                    'day_plan', 'night_plan' => $table->json($column)->nullable()->after('days'),
                    'night_business_cents' => $table->bigInteger($column)->nullable()->after('business_cents'),
                    default => $table->integer($column)->nullable()->after('days'),
                };
            }
        });
    }

    public function down(): void
    {
        // down() wird nach Repository-Policy nicht ausgeführt.
    }
};
