<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V113 · Fixed party kinds and the CRM customer behind a contract party
 * (issue #508).
 *
 * The free role concept leaves the user surface: the contract creator is the
 * photographer party, every other party is a customer. `party_kind`
 * (`photographer|customer`) stores that fact explicitly; `customer_id` links a
 * party that was created from a CRM customer and is null for join parties.
 * `nullOnDelete` keeps the party when its customer record is deleted.
 *
 * Both columns are nullable and nothing is backfilled. Existing rows keep
 * their stored `roles` values untouched and readable;
 * `ContractSigner::partyKind()` derives the kind for legacy rows from those
 * roles (studio synonyms → photographer, everything else → customer). The
 * `(contract_id, party_kind)` index serves the per-contract party queries; the
 * plain `customer_id` index covers the foreign-key column, which PostgreSQL
 * (the production engine) does not index automatically and `nullOnDelete`
 * would otherwise scan.
 *
 * Schema decision: two additive nullable columns plus two indexes, no data
 * change, no rewrite of legacy role values. Rollback: `down()` is empty per
 * the backend migration policy.
 */
return new class extends Migration
{
    private const TABLE = 'contract_signers';

    private const PARTY_INDEX = 'contract_signers_contract_id_party_kind_index';

    private const CUSTOMER_INDEX = 'contract_signers_customer_id_index';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::table(self::TABLE, function (Blueprint $table): void {
            if (! Schema::hasColumn(self::TABLE, 'party_kind')) {
                $table->string('party_kind', 16)->nullable()->after('roles');
            }

            if (! Schema::hasColumn(self::TABLE, 'customer_id')) {
                $table->foreignUuid('customer_id')
                    ->nullable()
                    ->after('party_kind')
                    ->constrained('customers')
                    ->nullOnDelete();
            }
        });

        if (! Schema::hasIndex(self::TABLE, self::PARTY_INDEX)) {
            Schema::table(self::TABLE, function (Blueprint $table): void {
                $table->index(['contract_id', 'party_kind'], self::PARTY_INDEX);
            });
        }

        if (! Schema::hasIndex(self::TABLE, self::CUSTOMER_INDEX)) {
            Schema::table(self::TABLE, function (Blueprint $table): void {
                $table->index('customer_id', self::CUSTOMER_INDEX);
            });
        }
    }

    public function down(): void
    {
        // Intentionally empty per backend migration policy.
    }
};
