<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V086 · Lieferanten-Rechnungsnummer der Anlagegüter (#211, Owner-Entscheidung 2026-12-02).
 *
 * Schema: neue nullable Spalte `ea_assets.supplier_invoice_no` (string 64) für
 * die echte, vom Lieferanten vergebene Rechnungsnummer als Freitext. Der
 * bestehende, NOT NULL gebliebene Schlüssel `invoice_no` wird ab #211 zur
 * intern vergebenen, schreibgeschützten Belegnummer `ANG-<Jahr>-<NNNN>`.
 *
 * Backfill: keiner. Bestehende `invoice_no`-Werte bleiben byte-identisch, auch
 * wenn sie keinem Format entsprechen; es wird nichts umgeschrieben und keine
 * Lieferantennummer aus Altdaten abgeleitet.
 *
 * Rollback: die hinzugefügte Spalte wird entfernt; vorhandene Daten in
 * `invoice_no` bleiben davon unberührt.
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md, §V086.
 * Migrationsfrontier / AD-2: features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    private const TABLE = 'ea_assets';

    private const COLUMN = 'supplier_invoice_no';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE) || Schema::hasColumn(self::TABLE, self::COLUMN)) {
            return;
        }

        Schema::table(self::TABLE, static function (Blueprint $table): void {
            $table->string(self::COLUMN, 64)->nullable();
        });
    }

    public function down(): void
    {
        if (! Schema::hasTable(self::TABLE) || ! Schema::hasColumn(self::TABLE, self::COLUMN)) {
            return;
        }

        Schema::table(self::TABLE, static function (Blueprint $table): void {
            $table->dropColumn(self::COLUMN);
        });
    }
};
