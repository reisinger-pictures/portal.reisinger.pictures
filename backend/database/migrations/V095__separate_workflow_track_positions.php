<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V095 · Getrennte Positionsspalten für die beiden Workflow-Tracks (Issue #324).
 *
 * `workflow_items` trägt jetzt `project_position` und `photo_position` statt
 * einer geteilten `position`. Beide Spalten sind unsigned Integer mit Default 0
 * und werden unabhängig voneinander reindexiert; ein Move im einen Track
 * verändert die Reihenfolge im anderen Track nicht.
 *
 * Schema: die vier neuen Verbundindizes spiegeln die alten `(brand|owner_id,
 * Status, Position)`-Indizes mit der jeweiligen Positionsspalte. Danach werden
 * die alten Indizes und die Spalte `position` entfernt.
 *
 * Backfill: keiner. V094 ist noch nicht deployt, es gibt keine Produktionszeilen
 * mit der geteilten Spalte.
 *
 * Rollback: `down()` ist leer, deployte Migrationen werden nicht zurückgerollt.
 */
return new class extends Migration
{
    private const TABLE = 'workflow_items';

    private const OLD_COLUMN = 'position';

    /** @var array<string, list<string>> */
    private const NEW_INDEXES = [
        'workflow_items_brand_project_status_project_position_index' => ['brand', 'project_status', 'project_position'],
        'workflow_items_brand_photo_status_photo_position_index' => ['brand', 'photo_status', 'photo_position'],
        'workflow_items_owner_id_project_status_project_position_index' => ['owner_id', 'project_status', 'project_position'],
        'workflow_items_owner_id_photo_status_photo_position_index' => ['owner_id', 'photo_status', 'photo_position'],
    ];

    /** @var list<string> */
    private const OLD_INDEXES = [
        'workflow_items_brand_project_status_position_index',
        'workflow_items_brand_photo_status_position_index',
        'workflow_items_owner_id_project_status_position_index',
        'workflow_items_owner_id_photo_status_position_index',
    ];

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }

        if (! Schema::hasColumn(self::TABLE, 'project_position') || ! Schema::hasColumn(self::TABLE, 'photo_position')) {
            Schema::table(self::TABLE, function (Blueprint $table): void {
                if (! Schema::hasColumn(self::TABLE, 'project_position')) {
                    $table->unsignedInteger('project_position')->default(0);
                }
                if (! Schema::hasColumn(self::TABLE, 'photo_position')) {
                    $table->unsignedInteger('photo_position')->default(0);
                }
            });
        }

        foreach (self::NEW_INDEXES as $name => $columns) {
            if (! Schema::hasIndex(self::TABLE, $name)) {
                Schema::table(self::TABLE, function (Blueprint $table) use ($columns, $name): void {
                    $table->index($columns, $name);
                });
            }
        }

        // SQLite verweigert das Droppen einer Spalte, die noch in einem Index
        // vorkommt: erst die alten Indizes, dann die geteilte Spalte entfernen.
        foreach (self::OLD_INDEXES as $name) {
            if (Schema::hasIndex(self::TABLE, $name)) {
                Schema::table(self::TABLE, static function (Blueprint $table) use ($name): void {
                    $table->dropIndex($name);
                });
            }
        }

        if (Schema::hasColumn(self::TABLE, self::OLD_COLUMN)) {
            Schema::table(self::TABLE, static function (Blueprint $table): void {
                $table->dropColumn(self::OLD_COLUMN);
            });
        }
    }

    public function down(): void
    {
        // Deployte Migrationen werden nicht zurückgerollt (Repository-Policy).
    }
};
