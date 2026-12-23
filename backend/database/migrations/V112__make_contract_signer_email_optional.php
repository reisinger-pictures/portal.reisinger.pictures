<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * V112 · A contract party may have no e-mail address (issue #507).
 *
 * The personal signing link is the credential; an e-mail address is only the
 * optional delivery channel. Both `email` and its normalized identity become
 * nullable. The existing unique index on (join_scope_key, normalized_email)
 * stays: PostgreSQL and MySQL both allow many NULLs in a unique index, so any
 * number of parties without an address coexist while addressed parties remain
 * unique per contract scope.
 *
 * The V039 writer guards rejected a NULL e-mail outright, so this migration
 * replaces them with the same guards that additionally allow the pair
 * (email NULL, normalized_email NULL): both are null together, or both are
 * present and the normalized value is the canonical lower(trim(email)).
 * join_scope_key stays required, valid, and immutable exactly as before.
 *
 * `delivery` stores the chosen channel of the invitation (`email` or `link`).
 * No backfill: NULL means "derive on read" (an address exists → email, else
 * link), which is exactly the pre-V112 behaviour for addressed parties.
 *
 * Schema decision: nullable-only plus one nullable column, no data change.
 * Rollback: `down()` is empty per migration policy (reverting to NOT NULL
 * would fail as soon as an address-less party exists).
 */
return new class extends Migration
{
    private const TABLE = 'contract_signers';

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE)) {
            return;
        }

        Schema::table(self::TABLE, function (Blueprint $table): void {
            if (Schema::hasColumn(self::TABLE, 'email')) {
                $table->string('email', 255)->nullable()->change();
            }

            if (Schema::hasColumn(self::TABLE, 'normalized_email')) {
                $table->string('normalized_email', 255)->nullable()->change();
            }

            if (! Schema::hasColumn(self::TABLE, 'delivery')) {
                $table->string('delivery', 16)->nullable()->after('normalized_email');
            }
        });

        $this->installGuards();
    }

    public function down(): void
    {
        // Intentionally empty per backend migration policy.
    }

    private function installGuards(): void
    {
        $driver = DB::connection()->getDriverName();

        if ($driver === 'pgsql') {
            $this->installPostgresGuard();

            return;
        }

        if ($driver === 'sqlite') {
            $this->installSqliteGuards();

            return;
        }

        if (in_array($driver, ['mysql', 'mariadb'], true)) {
            $this->installMysqlGuards();
        }
    }

    /**
     * PostgreSQL is the production engine (D-64): only the function body
     * changes, the two triggers keep pointing at it.
     */
    private function installPostgresGuard(): void
    {
        DB::statement(<<<'SQL'
            CREATE OR REPLACE FUNCTION contract_signers_identity_guard()
            RETURNS trigger
            LANGUAGE plpgsql
            AS $$
            BEGIN
                IF NEW.join_scope_key IS NULL
                    OR BTRIM(NEW.join_scope_key) = ''
                    OR LENGTH(NEW.join_scope_key) <> 45
                    OR NEW.join_scope_key IS DISTINCT FROM LOWER(BTRIM(NEW.join_scope_key))
                    OR SUBSTRING(NEW.join_scope_key, 1, 9) NOT IN ('contract:', 'template:')
                    OR ((NEW.email IS NULL) <> (NEW.normalized_email IS NULL))
                    OR (NEW.email IS NOT NULL AND (
                        BTRIM(NEW.email) = ''
                        OR BTRIM(NEW.normalized_email) = ''
                        OR OCTET_LENGTH(NEW.normalized_email) > 255
                        OR NEW.normalized_email IS DISTINCT FROM LOWER(BTRIM(NEW.email))
                        OR NEW.normalized_email IS DISTINCT FROM LOWER(BTRIM(NEW.normalized_email))
                    ))
                THEN
                    RAISE EXCEPTION 'contract_signer_identity_required' USING ERRCODE = '23502';
                END IF;

                IF TG_OP = 'INSERT'
                    AND NOT EXISTS (
                        SELECT 1
                        FROM contracts c
                        WHERE c.id = NEW.contract_id
                          AND c.type = 'contract'
                          AND (
                              (
                                  c.template_id IS NULL
                                  AND NEW.join_scope_key = 'contract:' || c.id::text
                              )
                              OR (
                                  c.template_id IS NOT NULL
                                  AND EXISTS (
                                      SELECT 1
                                      FROM contracts t
                                      WHERE t.id = c.template_id
                                        AND t.type = 'template'
                                  )
                                  AND NEW.join_scope_key = 'template:' || c.template_id::text
                              )
                          )
                    )
                THEN
                    RAISE EXCEPTION 'contract_signer_identity_invalid' USING ERRCODE = '23514';
                END IF;

                IF TG_OP = 'UPDATE'
                    AND (
                        NEW.contract_id IS DISTINCT FROM OLD.contract_id
                        OR NEW.email IS DISTINCT FROM OLD.email
                        OR NEW.normalized_email IS DISTINCT FROM OLD.normalized_email
                        OR NEW.join_scope_key IS DISTINCT FROM OLD.join_scope_key
                    )
                THEN
                    RAISE EXCEPTION 'contract_signer_identity_immutable' USING ERRCODE = '23514';
                END IF;

                RETURN NEW;
            END;
            $$
        SQL);
    }

    private function installSqliteGuards(): void
    {
        DB::statement('DROP TRIGGER IF EXISTS contract_signers_identity_insert_guard');
        DB::statement(<<<'SQL'
            CREATE TRIGGER contract_signers_identity_insert_guard
            BEFORE INSERT ON contract_signers
            BEGIN
                SELECT RAISE(ABORT, 'contract_signer_identity_required')
                WHERE NEW.join_scope_key IS NULL
                    OR LENGTH(TRIM(NEW.join_scope_key)) = 0
                    OR LENGTH(NEW.join_scope_key) <> 45
                    OR NEW.join_scope_key IS NOT LOWER(TRIM(NEW.join_scope_key))
                    OR (SUBSTRING(NEW.join_scope_key, 1, 9) <> 'contract:'
                        AND SUBSTRING(NEW.join_scope_key, 1, 9) <> 'template:')
                    OR ((NEW.email IS NULL) <> (NEW.normalized_email IS NULL))
                    OR (NEW.email IS NOT NULL AND (
                        LENGTH(TRIM(NEW.email)) = 0
                        OR LENGTH(TRIM(NEW.normalized_email)) = 0
                        OR LENGTH(CAST(NEW.normalized_email AS BLOB)) > 255
                        OR NEW.normalized_email IS NOT LOWER(TRIM(NEW.email))
                        OR NEW.normalized_email IS NOT LOWER(TRIM(NEW.normalized_email))
                    ));

                SELECT RAISE(ABORT, 'contract_signer_identity_invalid')
                WHERE NOT EXISTS (
                    SELECT 1
                    FROM contracts c
                    WHERE c.id = NEW.contract_id
                      AND c.type = 'contract'
                      AND (
                          (
                              c.template_id IS NULL
                              AND NEW.join_scope_key = 'contract:' || c.id
                          )
                          OR (
                              c.template_id IS NOT NULL
                              AND EXISTS (
                                  SELECT 1
                                  FROM contracts t
                                  WHERE t.id = c.template_id
                                    AND t.type = 'template'
                              )
                              AND NEW.join_scope_key = 'template:' || c.template_id
                          )
                      )
                );
            END
        SQL);
        DB::statement('DROP TRIGGER IF EXISTS contract_signers_identity_update_guard');
        DB::statement(<<<'SQL'
            CREATE TRIGGER contract_signers_identity_update_guard
            BEFORE UPDATE ON contract_signers
            BEGIN
                SELECT RAISE(ABORT, 'contract_signer_identity_immutable')
                WHERE NEW.contract_id IS NOT OLD.contract_id
                    OR NEW.email IS NOT OLD.email
                    OR NEW.normalized_email IS NOT OLD.normalized_email
                    OR NEW.join_scope_key IS NOT OLD.join_scope_key;

                SELECT RAISE(ABORT, 'contract_signer_identity_required')
                WHERE NEW.join_scope_key IS NULL
                    OR ((NEW.email IS NULL) <> (NEW.normalized_email IS NULL))
                    OR (NEW.email IS NOT NULL AND NEW.normalized_email IS NOT LOWER(TRIM(NEW.email)));
            END
        SQL);
    }

    /**
     * Legacy engine path (not production since the PostgreSQL cutover): the
     * same triggers as V039, with the identity pair made null-tolerant.
     */
    private function installMysqlGuards(): void
    {
        DB::statement('DROP TRIGGER IF EXISTS contract_signers_identity_insert_guard');
        DB::statement(<<<'SQL'
            CREATE TRIGGER contract_signers_identity_insert_guard
            BEFORE INSERT ON contract_signers
            FOR EACH ROW
            BEGIN
                DECLARE contract_type VARBINARY(20) DEFAULT NULL;
                DECLARE contract_template_id VARBINARY(36) DEFAULT NULL;
                DECLARE template_type VARBINARY(20) DEFAULT NULL;

                IF NEW.join_scope_key IS NULL
                    OR CHAR_LENGTH(TRIM(NEW.join_scope_key)) = 0
                    OR CHAR_LENGTH(NEW.join_scope_key) <> 45
                    OR BINARY NEW.join_scope_key <> BINARY LOWER(TRIM(NEW.join_scope_key))
                    OR (SUBSTRING(NEW.join_scope_key, 1, 9) <> 'contract:'
                        AND SUBSTRING(NEW.join_scope_key, 1, 9) <> 'template:')
                    OR ((NEW.email IS NULL) <> (NEW.normalized_email IS NULL))
                    OR (NEW.email IS NOT NULL AND (
                        CHAR_LENGTH(TRIM(NEW.email)) = 0
                        OR CHAR_LENGTH(TRIM(NEW.normalized_email)) = 0
                        OR LENGTH(NEW.normalized_email) > 255
                        OR BINARY NEW.normalized_email <> BINARY LOWER(TRIM(NEW.email))
                        OR BINARY NEW.normalized_email <> BINARY LOWER(TRIM(NEW.normalized_email))
                    ))
                THEN
                    SIGNAL SQLSTATE '45000'
                        SET MESSAGE_TEXT = 'contract_signer_identity_required';
                END IF;

                -- MariaDB may expose UUID columns as 16-byte values. Cast
                -- to CHAR first so the binary local values remain textual
                -- 36-character UUIDs and cannot mix table collations.
                SELECT
                    CAST(CAST(MAX(c.type) AS CHAR) AS BINARY),
                    CAST(CAST(MAX(c.template_id) AS CHAR) AS BINARY)
                    INTO contract_type, contract_template_id
                    FROM contracts c
                    WHERE CAST(c.id AS BINARY) = CAST(NEW.contract_id AS BINARY);

                IF contract_type IS NULL OR BINARY contract_type <> BINARY 'contract' THEN
                    SIGNAL SQLSTATE '45000'
                        SET MESSAGE_TEXT = 'contract_signer_identity_invalid';
                END IF;

                IF contract_template_id IS NULL THEN
                    IF BINARY NEW.join_scope_key <> BINARY CONCAT('contract:', LOWER(CAST(NEW.contract_id AS CHAR))) THEN
                        SIGNAL SQLSTATE '45000'
                            SET MESSAGE_TEXT = 'contract_signer_identity_invalid';
                    END IF;
                ELSE
                    SELECT CAST(CAST(MAX(t.type) AS CHAR) AS BINARY)
                        INTO template_type
                        FROM contracts t
                        WHERE CAST(CAST(t.id AS CHAR) AS BINARY) = contract_template_id;

                    IF template_type IS NULL
                        OR BINARY template_type <> BINARY 'template'
                        OR BINARY NEW.join_scope_key <> BINARY CONCAT('template:', LOWER(CAST(contract_template_id AS CHAR)))
                    THEN
                        SIGNAL SQLSTATE '45000'
                            SET MESSAGE_TEXT = 'contract_signer_identity_invalid';
                    END IF;
                END IF;
            END
        SQL);
        DB::statement('DROP TRIGGER IF EXISTS contract_signers_identity_update_guard');
        DB::statement(<<<'SQL'
            CREATE TRIGGER contract_signers_identity_update_guard
            BEFORE UPDATE ON contract_signers
            FOR EACH ROW
            BEGIN
                IF NEW.join_scope_key IS NULL
                    OR NOT (NEW.contract_id <=> OLD.contract_id)
                    OR NOT (NEW.email <=> OLD.email)
                    OR NOT (NEW.normalized_email <=> OLD.normalized_email)
                    OR NOT (NEW.join_scope_key <=> OLD.join_scope_key)
                    OR BINARY NEW.email <> BINARY OLD.email
                    OR BINARY NEW.normalized_email <> BINARY OLD.normalized_email
                    OR BINARY NEW.join_scope_key <> BINARY OLD.join_scope_key
                    OR ((NEW.email IS NULL) <> (NEW.normalized_email IS NULL))
                    OR (NEW.email IS NOT NULL AND BINARY NEW.normalized_email <> BINARY LOWER(TRIM(NEW.email)))
                THEN
                    SIGNAL SQLSTATE '45000'
                        SET MESSAGE_TEXT = 'contract_signer_identity_immutable';
                END IF;
            END
        SQL);
    }
};
