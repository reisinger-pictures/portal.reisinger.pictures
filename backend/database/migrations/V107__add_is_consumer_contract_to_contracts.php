<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V107 · Contract-level "Verbrauchervertrag (FAGG)" switch (Issue #467).
 *
 * Schema: one non-null boolean column on `contracts` with `default false`,
 * guarded by `hasTable`/`hasColumn`. A new contract is off until a human
 * deliberately enables it; there is no derivation from profile, order,
 * gallery or category. When set, the signer must separately confirm the
 * early-performance declaration (§ 18 Abs. 1 Z 1 FAGG) before signing, and
 * the confirmation is stored as audit evidence on the `signed` log.
 *
 * Backfill: none. Existing contracts stay off; no row is rewritten and no
 * declaration is inferred for signatures already given.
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
        if (! Schema::hasTable('contracts') || Schema::hasColumn('contracts', 'is_consumer_contract')) {
            return;
        }

        Schema::table('contracts', function (Blueprint $table): void {
            $table->boolean('is_consumer_contract')->default(false);
        });
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }
};
