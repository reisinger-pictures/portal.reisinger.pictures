<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V109 · External identities for SSO/OIDC (issues #478/#479).
 *
 * One row links a local `users` account to an identity of an external IdP
 * (Authentik). The pair `(issuer, subject)` is the IdP-side identity: `issuer`
 * is the exact OIDC issuer URL and `subject` the `sub` claim. Neither is an
 * e-mail address, and there is deliberately no e-mail column here: an address
 * can change at the IdP and must never become a linking key (no silent
 * auto-linking, issue #478).
 *
 * Schema decision, documented up front as required by backend/AGENTS.md:
 * - `id`         surrogate bigint key, matching the other association tables.
 * - `user_id`    FK to `users` with ON DELETE CASCADE. An identity without an
 *                account would be unattributable.
 * - `issuer`     exact issuer string; bounded to 255 because it is a URL.
 * - `subject`    the `sub` claim; bounded to 255, opaque and case-sensitive.
 * - `linked_at`  when the link was established (audit); nullable for rows
 *                written before a timestamp was available.
 * - timestamps   created_at/updated_at for the usual auditing.
 *
 * Indexes:
 * - UNIQUE `(issuer, subject)` is the natural key and the callback lookup.
 * - `user_id` is indexed for "which identities has this account linked".
 *
 * Backfill: none. No existing account has an external identity, and inventing
 * one from an e-mail address would be exactly the silent auto-linking the
 * feature forbids.
 *
 * Rollback: `down()` is empty. Deployed migrations are not rolled back, and
 * dropping the table would lose links that were created after deployment.
 * Reversibility is provided by the feature flag instead (OIDC_ENABLED /
 * features.sso_oidc): with the flag off the table is simply unused.
 */
return new class extends Migration
{
    private const TABLE = 'external_identities';

    public function up(): void
    {
        if (Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::create(self::TABLE, function (Blueprint $table): void {
            $table->id();
            $table->foreignUuid('user_id')->constrained('users')->cascadeOnDelete();
            $table->string('issuer', 255);
            $table->string('subject', 255);
            $table->timestamp('linked_at')->nullable();
            $table->timestamps();

            $table->unique(['issuer', 'subject'], 'external_identities_issuer_subject_unique');
            $table->index('user_id', 'external_identities_user_id_index');
        });
    }

    public function down(): void
    {
        // Intentionally empty per backend migration policy.
    }
};
