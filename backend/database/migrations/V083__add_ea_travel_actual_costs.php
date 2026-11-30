<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * AUDIT-H4 / EUE-081: a trip may carry the actual drive and overnight costs.
 *
 * Schema decision: two additive nullable bigint columns on `ea_travel_trips`,
 * both in whole cents. They are optional inputs; when set they replace the
 * corresponding flat-rate component of the server-calculated row. No index:
 * the columns are display/accounting values, not lookup keys.
 *
 * Backfill decision: none. Existing rows keep `null` and their previously
 * calculated flat-rate amounts; no cost is invented from notes or receipts.
 *
 * Rollback decision: `down()` is intentionally empty per repository policy.
 *
 * Schema-/Backfill-/Rollback decision to be recorded in AD-2:
 * features/tech/07-architectural-decisions.md; contract:
 * features/ea/04-data-model.md.
 */
return new class extends Migration
{
    private const TABLE = 'ea_travel_trips';

    private const COLUMNS = ['actual_drive_cents', 'actual_night_cents'];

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
                $table->bigInteger($column)->nullable()->after('night_cents');
            }
        });
    }

    public function down(): void
    {
        // down() is never executed in this repository.
    }
};
