<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * EA Rechnung · gespeicherte OCR-Analyse je Beleg (Portal #183).
 *
 * OCR war bisher beratend und flüchtig: die Hinweise lebten nur im Browser,
 * ein Reload verlor sie. Diese Tabelle hält genau eine Analyse je Beleg und
 * Brand, damit Fehler und Hinweise vom ersten Anlegen an sichtbar bleiben und
 * eine erneute Prüfung dieselbe Zeile fortschreibt statt eine zweite anzulegen.
 *
 * Schema: `ea_document_ocr_analyses` mit Brand, Beleg-Fremdschlüssel
 * (`cascadeOnDelete`), optionalem Auslöser (`draft_kind`), Status
 * (`ok|deviation|unclear|unsupported`), typisiertem Grund (`reason_code`,
 * deutscher `reason`), erkanntem Text, externer Belegnummer (nur Hinweis — die
 * eigene `receipt_no` bleibt die einzige Zuordnung), Datum und Betrag in
 * ganzen Cent, den Erwartungswerten des Entwurfs, den Kandidaten als JSON und
 * `checked_at`. Unique über `(brand, ea_document_id)`.
 *
 * Backfill: keiner. Bestehende Belege haben keine Analyse; `GET` liefert für
 * sie `ocr: null`, bis eine Prüfung läuft.
 *
 * Rollback: `down()` ist nach Repository-Policy absichtlich leer.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/tech/07-architectural-decisions.md (AD-2) und
 * features/ea/04-data-model.md, Abschnitt „Schema-Entscheidung V078".
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ea_document_ocr_analyses')) {
            return;
        }

        Schema::create('ea_document_ocr_analyses', function (Blueprint $table): void {
            $table->id();
            $table->string('brand', 16)->index();
            $table->foreignId('ea_document_id')->constrained('ea_documents')->cascadeOnDelete();
            $table->string('draft_kind', 32)->nullable();
            $table->string('status', 24);
            $table->string('reason_code', 24)->nullable();
            $table->string('reason', 500)->nullable();
            $table->text('text')->nullable();
            $table->string('external_receipt_no', 64)->nullable();
            $table->date('document_date')->nullable();
            $table->bigInteger('amount_cents')->nullable();
            $table->bigInteger('expected_amount_cents')->nullable();
            $table->date('expected_date')->nullable();
            $table->json('candidates')->nullable();
            $table->timestamp('checked_at')->nullable();
            $table->timestamps();

            $table->unique(['brand', 'ea_document_id'], 'ea_document_ocr_analyses_brand_document_unique');
        });
    }

    public function down(): void
    {
        // Per Repository-Policy werden deployte Migrationen nicht zurückgerollt.
    }
};
