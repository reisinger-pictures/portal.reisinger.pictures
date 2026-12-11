<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V106 · Board-Projekt-Verknüpfung an Bestellungen (PB-15, Issue #420).
 *
 * Warum Schema unvermeidbar ist: eine Bestellung (`orders`) muss dauerhaft
 * auf ihr kaufmännisches Board-Projekt (`workflow_items` mit
 * `project_status`) zeigen können. Die vorhandenen Tabellen tragen das
 * nicht: `orders` hat keine Workflow-Referenz, und eine Verknüpfung über
 * Kundenname, E-Mail oder Betrag wäre geraten und würde bei Umbenennung
 * oder Gleichstand still falsch zeigen. Die EA-Projektbindung
 * (`ea_entries.ea_project_id` → `ea_projects`) ist eine andere Domäne
 * (Buchhaltungs-Projektstamm) und bleibt bewusst unberührt.
 *
 * Schema: additive nullable Spalte `orders.workflow_project_id`
 * (UUID-FK auf `workflow_items`, `nullOnDelete`) samt Index
 * `orders_workflow_project_id_index`. Hartes Löschen eines Board-Projekts
 * löst die Verknüpfung auf; ein weich gelöschtes (Papierkorb-)Projekt
 * lässt die Spalte stehen, erscheint aber in keiner Auswahlliste mehr.
 * Das Gast-/Kundenbestellungs-Resource lädt die Relation nicht und bleibt
 * daher unverändert (die Felder erscheinen nur in Management-Antworten).
 *
 * Backfill: keiner. Bestandsbestellungen bleiben unverknüpft (`NULL`);
 * eine nachträgliche Zuordnung nach Namen wäre eine Vermutung.
 *
 * Rollback: `down()` ist nach Repository-Policy absichtlich leer.
 *
 * Schema-/Backfill-/Rollback-Entscheidung:
 * features/b2b/11-kanban-board.md, §10. Migrationsfrontier:
 * features/tech/07-architectural-decisions.md (AD-2).
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('orders') || Schema::hasColumn('orders', 'workflow_project_id')) {
            return;
        }

        Schema::table('orders', function (Blueprint $table): void {
            $table->foreignUuid('workflow_project_id')
                ->nullable()
                ->constrained('workflow_items')
                ->nullOnDelete();
            $table->index('workflow_project_id', 'orders_workflow_project_id_index');
        });
    }

    public function down(): void
    {
        // Per Repository-Policy werden deployte Migrationen nicht zurückgerollt.
    }
};
