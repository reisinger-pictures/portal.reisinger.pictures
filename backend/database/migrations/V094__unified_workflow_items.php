<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V094 · Vereinheitlichte Workflow-Einträge (Issue #322, WF-1).
 *
 * Eine Entität `workflow_items` trägt zwei optionale Status-Tracks:
 * `project_status` (Kommerzielles) und `photo_status` (Bildbearbeitung).
 * Ein Eintrag kann nur einen, beide oder — vor dem ersten Status — keinen
 * Track gesetzt haben. Die Board-Views filtern jeweils auf einen Track.
 *
 * `workflow_events` protokolliert Statuswechsel pro Track. Es gibt bewusst
 * keine FK auf `workflow_items`: Ereignisse überleben das harte Löschen eines
 * Eintrags, genau wie die alten `workflow_logs`.
 *
 * Schema: rein additiv. `projects`, `photo_jobs` und `workflow_logs` bleiben
 * physisch unangetastet; es gibt keinen Backfill und keine Unique-Constraints.
 * `brand` ist nullable für Legacy-/Super-Admin-Kontexte. Geld ist ganzzahlig
 * in Cent (`price_cents`).
 *
 * Rollback: `down()` ist leer, deployte Migrationen werden nicht zurückgerollt.
 * Die Übernahme der Altdaten in die neue Entität ist Gegenstand von #323.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('workflow_items')) {
            Schema::create('workflow_items', function (Blueprint $table): void {
                $table->uuid('id')->primary();
                $table->string('brand', 4)->nullable()->index();
                $table->foreignUuid('owner_id')->constrained('users');
                $table->foreignUuid('assignee_id')->nullable()->constrained('users')->nullOnDelete();

                $table->string('project_status')->nullable();
                $table->string('photo_status')->nullable();
                $table->unsignedInteger('position')->default(0);

                $table->string('client_name')->nullable();
                $table->string('email')->nullable();
                $table->string('phone')->nullable();
                $table->string('package')->nullable();
                $table->integer('price_cents')->nullable();
                $table->string('payment_status')->nullable();

                $table->string('title')->nullable();
                $table->string('lightroom_catalog')->nullable();
                $table->unsignedInteger('total_count')->default(0);
                $table->unsignedInteger('selected_count')->default(0);
                $table->foreignUuid('target_gallery_id')->nullable()->constrained('galleries')->nullOnDelete();

                $table->text('notes')->nullable();
                $table->timestamps();

                $table->index(['brand', 'project_status', 'position']);
                $table->index(['brand', 'photo_status', 'position']);
                $table->index(['owner_id', 'project_status', 'position']);
                $table->index(['owner_id', 'photo_status', 'position']);
                $table->index('assignee_id');
            });
        }

        if (! Schema::hasTable('workflow_events')) {
            Schema::create('workflow_events', function (Blueprint $table): void {
                $table->id();
                $table->string('track')->index();
                $table->uuid('item_id');
                $table->string('from_status')->nullable();
                $table->string('to_status')->nullable();
                $table->foreignUuid('user_id')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamps();

                $table->index(['item_id', 'track', 'id']);
            });
        }
    }

    public function down(): void
    {
        // Deployte Migrationen werden nicht zurückgerollt (Repository-Policy).
    }
};
