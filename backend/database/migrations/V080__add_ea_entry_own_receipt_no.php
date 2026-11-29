<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * #172: a booking may carry the owner's own receipt number next to the
 * system-assigned one.
 *
 * Booking receipts (`ea_entries.receipt_no`) are required and, for a monthly
 * Eigenbeleg, produced by the server (`EB-<Jahr>-<Monat>-<ID>`). That number
 * stays the stable system identity and is never rewritten. `own_receipt_no` is
 * an optional, free-text reference the owner writes next to it — for example
 * the number of the paper receipt — and is shown as its own column in the
 * journal and in the receipt list. Both numbers are separate fields; neither
 * overrides the other.
 *
 * Schema decision: one additive nullable `string(64)` column on `ea_entries`,
 * the same width as `receipt_no`. No index: the column is display data, not an
 * identity or lookup key.
 *
 * Backfill decision: none. Existing rows keep `null` — no number is invented,
 * copied from `receipt_no` or reinterpreted.
 *
 * Rollback decision: `down()` is intentionally empty per repository policy.
 *
 * Schema-/Backfill-/Rollback decision to be recorded in AD-2:
 * features/tech/07-architectural-decisions.md; contract:
 * features/ea/04-data-model.md.
 */
return new class extends Migration
{
    private const TABLE = 'ea_entries';

    private const COLUMN = 'own_receipt_no';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE) || Schema::hasColumn(self::TABLE, self::COLUMN)) {
            return;
        }

        Schema::table(self::TABLE, function (Blueprint $table): void {
            $table->string(self::COLUMN, 64)->nullable()->after('receipt_no');
        });
    }

    public function down(): void
    {
        // down() is never executed in this repository.
    }
};
