<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V085 · gemeinsame Nummernkreise für Eigenbelege (#267, Owner-Entscheidung 2026-12-02).
 *
 * Schema: neue Tabelle `ea_number_sequences` mit `id`, `brand` (16, indexiert),
 * `circle` (16, z. B. `eb`), `year`, `current_value` (Default 0) und Timestamps.
 * UNIQUE `(brand, circle, year)`: ein Zähler je Marke, Kreis und Jahr. `eb` wird
 * von beiden Eigenbeleg-Arten geteilt; andere Kreise (z. B. `r`) können die
 * Tabelle später nutzen, ohne einen weiteren Zähler anzulegen.
 *
 * Backfill: keiner. Es wird keine Bestandsnummer umgeschrieben und kein
 * bestehender Zähler aus alten `EB-...`-Werten abgeleitet. Alte Formate
 * (`EB-<assetId>-<Jahr>`, `EB-<Jahr>-<Monat>-<ID>`) bleiben unverändert; die
 * neue Serie beginnt bei 1 und steht kollisionsfrei daneben.
 *
 * Rollback: `down()` bleibt nach Repository-Policy leer.
 *
 * Schema-/Backfill-/Rollback-Entscheidung: features/ea/04-data-model.md,
 * Abschnitt „Schema-Entscheidung V085". Migrationsfrontier / AD-2:
 * features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('ea_number_sequences')) {
            return;
        }

        Schema::create('ea_number_sequences', function (Blueprint $table): void {
            $table->id();
            $table->string('brand', 16)->index();
            $table->string('circle', 16);
            $table->integer('year');
            $table->integer('current_value')->default(0);
            $table->timestamps();

            $table->unique(['brand', 'circle', 'year'], 'ea_number_sequences_brand_circle_year_unique');
        });
    }

    public function down(): void
    {
        // Rollback wird nach Repository-Policy nicht ausgeführt.
    }
};
