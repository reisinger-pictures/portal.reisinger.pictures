<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V111 · One-time magic-link entry tokens (issue #487).
 *
 * A magic link is an entry token, not a session: the browser exchanges it
 * once for an opaque `rp_session` (#486) through the two-step
 * validate/consume flow. At rest only the SHA-256 of the token is stored, so
 * a database leak yields no usable credential.
 *
 * Schema decision, documented up front as required by backend/AGENTS.md:
 * - `id`       uuid surrogate primary key; rows are looked up by token hash.
 * - `token_hash` char(64), UNIQUE: hex SHA-256 of the mailed token. The
 *              plaintext never touches the database.
 * - `claim_key` varchar(64), nullable, UNIQUE: `hash(email|purpose)` while the
 *              token is live. Cleared to NULL on consumption, so a used row
 *              never blocks the next issuance (PostgreSQL allows many NULLs).
 * - `purpose`  varchar(32): `activation` today, `login` later.
 * - `email` / `brand`: target address and the host brand that issued the
 *              link. Both nullable; a NULL brand never matches a host.
 * - `payload`  nullable JSON for purpose-specific data.
 * - `expires_at`: hard expiry, compared by validate and consume.
 * - `consumed_at`: set exactly once by the consume claim.
 * - `consumed_by_session_hash`: `id_hash` of the browser session created by
 *              the consume, for audit. Nullable until that session exists.
 * - timestamps created_at/updated_at.
 *
 * Indexes: `token_hash` and `claim_key` are the two lookup keys and carry
 * their UNIQUE indexes; `expires_at` is indexed for expiry cleanup.
 *
 * Backfill: none. The old `password_reset_tokens` rows are not copied: they
 * hold bcrypt hashes and carry no purpose, brand or expiry column, so a copy
 * would invent state (and a hash cannot be re-mailed). Users with an old mail
 * request a new link.
 *
 * Rollback: `down()` is empty. Deployed migrations are not rolled back, and
 * dropping the table would lose links created after deployment.
 */
return new class extends Migration
{
    private const TABLE = 'magic_links';

    public function up(): void
    {
        if (Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::create(self::TABLE, function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->char('token_hash', 64)->unique();
            $table->string('claim_key', 64)->nullable()->unique();
            $table->string('purpose', 32);
            $table->string('email', 255)->nullable();
            $table->string('brand', 32)->nullable();
            $table->json('payload')->nullable();
            $table->timestamp('expires_at');
            $table->timestamp('consumed_at')->nullable();
            $table->char('consumed_by_session_hash', 64)->nullable();
            $table->timestamps();

            $table->index('expires_at', 'magic_links_expires_at_index');
        });
    }

    public function down(): void
    {
        // Intentionally empty per backend migration policy.
    }
};
