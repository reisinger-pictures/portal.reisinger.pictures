<?php

declare(strict_types=1);

use App\Models\Contract;
use App\Models\ContractSigner;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V117 · Signer-owned contract party details (Issue #505).
 *
 * Schema: add nullable company/address/UID fields to `contract_signers`. The
 * signer row becomes the single live source for the parties block; the contract
 * JSON snapshot freezes it on close.
 *
 * Backfill: copy non-empty fields from a same-brand linked CRM customer only
 * into empty signer fields. Then, for already-closed contracts only, write an
 * ordered `parties_snapshot` from those signer fields. For the first customer
 * party only, each non-empty legacy `billing_details` value wins once so old
 * closed PDFs retain their frozen appearance. Draft, active and cancelled
 * contracts are not snapshotted. Both updates are idempotent; no rows are
 * created or deleted.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    /** @var list<string> */
    private const PARTY_FIELDS = ['company', 'street', 'zip', 'city', 'country', 'uid'];

    public function up(): void
    {
        if (! Schema::hasTable('contract_signers')) {
            return;
        }

        Schema::table('contract_signers', static function (Blueprint $table): void {
            if (! Schema::hasColumn('contract_signers', 'company')) {
                $table->string('company', 255)->nullable();
            }
            if (! Schema::hasColumn('contract_signers', 'street')) {
                $table->string('street', 255)->nullable();
            }
            if (! Schema::hasColumn('contract_signers', 'zip')) {
                $table->string('zip', 20)->nullable();
            }
            if (! Schema::hasColumn('contract_signers', 'city')) {
                $table->string('city', 255)->nullable();
            }
            if (! Schema::hasColumn('contract_signers', 'country')) {
                $table->string('country', 255)->nullable();
            }
            if (! Schema::hasColumn('contract_signers', 'uid')) {
                $table->string('uid', 50)->nullable();
            }
        });

        if (Schema::hasTable('customers') && Schema::hasTable('contracts')) {
            $this->backfillSignerFieldsFromSameBrandCustomers();
            if (Schema::hasColumn('contracts', 'parties_snapshot')) {
                $this->backfillClosedContractSnapshots();
            }
        }
    }

    public function down(): void
    {
        // Deployed migrations are never rolled back.
    }

    private function backfillSignerFieldsFromSameBrandCustomers(): void
    {
        foreach (self::PARTY_FIELDS as $field) {
            // Correlated scalar subqueries and TRIM/NULLIF are supported by the
            // production PostgreSQL engine and the SQLite/MariaDB migration
            // test engines. No cross-brand customer row can satisfy the join.
            $customerValue = "(SELECT NULLIF(TRIM(customers.{$field}), '') "
                .'FROM customers INNER JOIN contracts ON contracts.id = contract_signers.contract_id '
                .'WHERE customers.id = contract_signers.customer_id '
                .'AND customers.brand = contracts.brand)';

            DB::statement(
                "UPDATE contract_signers SET {$field} = {$customerValue} "
                ."WHERE customer_id IS NOT NULL AND ({$field} IS NULL OR TRIM({$field}) = '') "
                .'AND EXISTS (SELECT 1 FROM customers INNER JOIN contracts '
                .'ON contracts.id = contract_signers.contract_id '
                .'WHERE customers.id = contract_signers.customer_id '
                .'AND customers.brand = contracts.brand)',
            );
        }
    }

    private function backfillClosedContractSnapshots(): void
    {
        Contract::query()
            ->where('status', 'closed')
            ->whereNull('parties_snapshot')
            ->with(['signers' => static function ($query): void {
                $query->orderBy('created_at')->orderBy('id');
            }])
            ->orderBy('id')
            ->chunkById(100, function ($contracts): void {
                foreach ($contracts as $contract) {
                    $ordered = $contract->signers
                        ->sortBy(static fn (ContractSigner $signer): string => ($signer->created_at?->format('Y-m-d H:i:s.u') ?? '')
                            .'|'.$signer->getKey())
                        ->values();
                    if ($ordered->isEmpty()) {
                        continue;
                    }

                    $photographers = $ordered->filter(
                        static fn (ContractSigner $signer): bool => $signer->partyKind() === ContractSigner::PARTY_PHOTOGRAPHER,
                    );
                    $customers = $ordered->filter(
                        static fn (ContractSigner $signer): bool => $signer->partyKind() === ContractSigner::PARTY_CUSTOMER,
                    );
                    $firstCustomerId = $customers->first()?->getKey();
                    $legacyBilling = is_array($contract->billing_details) ? $contract->billing_details : [];
                    $parties = [];

                    foreach ($photographers->concat($customers) as $signer) {
                        $party = [
                            'signer_id' => (string) $signer->getKey(),
                            'kind' => $signer->partyKind(),
                            'name' => (string) $signer->name,
                        ];

                        if ($signer->partyKind() === ContractSigner::PARTY_CUSTOMER) {
                            foreach (self::PARTY_FIELDS as $field) {
                                $value = $signer->getAttribute($field);
                                if ($signer->getKey() === $firstCustomerId
                                    && isset($legacyBilling[$field])
                                    && trim((string) $legacyBilling[$field]) !== '') {
                                    $value = $legacyBilling[$field];
                                }
                                if ($value !== null && trim((string) $value) !== '') {
                                    $party[$field] = $value;
                                }
                            }

                            if ($signer->getKey() === $firstCustomerId
                                && isset($legacyBilling['name'])
                                && trim((string) $legacyBilling['name']) !== '') {
                                $party['name'] = $legacyBilling['name'];
                            }
                        }

                        $parties[] = $party;
                    }

                    if ($parties !== []) {
                        DB::table('contracts')
                            ->where('id', $contract->getKey())
                            ->whereNull('parties_snapshot')
                            ->update(['parties_snapshot' => json_encode($parties, JSON_THROW_ON_ERROR)]);
                    }
                }
            }, 'id');
    }
};
