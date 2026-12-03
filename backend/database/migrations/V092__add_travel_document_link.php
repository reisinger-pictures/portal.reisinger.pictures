<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * EAR · optionale Belegdatei-Verknüpfung einer Reise (Issue #305).
 *
 * Schema: eine nullable Spalte `document_id` (FK auf `ea_documents`,
 * `nullOnDelete`) an `ea_travel_trips` samt Unique-Index `(brand, document_id)`.
 * Der Index ist mehrfach-NULL-fähig und sperrt nur, dass derselbe Beleg zwei
 * Reisen desselben Brands gleichzeitig zugeordnet ist. `receipt_no` bleibt die
 * eigene, eindeutige Geschäftsreferenz der Reise und wird nicht verändert.
 *
 * Backfill: keiner. Bestandsreisen behalten `null`; es wird kein Beleg aus
 * einer Belegnummer oder einem Dateinamen erfunden.
 *
 * Rollback: `down()` entfernt den Unique-Index und die FK-Spalte; die
 * Belegzeilen selbst bleiben unangetastet.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/ea/04-data-model.md, Abschnitt „Schema-Entscheidung V092";
 * Migrationsfrontier in features/tech/07-architectural-decisions.md (AD-2).
 */
return new class extends Migration
{
    private const TABLE = 'ea_travel_trips';

    private const INDEX = 'ea_travel_trips_brand_document_unique';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }

        if (! Schema::hasColumn(self::TABLE, 'document_id')) {
            Schema::table(self::TABLE, function (Blueprint $table): void {
                $table->foreignId('document_id')->nullable()->constrained('ea_documents')->nullOnDelete();
            });
        }

        if (! Schema::hasIndex(self::TABLE, self::INDEX)) {
            Schema::table(self::TABLE, function (Blueprint $table): void {
                $table->unique(['brand', 'document_id'], self::INDEX);
            });
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::table(self::TABLE, function (Blueprint $table): void {
            if (Schema::hasIndex(self::TABLE, self::INDEX)) {
                $table->dropIndex(self::INDEX);
            }
            if (Schema::hasColumn(self::TABLE, 'document_id')) {
                $table->dropConstrainedForeignId('document_id');
            }
        });
    }
};
