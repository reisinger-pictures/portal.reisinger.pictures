<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * EAR · Buchungsverknüpfung am Gruppenjahr der Nutzungseinlage (#302, D-133).
 *
 * Eine private Anlagegruppe bucht seit D-133 genau eine AfA-Ausgabe je Jahr;
 * diese wird am Gruppenjahr verankert (analog zu `ea_asset_years.ea_entry_id`).
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/ea/04-data-model.md, Abschnitt „Schema-Entscheidung V091".
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('ea_asset_group_years')) {
            return;
        }

        $add = array_values(array_filter(
            ['ea_entry_id', 'booked_at'],
            static fn (string $column): bool => ! Schema::hasColumn('ea_asset_group_years', $column),
        ));

        if ($add === []) {
            return;
        }

        Schema::table('ea_asset_group_years', function (Blueprint $table) use ($add): void {
            if (in_array('ea_entry_id', $add, true)) {
                $table->foreignId('ea_entry_id')->nullable()->constrained('ea_entries')->nullOnDelete();
            }
            if (in_array('booked_at', $add, true)) {
                $table->timestamp('booked_at')->nullable();
            }
        });
    }

    /** #302: die beiden neuen Spalten werden entfernt; alle Bestandsdaten bleiben. */
    public function down(): void
    {
        if (! Schema::hasTable('ea_asset_group_years')) {
            return;
        }

        Schema::table('ea_asset_group_years', function (Blueprint $table): void {
            if (Schema::hasColumn('ea_asset_group_years', 'ea_entry_id')) {
                $table->dropConstrainedForeignId('ea_entry_id');
            }
            if (Schema::hasColumn('ea_asset_group_years', 'booked_at')) {
                $table->dropColumn('booked_at');
            }
        });
    }
};
