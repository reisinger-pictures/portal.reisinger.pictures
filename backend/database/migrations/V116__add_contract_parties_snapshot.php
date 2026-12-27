<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V116 · Frozen contract parties for the signed document (Issue #505).
 *
 * Schema: add a nullable JSON `contracts.parties_snapshot` column. A null value
 * means the contract has not been closed with the new snapshot contract yet.
 *
 * Backfill: none. V117 backfills existing closed contracts after adding the
 * signer address fields; open contracts continue to use their signer rows.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('contracts') && ! Schema::hasColumn('contracts', 'parties_snapshot')) {
            Schema::table('contracts', static function (Blueprint $table): void {
                $table->json('parties_snapshot')->nullable();
            });
        }
    }

    public function down(): void
    {
        // Deployed migrations are never rolled back.
    }
};
