<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Query\Builder as QueryBuilder;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V099 · One shared name for both workflow board views (Issue #349).
 *
 * `workflow_items` is one record with two optional status tracks. The project
 * view used `client_name` and the photo view used `title`, so the same record
 * could show two different names. `name` becomes the single source of truth;
 * the legacy columns stay in place for old rows and external callers, but no
 * write path uses them as a name source any more.
 *
 * Schema: one nullable `string(255)` column with a `hasColumn` guard.
 *
 * Backfill: set-based, preferring a non-empty `client_name` over a non-empty
 * `title`. Only rows that actually carry one of those values are touched; rows
 * with both legacy columns null or empty keep `name = null` instead of getting
 * an invented name. No row is created or deleted.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('workflow_items')) {
            return;
        }

        if (! Schema::hasColumn('workflow_items', 'name')) {
            Schema::table('workflow_items', static function (Blueprint $table): void {
                $table->string('name', 255)->nullable();
            });
        }

        DB::table('workflow_items')
            ->whereNull('name')
            ->where(static function (QueryBuilder $query): void {
                $query->whereNotNull('client_name')
                    ->where('client_name', '!=', '')
                    ->orWhere(static function (QueryBuilder $query): void {
                        $query->whereNotNull('title')->where('title', '!=', '');
                    });
            })
            ->update(['name' => DB::raw("COALESCE(NULLIF(client_name, ''), NULLIF(title, ''))")]);
    }

    public function down(): void
    {
        // Deployed migrations are never rolled back.
    }
};
