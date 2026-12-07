<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * V096 · Self-service MCP access tokens and their call audit (Issue #326, D-139).
 *
 * Schema: three new tables only. `token_hash` remains the sole authentication
 * lookup: the revealable secret is stored as an Eloquent-encrypted ciphertext
 * next to it, and a reveal re-hashes the decrypted value before returning it.
 * Authorization- and abuse-relevant counters are read on every request, never
 * cached. Reveals are audited in their own table without any secret material.
 *
 * Backfill: none. Existing rows have no ciphertext and can never be revealed;
 * tokens, calls and reveals are created by the running application.
 *
 * Rollback: `down()` is empty; deployed migrations are not rolled back.
 */
return new class extends Migration
{
    private const TOKENS = 'mcp_access_tokens';

    private const CALLS = 'mcp_tool_calls';

    private const REVEALS = 'mcp_token_reveals';

    private const HASH_INDEX = 'mcp_access_tokens_token_hash_unique';

    private const USER_INDEX = 'mcp_access_tokens_user_id_index';

    private const STATE_INDEX = 'mcp_access_tokens_revoked_at_expires_at_index';

    private const CALL_USER_INDEX = 'mcp_tool_calls_user_id_created_at_index';

    private const CALL_TOOL_INDEX = 'mcp_tool_calls_tool_created_at_index';

    private const CALL_TOKEN_INDEX = 'mcp_tool_calls_token_id_created_at_index';

    private const REVEAL_TOKEN_INDEX = 'mcp_token_reveals_token_id_created_at_index';

    public function up(): void
    {
        if (! Schema::hasTable(self::TOKENS)) {
            Schema::create(self::TOKENS, function (Blueprint $table): void {
                $table->uuid('id')->primary();
                $table->foreignUuid('user_id')->constrained()->cascadeOnDelete();
                $table->string('brand')->nullable();
                $table->string('name');
                $table->string('token_hash', 64)->unique(self::HASH_INDEX);
                // Reversible storage for the owner's re-copy flow only. The
                // encrypted value is never a lookup key and never serialized.
                $table->text('secret_encrypted')->nullable();
                $table->json('scopes');
                $table->timestamp('expires_at')->nullable()->index();
                $table->timestamp('last_used_at')->nullable();
                $table->timestamp('revoked_at')->nullable();
                $table->unsignedBigInteger('usage_count')->default(0);
                $table->string('last_tool')->nullable();
                $table->string('last_used_ip', 45)->nullable();
                // Optional IPv4/IPv6 CIDR allowlist. Empty/null means
                // unrestricted; the owner decides whether to narrow it.
                $table->json('allowed_ip_ranges')->nullable();
                $table->timestamps();
            });
        }

        // Guards also cover an earlier, partially applied run that created the
        // table but not every column or index.
        if (! Schema::hasColumn(self::TOKENS, 'usage_count')
            || ! Schema::hasColumn(self::TOKENS, 'last_tool')
            || ! Schema::hasColumn(self::TOKENS, 'last_used_ip')
            || ! Schema::hasColumn(self::TOKENS, 'allowed_ip_ranges')
            || ! Schema::hasColumn(self::TOKENS, 'secret_encrypted')) {
            Schema::table(self::TOKENS, static function (Blueprint $table): void {
                if (! Schema::hasColumn(self::TOKENS, 'secret_encrypted')) {
                    $table->text('secret_encrypted')->nullable();
                }
                if (! Schema::hasColumn(self::TOKENS, 'usage_count')) {
                    $table->unsignedBigInteger('usage_count')->default(0);
                }
                if (! Schema::hasColumn(self::TOKENS, 'last_tool')) {
                    $table->string('last_tool')->nullable();
                }
                if (! Schema::hasColumn(self::TOKENS, 'last_used_ip')) {
                    $table->string('last_used_ip', 45)->nullable();
                }
                if (! Schema::hasColumn(self::TOKENS, 'allowed_ip_ranges')) {
                    $table->json('allowed_ip_ranges')->nullable();
                }
            });
        }

        foreach ([self::USER_INDEX => ['user_id'], self::STATE_INDEX => ['revoked_at', 'expires_at']] as $name => $columns) {
            if (! Schema::hasIndex(self::TOKENS, $name)) {
                Schema::table(self::TOKENS, static function (Blueprint $table) use ($columns, $name): void {
                    $table->index($columns, $name);
                });
            }
        }

        if (! Schema::hasTable(self::CALLS)) {
            Schema::create(self::CALLS, function (Blueprint $table): void {
                $table->uuid('id')->primary();
                $table->string('token_id')->nullable();
                $table->foreignUuid('user_id')->constrained()->cascadeOnDelete();
                $table->string('brand')->nullable();
                $table->string('tool');
                $table->string('permission');
                $table->string('status');
                $table->string('ip_address', 45)->nullable();
                $table->text('user_agent')->nullable();
                $table->timestamp('created_at');
                $table->foreign('token_id', 'mcp_tool_calls_token_id_foreign')
                    ->references('id')->on(self::TOKENS)->nullOnDelete();
            });
        }

        if (Schema::hasTable(self::CALLS) && ! Schema::hasColumn(self::CALLS, 'token_id')) {
            Schema::table(self::CALLS, static function (Blueprint $table): void {
                $table->string('token_id')->nullable();
            });
        }

        // A deleted token keeps its audit trail: the row survives with a null
        // token_id. The FK lives inside CREATE TABLE above; a guarded duplicate
        // run must not stack constraints on SQLite, which cannot ALTER a FK.
        foreach ([
            self::CALL_USER_INDEX => ['user_id', 'created_at'],
            self::CALL_TOOL_INDEX => ['tool', 'created_at'],
            self::CALL_TOKEN_INDEX => ['token_id', 'created_at'],
        ] as $name => $columns) {
            if (Schema::hasTable(self::CALLS) && ! Schema::hasIndex(self::CALLS, $name)) {
                Schema::table(self::CALLS, static function (Blueprint $table) use ($columns, $name): void {
                    $table->index($columns, $name);
                });
            }
        }

        // One audit row per owner reveal. No secret, hash, URL or user agent —
        // only who revealed which token, from which trusted-proxy-resolved IP.
        if (! Schema::hasTable(self::REVEALS)) {
            Schema::create(self::REVEALS, function (Blueprint $table): void {
                $table->uuid('id')->primary();
                $table->foreignUuid('token_id')->nullable()
                    ->constrained('mcp_access_tokens')->nullOnDelete();
                $table->foreignUuid('user_id')->constrained()->cascadeOnDelete();
                $table->string('ip_address', 45)->nullable();
                $table->timestamp('created_at');
                $table->index(['token_id', 'created_at'], self::REVEAL_TOKEN_INDEX);
            });
        }
    }

    public function down(): void
    {
        // Deployed migrations are never rolled back.
    }
};
