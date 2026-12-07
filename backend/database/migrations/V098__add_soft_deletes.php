<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V098 · Soft-delete columns for the first-wave MCP-deletable entities
 * (Issues #329/#330).
 *
 * A portal/MCP delete must never immediately destroy the row: it closes it for
 * normal queries and records the actor, while a human "Papierkorb" endpoint may
 * restore it. A separate 30-day purge job performs the physical delete.
 *
 * Schema: two nullable columns per table and one list index. `deleted_by` is a
 * UUID FK to `users` with `nullOnDelete`, so deleting an actor never destroys
 * the soft-deleted record and its audit trail. Brand-scoped tables get an
 * index on (brand, deleted_at); `lightroom_catalogs` is owned by a user and has
 * no brand column, so it gets a plain `deleted_at` index.
 *
 * Backfill: none. Existing rows keep `deleted_at`/`deleted_by` null and stay
 * visible exactly as before.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    /** @var array<string, array{columns: list<string>, index: string}> */
    private const TABLES = [
        'workflow_items' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'workflow_items_brand_deleted_at_index',
        ],
        'action_drafts' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'action_drafts_brand_deleted_at_index',
        ],
        'ea_invoice_preparations' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'ea_invoice_preparations_brand_deleted_at_index',
        ],
        'ea_entries' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'ea_entries_brand_deleted_at_index',
        ],
        'gallery_groups' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'gallery_groups_brand_deleted_at_index',
        ],
        'products' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'products_brand_deleted_at_index',
        ],
        'text_snippets' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'text_snippets_brand_deleted_at_index',
        ],
        'coupons' => [
            'columns' => ['brand', 'deleted_at'],
            'index' => 'coupons_brand_deleted_at_index',
        ],
        // User-owned, no brand column: a plain deleted_at index is the only
        // useful trash-list access path.
        'lightroom_catalogs' => [
            'columns' => ['deleted_at'],
            'index' => 'lightroom_catalogs_deleted_at_index',
        ],
    ];

    public function up(): void
    {
        foreach (self::TABLES as $tableName => $definition) {
            if (! Schema::hasTable($tableName)) {
                continue;
            }

            Schema::table($tableName, static function (Blueprint $table) use ($tableName, $definition): void {
                if (! Schema::hasColumn($tableName, 'deleted_at')) {
                    $table->timestamp('deleted_at')->nullable();
                }
                if (! Schema::hasColumn($tableName, 'deleted_by')) {
                    $table->foreignUuid('deleted_by')->nullable()->constrained('users')->nullOnDelete();
                }
                if (! Schema::hasIndex($tableName, $definition['index'])) {
                    $table->index($definition['columns'], $definition['index']);
                }
            });
        }
    }

    public function down(): void
    {
        // Deployed migrations are never rolled back.
    }
};
