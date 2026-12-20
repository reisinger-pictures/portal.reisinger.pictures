<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V110 · Opaque browser sessions (issue #486).
 *
 * A browser holds one opaque `rp_session` cookie (production
 * `__Host-rp_session`); this table stores only the SHA-256 hash of its value,
 * so a database leak yields no usable credential. The row carries the actor
 * (registered `user_id` or DB-less `guest_id`), the host brand, the auth level
 * that opened it, the transported transient claims (`abilities`, a `tp1:`
 * payload) and both expiry bounds (sliding idle, hard absolute).
 *
 * Schema decision, documented up front as required by backend/AGENTS.md:
 * - `id_hash`   char(64) primary key: hex SHA-256 of the cookie value. No
 *               surrogate id is needed; the hash is the lookup key.
 * - `user_id`   nullable UUID FK to `users` with ON DELETE CASCADE (a session
 *               without its account is unattributable). Null for guests.
 * - `guest_id`  opaque guest identity for DB-less invite actors (D-73).
 * - `brand`     host brand the session was opened on; resolution refuses a
 *               session presented on another brand's host.
 * - `auth_level` how the session was opened (`sso`, `activation`, `invite`, ...).
 * - `abilities` JSON array holding the `tp1:` transient claims, exactly like the
 *               Sanctum ability payload. Transport only; revalidated per request.
 * - `last_seen_at` / `idle_expires_at` / `absolute_expires_at` / `revoked_at`:
 *               sliding idle window, hard cap, explicit revocation.
 *
 * Indexes: user_id (revoke-all and account cleanup), guest_id (guest lookup),
 * idle_expires_at and absolute_expires_at (expiry cleanup).
 *
 * Backfill: none. rp_jwt cookies were never session rows; browsers open a new
 * session after the cutover.
 *
 * Rollback: `down()` is empty. Deployed migrations are not rolled back, and
 * dropping the table would lose sessions created after deployment.
 */
return new class extends Migration
{
    private const TABLE = 'browser_sessions';

    public function up(): void
    {
        if (Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::create(self::TABLE, function (Blueprint $table): void {
            $table->char('id_hash', 64)->primary();
            $table->foreignUuid('user_id')->nullable()->constrained('users')->cascadeOnDelete();
            $table->string('guest_id')->nullable();
            $table->string('brand')->nullable();
            $table->string('auth_level', 32);
            $table->json('abilities')->nullable();
            $table->timestamp('last_seen_at')->nullable();
            $table->timestamp('idle_expires_at');
            $table->timestamp('absolute_expires_at');
            $table->timestamp('revoked_at')->nullable();
            $table->timestamps();

            $table->index('user_id', 'browser_sessions_user_id_index');
            $table->index('guest_id', 'browser_sessions_guest_id_index');
            $table->index('idle_expires_at', 'browser_sessions_idle_expires_index');
            $table->index('absolute_expires_at', 'browser_sessions_absolute_expires_index');
        });
    }

    public function down(): void
    {
        // Intentionally empty per backend migration policy.
    }
};
