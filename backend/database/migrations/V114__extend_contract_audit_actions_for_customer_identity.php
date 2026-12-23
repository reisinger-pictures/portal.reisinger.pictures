<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V114 · Audit actions for saving a verified identity document on a CRM
 * customer (Issue #522).
 *
 * Schema: `contract_audit_logs.action` gains `customer_saved` and
 * `customer_identity_linked`. The rows keep the contract/signer reference and
 * put the customer/document ids in `details`. Existing action values stay
 * valid (union, never narrowing); nothing else changes.
 *
 * Backfill: none. Existing rows and documents are untouched.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    private const AUDIT_CONSTRAINT = 'contract_audit_logs_action_check';

    private const ACTIONS = [
        'customer_saved',
        'customer_identity_linked',
    ];

    public function up(): void
    {
        if (! Schema::hasTable('contract_audit_logs')) {
            return;
        }

        $this->extendActionConstraint();
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }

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

        $actions = array_values(array_unique(array_merge(
            ['opened', 'heartbeat', 'signed', 'modified', 'page_exit'],
            $existing,
            self::ACTIONS,
        )));
        $values = implode(', ', array_map(static fn (string $action): string => "'".$action."'", $actions));

        if ($driver === 'pgsql') {
            DB::statement('ALTER TABLE contract_audit_logs DROP CONSTRAINT IF EXISTS '.self::AUDIT_CONSTRAINT);
            DB::statement('ALTER TABLE contract_audit_logs ALTER COLUMN action TYPE VARCHAR(255)');
            DB::statement('ALTER TABLE contract_audit_logs ADD CONSTRAINT '.self::AUDIT_CONSTRAINT.' CHECK (action IN ('.$values.'))');

            return;
        }

        if ($driver === 'sqlite') {
            Schema::table('contract_audit_logs', fn (Blueprint $table) => $table->enum('action', $actions)->change());

            return;
        }

        DB::statement("ALTER TABLE contract_audit_logs MODIFY COLUMN action ENUM({$values}) NOT NULL");
    }
};
