<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V101 · Verified identity documents for contract signers (Issue #344).
 *
 * Schema: one new table. The document image is never stored in the database;
 * `storage_path` names an encrypted file on the private `local` disk and is
 * bound to (brand, document id) by BoundFileEncryption. Only verification
 * metadata is persisted — no birthdate, no raw OCR text, no image bytes.
 *
 * Backfill: none. Existing signers have no document and remain unaffected;
 * the sign gate only applies when contracts.identity_document_required is on.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    private const TABLE = 'contract_identity_documents';

    private const LOOKUP_INDEX = 'contract_identity_documents_signer_checked_index';

    public function up(): void
    {
        if (Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::create(self::TABLE, function (Blueprint $table): void {
            $table->id();
            $table->string('brand', 16)->index();
            $table->foreignUuid('contract_id')->constrained('contracts')->cascadeOnDelete();
            $table->foreignUuid('contract_signer_id')->constrained('contract_signers')->cascadeOnDelete();
            $table->string('storage_path', 512);
            $table->string('mime_type', 64);
            $table->bigInteger('size_bytes');
            $table->string('sha256', 64);
            $table->string('status', 16);
            $table->string('reason', 32)->nullable();
            $table->boolean('name_matches');
            $table->boolean('birthdate_valid');
            $table->boolean('age_ok');
            $table->timestamp('checked_at', 6)->nullable();
            $table->timestamps();
            $table->index(['brand', 'contract_signer_id', 'checked_at'], self::LOOKUP_INDEX);
        });
    }

    public function down(): void
    {
        // Deployed migrations are not rolled back.
    }
};
