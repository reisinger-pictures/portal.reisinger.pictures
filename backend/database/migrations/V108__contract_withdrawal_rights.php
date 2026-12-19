<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V108 · Austrian FAGG consumer withdrawal support.
 *
 * Schema (all additive, guarded by hasTable/hasColumn/hasIndex):
 *  - `contracts`: legal classification, exclusion basis, per-brand contract
 *    number, and the frozen withdrawal instruction/model form with its
 *    first-delivery summary timestamp.
 *  - `contract_signers.withdrawal_instruction_delivered_at`: the authoritative
 *    per-signer delivery proof; the period is calculated from this column.
 *  - `contract_number_sequences`: per (brand, year) allocator state.
 *  - `contract_withdrawal_requests`: one electronic withdrawal per signer.
 *  - `contract_audit_logs.action`: widened by `withdrawal_requested` and
 *    `withdrawal_processed`; existing values stay valid.
 *
 * Backfill: none. Existing contracts keep a null classification and are
 * resolved on read (`ContractLegalClassification::resolve()`); no instruction
 * is frozen, no delivery proof is invented and no withdrawal period is
 * invented for signatures already given.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    private const AUDIT_CONSTRAINT = 'contract_audit_logs_action_check';

    private const ACTIONS = [
        'opened',
        'heartbeat',
        'signed',
        'modified',
        'page_exit',
        'identity_invalidated',
        'resign_deadline_restarted',
        'withdrawal_requested',
        'withdrawal_processed',
    ];

    public function up(): void
    {
        $this->extendContracts();
        $this->extendSigners();
        $this->createSequences();
        $this->createWithdrawalRequests();

        if (Schema::hasTable('contract_audit_logs')) {
            $this->extendActionConstraint();
        }
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }

    private function extendContracts(): void
    {
        if (! Schema::hasTable('contracts')) {
            return;
        }

        Schema::table('contracts', function (Blueprint $table): void {
            if (! Schema::hasColumn('contracts', 'legal_classification')) {
                $table->string('legal_classification', 32)->nullable();
            }
            if (! Schema::hasColumn('contracts', 'withdrawal_exclusion_basis')) {
                $table->string('withdrawal_exclusion_basis', 64)->nullable();
            }
            if (! Schema::hasColumn('contracts', 'contract_number')) {
                $table->string('contract_number', 32)->nullable();
            }
            if (! Schema::hasColumn('contracts', 'withdrawal_instruction_version')) {
                $table->string('withdrawal_instruction_version', 32)->nullable();
            }
            if (! Schema::hasColumn('contracts', 'withdrawal_instruction_text')) {
                $table->longText('withdrawal_instruction_text')->nullable();
            }
            if (! Schema::hasColumn('contracts', 'withdrawal_instruction_delivered_at')) {
                $table->timestamp('withdrawal_instruction_delivered_at', 6)->nullable();
            }
            if (! Schema::hasColumn('contracts', 'withdrawal_model_form_text')) {
                $table->longText('withdrawal_model_form_text')->nullable();
            }
        });

        if (! Schema::hasIndex('contracts', 'contracts_brand_contract_number_unique')) {
            Schema::table('contracts', function (Blueprint $table): void {
                $table->unique(['brand', 'contract_number'], 'contracts_brand_contract_number_unique');
            });
        }
    }

    private function extendSigners(): void
    {
        if (! Schema::hasTable('contract_signers')) {
            return;
        }

        if (Schema::hasColumn('contract_signers', 'withdrawal_instruction_delivered_at')) {
            return;
        }

        Schema::table('contract_signers', function (Blueprint $table): void {
            $table->timestamp('withdrawal_instruction_delivered_at', 6)->nullable();
        });
    }

    private function createSequences(): void
    {
        if (Schema::hasTable('contract_number_sequences')) {
            return;
        }

        Schema::create('contract_number_sequences', function (Blueprint $table): void {
            $table->string('brand', 20);
            $table->smallInteger('year');
            $table->integer('current_value')->default(0);
            $table->timestamps();

            $table->primary(['brand', 'year']);
        });
    }

    private function createWithdrawalRequests(): void
    {
        if (Schema::hasTable('contract_withdrawal_requests')) {
            return;
        }

        Schema::create('contract_withdrawal_requests', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->string('brand', 20)->index();
            $table->uuid('contract_id');
            $table->uuid('contract_signer_id')->nullable();
            $table->string('channel', 16)->default('electronic');
            $table->string('consumer_name', 255);
            $table->string('consumer_email', 255);
            $table->string('contract_reference', 255);
            $table->longText('statement_text');
            $table->string('status', 16)->default('received');
            $table->timestamp('received_at', 6);
            $table->string('ip_address', 45)->nullable();
            $table->text('user_agent')->nullable();
            $table->bigInteger('refund_amount_cents')->nullable();
            $table->timestamp('refunded_at', 6)->nullable();
            $table->timestamp('settled_at', 6)->nullable();
            $table->text('internal_note')->nullable();
            $table->timestamp('confirmation_sent_at', 6)->nullable();
            $table->timestamp('confirmation_queued_at', 6)->nullable();
            $table->unsignedSmallInteger('confirmation_attempts')->default(0);
            $table->timestamps();

            $table->foreign('contract_id')->references('id')->on('contracts')->cascadeOnDelete();
            $table->foreign('contract_signer_id')->references('id')->on('contract_signers')->nullOnDelete();

            // Explicit short names: generated names exceed MariaDB's 64-char limit.
            $table->unique(['brand', 'contract_id', 'contract_signer_id'], 'cwr_brand_contract_signer_unique');
            $table->index(['brand', 'status', 'received_at'], 'cwr_brand_status_received_index');
            $table->index(['brand', 'contract_id'], 'cwr_brand_contract_index');
        });
    }

    /**
     * Widen, never narrow: any action value already present in the constraint
     * stays valid (same union approach as V102).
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
            Schema::table('contract_audit_logs', fn (Blueprint $table) => $table->enum('action', $actions)->change());

            return;
        }

        DB::statement("ALTER TABLE contract_audit_logs MODIFY COLUMN action ENUM({$values}) NOT NULL");
    }
};
