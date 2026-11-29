<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * EA Rechnung · D-123 (#92): Ein Beleg-Upload wird nicht mehr über seinen
 * SHA-256 unterdrückt. Dasselbe PDF darf mehrfach importiert werden (eine
 * Rechnung, mehrere Buchungszeilen); jeder Upload erzeugt ein eigenes
 * Dokument mit eigenem Speicherpfad.
 *
 * Schema: entfernt den Unique-Index `(brand, sha256)` von `ea_documents`. Er
 * entstand in V062 an der damals `eur_documents` genannten Tabelle; V075 hat
 * die Tabelle umbenannt und die Index-Namen bewusst historisch gelassen.
 * `sha256` bleibt als Inhalts-Fingerabdruck erhalten, ist aber kein
 * Eindeutigkeitsschlüssel mehr.
 *
 * Backfill: keiner. Keine Zeile wird geändert, umbenannt oder gelöscht; die
 * Dateien bestehender Belege bleiben unter ihrem gespeicherten Pfad lesbar.
 *
 * Rollback: `down()` ist nach Repository-Policy leer.
 */
return new class extends Migration
{
    private const INDEX = 'eur_documents_brand_sha256_unique';

    public function up(): void
    {
        if (! Schema::hasTable('ea_documents') || ! Schema::hasIndex('ea_documents', self::INDEX)) {
            return;
        }

        Schema::table('ea_documents', function (Blueprint $table): void {
            $table->dropUnique(self::INDEX);
        });
    }

    public function down(): void
    {
        // Migrationen werden nicht zurückgerollt; ein erneuter Unique-Index
        // würde bestehende Mehrfach-Uploads ungültig machen.
    }
};
