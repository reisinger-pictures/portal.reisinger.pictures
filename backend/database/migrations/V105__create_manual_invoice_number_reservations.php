<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V105 · Reservierung gedruckter manueller Rechnungsnummern (RE-10).
 *
 * Warum Schema unvermeidbar ist: die Reservierung ist dauerhafter,
 * fiskalischer Zustand (sie überlebt Cache-Flush und Prozess-Neustart)
 * und muss je Marke eindeutig sein. Die vorhandenen Tabellen tragen das
 * nicht:
 * - `ea_number_sequences` kennt nur den Zählerstand — keinen
 *   Payload-Fingerabdruck (ein identischer Retry ist von einer fremden
 *   Anfrage mit derselben Nummer nicht zu unterscheiden), keine
 *   freien Nummern außerhalb des `R-`-Formats und keine Marke/Nummer
 *   als eigenen Datensatz.
 * - `invoice_snapshots` hat als Primärschlüssel die globale
 *   `invoice_number` (markenübergreifend) und gehört zum
 *   Bestell-/Checkout-Beleg; ein manueller Vorgang dort würde
 *   Statistiken und globale Nummernidentität verfälschen und die
 *   Marken-Isolation (gleiche Nummer je Marke) brechen.
 * - `ea_invoice_preparations` ist die Abschlussvorbereitung; eine
 *   Zeile dort würde als unvergessene, noch unbezahlte Rechnung
 *   zählen und beim Abschluss erneut eine Nummer erhalten.
 * Deshalb eine eigene, schmale Ledger-Tabelle.
 *
 * Schema: neue Tabelle `manual_invoice_number_reservations` mit `id`,
 * `brand` (16, indexiert), `invoice_number` (64), `payload_hash` (64,
 * SHA-256 der kanonisierten Anfrage), `amount_cents` (ganze Cent),
 * `invoice_date` (Rechnungsdatum) und Timestamps (`created_at` =
 * Reservierungs-/Ausstellungszeitpunkt). UNIQUE
 * `(brand, invoice_number)`: eine gedruckte Nummer gehört je Marke
 * genau einem Vorgang. Kein Soft-Delete — eine vergebene Nummer wird
 * nie wieder frei.
 *
 * Backfill: keiner. Bisher auf Papier gedruckte Nummern sind nicht
 * rekonstruierbar und bleiben unverändert; ab V105 reserviert jede
 * Erzeugung ihre Nummer atomar in derselben Transaktion wie das PDF.
 *
 * Rollback: `down()` ist nach Repository-Policy absichtlich leer.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/ecommerce/05-manual-invoices.md, Abschnitt 8. Migrationsfrontier:
 * features/tech/07-architectural-decisions.md (AD-2).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('manual_invoice_number_reservations')) {
            return;
        }

        Schema::create('manual_invoice_number_reservations', function (Blueprint $table): void {
            $table->id();
            $table->string('brand', 16)->index();
            $table->string('invoice_number', 64);
            $table->string('payload_hash', 64);
            $table->bigInteger('amount_cents');
            $table->date('invoice_date');
            $table->timestamps();

            $table->unique(['brand', 'invoice_number'], 'manual_invoice_number_reservations_brand_number_unique');
        });
    }

    public function down(): void
    {
        // Per Repository-Policy werden deployte Migrationen nicht zurückgerollt.
    }
};
