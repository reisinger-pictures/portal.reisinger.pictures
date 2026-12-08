<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V102 · Identity-document invalidation, resign deadline and invoice marker (Issue #345).
 *
 * Schema: `contracts.resign_deadline_at` and `contracts.invoiced_at` are
 * nullable microsecond timestamps; `contract_identity_documents` gains
 * `invalidated_at`, `invalidated_by` (users FK, null on delete) and
 * `invalidated_reason`; `contract_audit_logs` gains a nullable `details` JSON
 * column and the two new action values `identity_invalidated` and
 * `resign_deadline_restarted`. All additions are guarded by hasTable/hasColumn.
 *
 * Backfill: none. In particular, already-closed contracts do not receive an
 * `invoiced_at` value here. A legacy contract that is reopened gets its marker
 * derived from its existing invoice snapshot at that moment, before any new
 * invoice can be created. See features/ecommerce/10-digital-contracts.md.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    private const AUDIT_CONSTRAINT = 'contract_audit_logs_action_check';

    private const ACTIONS = ['opened', 'heartbeat', 'signed', 'modified', 'page_exit', 'identity_invalidated', 'resign_deadline_restarted'];

    public function up(): void
    {
        if (! Schema::hasTable('contracts')) {
            return;
        }

        Schema::table('contracts', function (Blueprint $table): void {
            if (! Schema::hasColumn('contracts', 'resign_deadline_at')) {
                $table->timestamp('resign_deadline_at', 6)->nullable();
            }
            if (! Schema::hasColumn('contracts', 'invoiced_at')) {
                $table->timestamp('invoiced_at', 6)->nullable();
            }
        });

        if (Schema::hasTable('contract_identity_documents')) {
            Schema::table('contract_identity_documents', function (Blueprint $table): void {
                if (! Schema::hasColumn('contract_identity_documents', 'invalidated_at')) {
                    $table->timestamp('invalidated_at', 6)->nullable();
                }
                if (! Schema::hasColumn('contract_identity_documents', 'invalidated_by')) {
                    $table->foreignUuid('invalidated_by')->nullable()->constrained('users')->nullOnDelete();
                }
                if (! Schema::hasColumn('contract_identity_documents', 'invalidated_reason')) {
                    $table->string('invalidated_reason', 64)->nullable();
                }
            });
        }

        if (! Schema::hasTable('contract_audit_logs')) {
            return;
        }

        Schema::table('contract_audit_logs', function (Blueprint $table): void {
            if (! Schema::hasColumn('contract_audit_logs', 'details')) {
                $table->json('details')->nullable();
            }
        });

        $this->extendActionConstraint();
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }

    /**
     * Widen, never narrow: any action value already present in the constraint
     * stays valid. This matters on a tree where another additive V102 has
     * already widened the same constraint; the union keeps both contracts
     * usable without deleting historical values.
     */
    private function extendActionConstraint(): void
    {
        $driver = DB::connection()->getDriverName();
        $existing = [];

        if ($driver === 'pgsql') {
            $constraint = DB::selectOne(
                "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = ? AND conrelid = 'contract_audit_logs'::regclass",
                [self::AUDIT_CONSTRAINT],
            );
            $definition = $constraint->definition ?? '';
        } elseif (in_array($driver, ['mysql', 'mariadb'], true)) {
            $column = DB::selectOne("SHOW COLUMNS FROM contract_audit_logs WHERE Field = 'action'");
            $definition = $column->Type ?? '';
        } else {
            $table = DB::selectOne("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'contract_audit_logs'");
            $definition = $table->sql ?? '';
        }

        if (preg_match_all("/'([a-z_]+)'/", (string) $definition, $matches) > 0) {
            $existing = $matches[1];
        }

        $actions = array_values(array_unique(array_merge(
            ['opened', 'heartbeat', 'signed', 'modified', 'page_exit'],
            $existing,
            self::ACTIONS,
        )));

        $allPresent = true;
        foreach (self::ACTIONS as $action) {
            if (! in_array($action, $existing, true)) {
                $allPresent = false;
                break;
            }
        }
        if ($allPresent) {
            return;
        }

        $values = implode(', ', array_map(static fn (string $action): string => "'".$action."'", $actions));

        if ($driver === 'pgsql') {
            DB::statement('ALTER TABLE contract_audit_logs DROP CONSTRAINT IF EXISTS '.self::AUDIT_CONSTRAINT);
            DB::statement('ALTER TABLE contract_audit_logs ALTER COLUMN action TYPE VARCHAR(255)');
            DB::statement('ALTER TABLE contract_audit_logs ADD CONSTRAINT '.self::AUDIT_CONSTRAINT.' CHECK (action IN ('.$values.'))');

            return;
        }

        if ($driver === 'sqlite') {
            // SQLite stores the enum as a check constraint; change() rebuilds
            // the table with the complete union of action values.
            Schema::table('contract_audit_logs', fn (Blueprint $table) => $table->enum('action', $actions)->change());

            return;
        }

        DB::statement("ALTER TABLE contract_audit_logs MODIFY COLUMN action ENUM({$values}) NOT NULL");
    }
};
