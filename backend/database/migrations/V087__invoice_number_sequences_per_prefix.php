<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V087 · getrennte Nummernkreise für Rechnung (P-) und Lieferschein (L-)
 * (Issue #266, Owner-Entscheidung 2026-12-01).
 *
 * Schema: neue Tabelle `invoice_number_sequences` mit `prefix` (string 8),
 * `year` und `current_value` (Default 0). Der zusammengesetzte Primärschlüssel
 * `(prefix, year)` ist der Zähler: P und L zählen ab jetzt unabhängig, ein
 * Lieferschein verbraucht keine steuerliche Rechnungsnummer.
 *
 * Backfill: keiner. Die alte Tabelle `invoice_sequences` (ein Zähler je Jahr)
 * bleibt unverändert bestehen; der neue Code liest sie nur noch, um beim ersten
 * Zugriff je Präfix und Jahr den Startwert aus der höchsten bereits vergebenen
 * Nummer dieses Kreises abzuleiten (`MAX` des numerischen Anteils in
 * `invoice_snapshots`). Bestehende Nummern werden nicht umgeschrieben und nicht
 * neu vergeben.
 *
 * Rollback: `down()` bleibt nach Repository-Policy leer. Ein Code-Rollback
 * kann die alte Tabelle weiterverwenden: der neue Code hebt deren Jahreszähler
 * auf den höchsten vergebenen Wert, damit die alte Fassung keine Nummer
 * doppelt ausgibt.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/ecommerce/09-stripe-checkout-flow.md, Abschnitt
 * „Schema-Entscheidung V087". Migrationsfrontier / AD-2:
 * features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('invoice_number_sequences')) {
            return;
        }

        Schema::create('invoice_number_sequences', function (Blueprint $table): void {
            $table->string('prefix', 8);
            $table->integer('year');
            $table->integer('current_value')->default(0);

            $table->primary(['prefix', 'year']);
        });
    }

    public function down(): void
    {
        // Rollback wird nach Repository-Policy nicht ausgeführt.
    }
};
