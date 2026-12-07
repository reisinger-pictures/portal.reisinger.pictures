<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V097 · Persisted action drafts for concrete business actions (D-140/#335).
 *
 * A draft is a brand-scoped pre-filled payload for one real portal action —
 * quote, invite, gallery mail, collective invoice or contract close. It is not
 * a generic email and it has no send path: a human opens the confirmation URL
 * and executes the business action in its own UI.
 *
 * Schema: one new table only. No backfill — drafts are created by the running
 * application. Rollback: `down()` is empty; deployed migrations are not rolled
 * back.
 */
return new class extends Migration
{
    private const TABLE = 'action_drafts';

    private const LIST_INDEX = 'action_drafts_brand_action_status_index';

    private const CREATOR_INDEX = 'action_drafts_created_by_index';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            Schema::create(self::TABLE, function (Blueprint $table): void {
                $table->uuid('id')->primary();
                $table->string('brand');
                $table->string('action');
                $table->json('payload');
                $table->string('status')->default('draft');
                $table->string('summary')->nullable();
                $table->foreignUuid('created_by')->constrained('users')->cascadeOnDelete();
                $table->foreignUuid('sent_by')->nullable()->constrained('users')->nullOnDelete();
                $table->timestamp('sent_at')->nullable();
                $table->timestamps();
                $table->index(['brand', 'action', 'status'], self::LIST_INDEX);
                $table->index('created_by', self::CREATOR_INDEX);
            });

            return;
        }

        // Guards for an earlier, partially applied run.
        if (! Schema::hasColumn(self::TABLE, 'summary')) {
            Schema::table(self::TABLE, static function (Blueprint $table): void {
                $table->string('summary')->nullable();
            });
        }
        if (! Schema::hasColumn(self::TABLE, 'sent_by')) {
            Schema::table(self::TABLE, static function (Blueprint $table): void {
                $table->foreignUuid('sent_by')->nullable()->constrained('users')->nullOnDelete();
            });
        }
        if (! Schema::hasColumn(self::TABLE, 'sent_at')) {
            Schema::table(self::TABLE, static function (Blueprint $table): void {
                $table->timestamp('sent_at')->nullable();
            });
        }
        if (! Schema::hasIndex(self::TABLE, self::LIST_INDEX)) {
            Schema::table(self::TABLE, static function (Blueprint $table): void {
                $table->index(['brand', 'action', 'status'], self::LIST_INDEX);
            });
        }
        if (! Schema::hasIndex(self::TABLE, self::CREATOR_INDEX)) {
            Schema::table(self::TABLE, static function (Blueprint $table): void {
                $table->index('created_by', self::CREATOR_INDEX);
            });
        }
    }

    public function down(): void
    {
        // Deployed migrations are never rolled back.
    }
};
