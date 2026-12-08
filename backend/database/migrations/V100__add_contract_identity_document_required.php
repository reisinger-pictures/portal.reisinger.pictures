<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V100 · Contract-level "Ausweisdokument erforderlich" switch (Issue #343).
 *
 * Schema: one non-null boolean column on `contracts` with `default false`,
 * guarded by `hasColumn`. A new contract is off until a human deliberately
 * enables it; there is no derivation from profile, order, gallery or category.
 *
 * Backfill: none. Existing contracts stay off, regardless of their category;
 * no row is rewritten and no document is created.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/tech/07-architectural-decisions.md, AD-2, and
 * features/ecommerce/10-digital-contracts.md.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('contracts') || Schema::hasColumn('contracts', 'identity_document_required')) {
            return;
        }

        Schema::table('contracts', function (Blueprint $table): void {
            $table->boolean('identity_document_required')->default(false);
        });
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }
};
