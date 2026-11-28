<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * RT-10 (issue #146): EA project names are a case-insensitive identity per brand.
 *
 * The reference workbook sheet `Projekte` (EUE-026) uses COUNTIF, which compares
 * names case-insensitively: `Alpha` and `alpha` are one project there. V072's
 * `UNIQUE (brand, name)` is case-sensitive on PostgreSQL, and the analytics key
 * used to be `trim()` only, so the portal could hold two rows that the artifact
 * counts as one. This migration adds the stronger invariant without touching a
 * single project row.
 *
 * Schema decision: a unique expression index `UNIQUE (brand, LOWER(TRIM(name)))`
 * on `ea_projects` (V072 created it as `eur_projects`; V075 renamed the table but
 * deliberately kept the historical index name). The new index is a strict
 * superset of V072's exact-match index, so the weaker
 * `eur_projects_brand_name_unique` is dropped **only after** the stronger index
 * exists — same replace-weaker-with-stronger order as V046/V057. This is a
 * deliberate replacement, not an additional redundant index; no other query
 * looks projects up by exact name (the read paths use ids or `pluck('name')`).
 * On MySQL/MariaDB the utf8mb4_unicode_ci column collation already makes a plain
 * UNIQUE key case-insensitive, so no expression index is needed there.
 *
 * Backfill decision: none. No row is merged, renamed, deleted or rewritten;
 * the existing spelling is authoritative. The PHP-side preflight normalizes
 * with mb_strtolower(trim(...)) — the same key ProjectAnalytics uses and the
 * same trimming the index applies — and fails closed with a named FATAL when
 * case-folded duplicates (including trailing-space variants) already exist.
 * Their resolution stays a separate, explicitly decided migration.
 *
 * Rollback decision: `down()` is intentionally empty per repository policy.
 * down migrations are never executed here; dropping the index would only
 * re-open the duplicate-name window and change no row.
 *
 * Schema-/Backfill-/Rollback decision to be recorded in AD-2:
 * features/tech/07-architectural-decisions.md.
 */
return new class extends Migration
{
    private const TABLE = 'ea_projects';

    private const UNIQUE_INDEX = 'ea_projects_brand_name_lower_unique';

    private const OLD_INDEX = 'eur_projects_brand_name_unique';

    private const MAX_REPORT_GROUPS = 5;

    private const MAX_REPORT_IDS = 20;

    public function up(): void
    {
        if (! Schema::hasTable(self::TABLE) || ! Schema::hasColumn(self::TABLE, 'name')) {
            throw new RuntimeException('V077 requires table ['.self::TABLE.'] with a [name] column.');
        }

        $duplicates = $this->findCaseFoldedDuplicates();
        if ($duplicates !== []) {
            $groups = [];

            foreach (array_slice($duplicates, 0, self::MAX_REPORT_GROUPS) as $group) {
                $groups[] = sprintf(
                    '%s/%s (ids: %s)',
                    $group['brand'],
                    $group['name'],
                    implode(', ', array_slice($group['ids'], 0, self::MAX_REPORT_IDS)),
                );
            }

            $report = 'FATAL V077: case-folded duplicate (brand, LOWER(TRIM(name))) in '.self::TABLE
                .'; refusing to add UNIQUE. Groups: '.implode('; ', $groups);
            Log::error('V077 project-name case-insensitive preflight failed', ['report' => $report]);

            throw new RuntimeException($report);
        }

        $driver = DB::connection()->getDriverName();

        if ($driver === 'pgsql' || $driver === 'sqlite') {
            // The expression index is the invariant on both engines. Create it
            // before removing V072's weaker index so there is never a window
            // without a per-brand name constraint.
            DB::statement(
                'CREATE UNIQUE INDEX IF NOT EXISTS '.self::UNIQUE_INDEX
                .' ON '.self::TABLE.' (brand, LOWER(TRIM(name)))'
            );

            // V072 created the old key through Blueprint's `unique()`, so on
            // PostgreSQL it is a constraint-backed index and must be dropped
            // as a constraint; SQLite keeps it as a plain index.
            if ($driver === 'pgsql') {
                DB::statement('ALTER TABLE '.self::TABLE.' DROP CONSTRAINT IF EXISTS '.self::OLD_INDEX);
            } else {
                DB::statement('DROP INDEX IF EXISTS '.self::OLD_INDEX);
            }

            return;
        }

        if (in_array($driver, ['mysql', 'mariadb'], true)) {
            // config/database.php defaults to utf8mb4_unicode_ci, which already
            // compares names case-insensitively in the existing V072 UNIQUE key.
            // Leave that index in place; an expression index would add nothing.
            return;
        }

        throw new RuntimeException('V077 does not support database driver ['.$driver.'].');
    }

    public function down(): void
    {
        // down() is never executed in this repository.
    }

    /**
     * Normalize in PHP exactly like ProjectAnalytics::key() does, so the
     * preflight and the analytics grouping cannot disagree about identity.
     *
     * @return array<string, array{brand: string, name: string, ids: list<string>}>
     */
    private function findCaseFoldedDuplicates(): array
    {
        $groups = [];

        DB::table(self::TABLE)
            ->select(['id', 'brand', 'name'])
            ->orderBy('id')
            ->chunk(500, function ($rows) use (&$groups): void {
                foreach ($rows as $row) {
                    $brand = (string) $row->brand;
                    $name = mb_strtolower(trim((string) $row->name), 'UTF-8');
                    $key = $brand."\0".$name;

                    $groups[$key] ??= ['brand' => $brand, 'name' => $name, 'ids' => []];
                    $groups[$key]['ids'][] = (string) $row->id;
                }
            });

        ksort($groups, SORT_STRING);

        return array_filter(
            $groups,
            static fn (array $group): bool => count($group['ids']) > 1,
        );
    }
};
