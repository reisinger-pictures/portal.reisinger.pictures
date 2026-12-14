# AGENTS.md — Backend (Laravel PHP)
Module rules for `backend/`; root [`AGENTS.md`](../AGENTS.md) applies too. Commands from `backend/` unless stated. Parallel-DB/smoke/E2E-location mechanics: [`../docs/agents/backend-db-and-tests.md`](../docs/agents/backend-db-and-tests.md).

## Commands
`php` MUST be **8.5+** (`composer.json`: `"php": "^8.5"`) — check first: `php -r 'echo PHP_VERSION, PHP_EOL;'`. Scripts use `scripts/check-php-version.sh` (root; reads `composer.json`, `scripts/e2e-up.sh` calls it first); on `Composer detected issues in your platform` check PHP version before suspecting `vendor/` (`composer install` won't fix). macOS: `/opt/homebrew/bin/php`; Windows Git Bash: `export PATH="/c/Users/flori/.config/herd/bin/php85:$PATH"`.
- Tests: `php artisan test` green is the gate. Pint (`STRICT`) formats+auto-fixes: `./vendor/bin/pint` (never hand-fix style), `./vendor/bin/pint --test` CI check.
- Money text in messages: `PersistedMoney::formatEuroCents()`; fields/API stay integer cents — never print raw `ct` amounts in UI-rendered text.

## Database Setup Policy (STRICT)
- After EVERY migration MUST seed (`php artisan db:seed`/`--seed`); `migrate` alone leaves login/auth dead. **Cutover exception:** MariaDB→PostgreSQL — never seed empty target; populate only via `portal:db-copy` from seeded source (`deployment/migrate-to-postgres.sh`, CI cutover).
- `DatabaseSeeder` is **authoritative** for its declared keys (`upsert` on `(key, brand)` → overwrites production): before `db:seed`/`app:seed-if-fresh` verify differences ([settings](../features/infrastructure/28-settings-key-meaning.md)) — by command, not reading: `php artisan ops:check-seeded-settings` (host: `./scripts/check-seeded-settings.sh`, root) diffs `DatabaseSeeder::AUTHORITATIVE_SETTINGS` itself; exit 1 = difference, seed decision stays human.
- `ADMIN_EMAIL` + non-empty `ADMIN_PASSWORD` MUST be set before `composer setup` (copies missing `.env` unasked, ends `migrate --force --seed`). DB is PostgreSQL via `DB_CONNECTION`/`DB_*` (local + `backend/.env.ci` CI); no SQLite canonical.
- `app:seed-if-fresh` only when `users` empty; entrypoint `migrate --force && app:seed-if-fresh && admin:update`; deliberate prod seed = manual `db:seed --force` only after check above (contract `backend/tests/Feature/SeedIfFreshCommandTest.php`). Seeder stays network-free, loads no E2E locations; never `app:import-locations` in standard seed/startup.

## Migration Policy (STRICT)
Frontier ONLY in [`features/tech/07-architectural-decisions.md`](../features/tech/07-architectural-decisions.md) AD-2 (no number here). Deployed migrations never modified. New migration only if safely impossible with existing tables/indexes/job contracts — document schema/backfill/rollback decision first. `down()` never executed, may be empty.

## Parallel testing and test groups (summary)
PostgreSQL canonical; `--parallel` = one DB per ParaTest worker (role must create/drop DBs; workers never share), `--filter` creates none; SQLite tuning keys in `config/database.php` affect SQLite-only runs (`backend/tests/Unit/Support/SqliteConnectionTuningTest.php`). Inner loop only (never replaces `php artisan test`): `composer test:smoke` (tagged `#[Group('smoke')]` subset, no Meilisearch/Mailpit), `composer test:feature` (`tests/Feature` parallel). **`--parallel` first**: `php artisan test --parallel --testsuite=Feature` (Symfony stops at first unknown option — reversed loses parallel). Detail: `../docs/agents/backend-db-and-tests.md`.
