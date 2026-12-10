<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V104 · Belegnummern erst in der Abschlussvorbereitung (Issue #384).
 *
 * Vertrag: `features/ea/08-belegnummern-im-abschluss.md` (§6).
 *
 * Schema:
 * - `ea_assets.invoice_no` wird nullable: ein Anlagegut entsteht ohne
 *   Nummer; `ANG-<Jahr>-<NNN>` vergibt erst die Abschlussvorbereitung.
 * - `ea_invoice_preparations.invoice_number` wird nullable; der
 *   Unique-Index `(brand, invoice_number)` bleibt unverändert (PostgreSQL
 *   lässt mehrere NULL-Werte zu).
 * - Neue Tabelle `ea_asset_directory_switches`: der strukturelle
 *   Verzeichniswechsel-Datensatz. `switchDirectory()` schreibt nur diese
 *   Zeile; Dokument, PDF und Nummer (`WECHSEL-…`) entstehen erst in der
 *   Abschlussvorbereitung des Wechseljahrs.
 *
 * Backfill: keiner. Alle bestehenden Nummern bleiben byte-identisch,
 * keine Zeile wird gelöscht oder umgeschrieben.
 *
 * Rollback: `down()` ist leer (Repo-Regel: deployte Migrationen werden
 * nie zurückgerollt, Vertrag §6).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ea_assets') && Schema::hasColumn('ea_assets', 'invoice_no')) {
            Schema::table('ea_assets', function (Blueprint $table): void {
                $table->string('invoice_no', 64)->nullable()->change();
            });
        }

        if (Schema::hasTable('ea_invoice_preparations') && Schema::hasColumn('ea_invoice_preparations', 'invoice_number')) {
            Schema::table('ea_invoice_preparations', function (Blueprint $table): void {
                $table->string('invoice_number', 64)->nullable()->change();
            });
        }

        if (! Schema::hasTable('ea_asset_directory_switches')) {
            Schema::create('ea_asset_directory_switches', function (Blueprint $table): void {
                $table->id();
                $table->string('brand', 16);
                // Namens-Snapshot des Guts zum Wechselzeitpunkt (#384-Fix):
                // der Beleg wird erst in der Vorbereitung erzeugt und muss
                // den damaligen Namen tragen, auch wenn das Gut später
                // umbenannt wird.
                $table->string('name', 190);
                $table->foreignId('ea_asset_id')
                    ->constrained('ea_assets')
                    ->cascadeOnDelete();
                $table->string('old_scope', 32);
                $table->string('new_scope', 32);
                $table->smallInteger('business_share');
                $table->string('reason', 2000);
                $table->timestamp('switched_at', 6);
                $table->foreignId('ea_document_id')
                    ->nullable()
                    ->constrained('ea_documents')
                    ->nullOnDelete();
                $table->string('receipt_no', 64)->nullable();
                $table->timestamps();

                $table->index(['brand', 'ea_asset_id']);
            });
        }
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }
};
