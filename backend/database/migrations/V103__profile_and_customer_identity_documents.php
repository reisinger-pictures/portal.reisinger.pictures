<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V103 · Identity documents on profiles/customers and their explicit takeover
 * into the contract sign flow (Issue #351).
 *
 * Schema:
 * - `customers.identity_document_path|_sha256|_uploaded_at`: an encrypted
 *   document on the private `local` disk. Model profiles keep their existing
 *   `model_profiles.age_proof_path`; no second document store for models.
 * - `contracts.identity_document_source_customer_id`: the staff-chosen
 *   customer/profile whose document may be taken over. The signer's own
 *   verified upload remains the default and the fallback.
 * - `contract_identity_documents.source|source_customer_id`: provenance so a
 *   taken-over verification is distinguishable from a signer upload.
 *
 * Backfill: none. Existing customers have no document and no contract has a
 * source; nothing changes for them. Paths are never exposed by API responses.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('customers')) {
            Schema::table('customers', function (Blueprint $table): void {
                if (! Schema::hasColumn('customers', 'identity_document_path')) {
                    $table->string('identity_document_path', 512)->nullable();
                }
                if (! Schema::hasColumn('customers', 'identity_document_sha256')) {
                    $table->string('identity_document_sha256', 64)->nullable();
                }
                if (! Schema::hasColumn('customers', 'identity_document_uploaded_at')) {
                    $table->timestamp('identity_document_uploaded_at', 6)->nullable();
                }
            });
        }

        if (Schema::hasTable('contracts') && ! Schema::hasColumn('contracts', 'identity_document_source_customer_id')) {
            Schema::table('contracts', function (Blueprint $table): void {
                $table->foreignUuid('identity_document_source_customer_id')
                    ->nullable()
                    ->constrained('customers')
                    ->nullOnDelete();
            });
        }

        if (Schema::hasTable('contract_identity_documents')) {
            Schema::table('contract_identity_documents', function (Blueprint $table): void {
                if (! Schema::hasColumn('contract_identity_documents', 'source')) {
                    $table->string('source', 32)->default('signer_upload');
                }
                if (! Schema::hasColumn('contract_identity_documents', 'source_customer_id')) {
                    $table->foreignUuid('source_customer_id')
                        ->nullable()
                        ->constrained('customers')
                        ->nullOnDelete();
                }
            });
        }
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }
};
