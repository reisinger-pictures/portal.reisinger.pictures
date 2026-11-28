<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * EA Rechnung · Vorbereitete, noch unbezahlte Rechnungen (Portal #87).
 *
 * Eine Rechnungsvorbereitung ist sichtbar, aber buchhalterisch noch nicht
 * wirksam: sie erzeugt KEINE `ea_entries`-Zeile. Erst das Setzen des
 * Zahlungsdatums übernimmt sie über die bestehende Rechnungsübernahme und
 * erzeugt genau eine Einnahme. Dadurch entstehen für eine später tatsächlich
 * versandte Rechnung keine doppelten Erlöse.
 *
 * Schema: neue Tabelle `ea_invoice_preparations` mit Mandant, Rechnungsnummer,
 * Buchungsdatum, Bruttobetrag in ganzen Cent, optionaler Belegreferenz,
 * Zahlungsdatum und Notiz. `document_id` ist bewusst ohne Fremdschlüssel: ein
 * Beleg kann gelöscht werden, ohne die Vorbereitung zu verlieren.
 *
 * Backfill: keiner. Die Tabelle ist neu und startet leer; bestehende Buchungen
 * bleiben unverändert.
 *
 * Rollback: `down()` ist nach Repository-Policy absichtlich leer.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/tech/07-architectural-decisions.md (AD-2) und
 * features/ea/04-data-model.md, Abschnitt „Schema-Entscheidung V076".
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ea_invoice_preparations')) {
            return;
        }

        Schema::create('ea_invoice_preparations', function (Blueprint $table): void {
            $table->id();
            $table->string('brand', 16)->index();
            $table->string('invoice_number', 64);
            $table->integer('year');
            $table->integer('month');
            $table->integer('day');
            $table->bigInteger('amount_cents');
            $table->bigInteger('document_id')->nullable();
            $table->timestamp('paid_at')->nullable();
            $table->string('note', 2000)->nullable();
            $table->timestamps();

            $table->unique(['brand', 'invoice_number'], 'ea_invoice_preparations_brand_number_unique');
        });
    }

    public function down(): void
    {
        // Per Repository-Policy werden deployte Migrationen nicht zurückgerollt.
    }
};
