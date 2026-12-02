<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V090 · Mikrosekunden-Präzision für Signatur- und Auditzeiten (#295).
 *
 * Schema: `ea_documents.signed_at` und `ea_audit_logs.created_at` wechseln von
 * `timestamp(0)` auf `timestamp(6)` (PostgreSQL `timestamp(6) without time
 * zone`, MariaDB `timestamp(6) NULL`). Nullability, Defaults und Indizes
 * bleiben unverändert; `updated_at` wird nicht angefasst. Laravel 13 unterstützt
 * `->change()` nativ (kein doctrine/dbal): PostgreSQL emittiert
 * `ALTER COLUMN … TYPE timestamp(6)`, MariaDB `MODIFY COLUMN … timestamp(6)`,
 * SQLite baut die Tabelle neu und führt die Spalte als `datetime`.
 *
 * Backfill: keiner. Gespeicherte ganze Sekunden behalten ihren Wert; keine
 * Zeile wird umgeschrieben. EaDocument und EaAuditLog schreiben und lesen ihre
 * Zeitpunkte mit `$dateFormat = 'Y-m-d H:i:s.u'`; ohne dieses Model-Format
 * würde Eloquent trotz `timestamp(6)` sekundengenau schreiben. Die JSON-Ausgabe
 * bleibt über `serializeDate()` unverändert.
 *
 * Rollback: `down()` setzt beide Spalten ausdrücklich auf Präzision 0 zurück.
 * Nachkommastellen, die seit der Migration gespeichert wurden, gehen dabei
 * verloren; dieser Datenverlust ist der Preis des Rollbacks und wird nicht
 * gepuffert.
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md,
 * Abschnitt „Schema-Entscheidung V090". Migrationsfrontier / AD-2:
 * features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    /** @var array<string, string> */
    private const COLUMNS = [
        'ea_audit_logs' => 'created_at',
        'ea_documents' => 'signed_at',
    ];

    public function up(): void
    {
        $this->setPrecision(6);
    }

    public function down(): void
    {
        $this->setPrecision(0);
    }

    private function setPrecision(int $precision): void
    {
        foreach (self::COLUMNS as $table => $column) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column)) {
                continue;
            }

            Schema::table($table, static function (Blueprint $blueprint) use ($column, $precision): void {
                $blueprint->timestamp($column, $precision)->nullable()->change();
            });
        }
    }
};
