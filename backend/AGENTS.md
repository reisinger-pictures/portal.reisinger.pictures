# AGENTS.md — Backend (Laravel PHP)

Module-scoped operating guidelines for the Laravel backend in `backend/`. The repository-wide rules in the root [`AGENTS.md`](../AGENTS.md) apply here as well.

## Commands

`php` on `PATH` MUST be **8.5 or newer** (`backend/composer.json` requires `"php": "^8.5"`). Check before the first command, not after a failure:

```bash
php -r 'echo PHP_VERSION, PHP_EOL;'
```

- In scripts use `scripts/check-php-version.sh`; it reads the requirement from `composer.json` and aborts with a clear message (`scripts/e2e-up.sh` calls it first). If `php artisan` aborts with `Composer detected issues in your platform`, check the PHP version before suspecting `vendor/`; `composer install` does not fix it.
- macOS (Homebrew): `php` is `/opt/homebrew/bin/php`. Windows (Git Bash): `export PATH="/c/Users/flori/.config/herd/bin/php85:$PATH"` or call the binary directly.
- Backend tests: `php artisan test` with the existing suite green.
- Pint (`STRICT`) is the formatter **and** its own auto-fix: `cd backend && ./vendor/bin/pint` reformats, `./vendor/bin/pint --test` checks only (CI mode). Never fix style violations by hand.
- User-visible money text in check messages uses `PersistedMoney::formatEuroCents()`; numeric fields and API payloads stay integer cents. Never print a raw `ct` amount in a message the UI renders.

## Database Setup Policy (STRICT)

- After EVERY migration you MUST seed: `php artisan db:seed` (or the `--seed` flag). `migrate`/`migrate:fresh` alone leaves login/auth dead. **Cutover exception:** for the MariaDB-to-PostgreSQL cutover, do not run `DatabaseSeeder` on the empty target; populate it exclusively with `portal:db-copy` from the seeded source (`deployment/migrate-to-postgres.sh` and the CI cutover procedure).
- `DatabaseSeeder` is **authoritative** for the settings keys it declares: it `upsert`s its value on `(key, brand)` and therefore **overwrites those keys in production**. Before `db:seed` — and before `app:seed-if-fresh`, which calls the same seeder — verify whether affected values differ ([settings key meaning](../features/infrastructure/28-settings-key-meaning.md)).
- **The comparison is a command, not a reading exercise.** `php artisan ops:check-seeded-settings` (on the host: `./scripts/check-seeded-settings.sh`) compares the seeder's own `DatabaseSeeder::AUTHORITATIVE_SETTINGS` constant — not a copy — with stored values and names every key a seed would overwrite. Exit 1 means a difference; the decision whether to seed stays with the human.
- `ADMIN_EMAIL` and a non-empty `ADMIN_PASSWORD` MUST be set before `composer setup`; it copies a missing `.env` unasked and ends with `migrate --force --seed`.
- Local development and tests use PostgreSQL configured through `DB_CONNECTION` and `DB_*`; no SQLite file is the canonical backend database.
- `app:seed-if-fresh` runs only when the `users` table is empty; entrypoint order is `migrate --force && app:seed-if-fresh && admin:update`. A deliberate production seed is the manual `php artisan db:seed --force` only, after the verification above. Contract: `backend/tests/Feature/SeedIfFreshCommandTest.php`.
- E2E locations: `DatabaseSeeder` stays network-free and does not load E2E locations. Fresh E2E databases use `E2ELocationSeeder` plus the Scout location-index commands from `scripts/e2e-up.sh` or `.github/workflows/ci.yml`. Never call `app:import-locations` from the standard seed or production startup.

## Migration Policy (STRICT)

- The current migration frontier is recorded ONLY in [`features/tech/07-architectural-decisions.md`](../features/tech/07-architectural-decisions.md) (AD-2); do not keep a number here.
- A deployed migration is never modified.
- A new migration is allowed only when the requirement cannot be met safely with existing tables, indexes and job contracts; document the concrete schema/backfill/rollback decision first.
- `down()` methods are never executed and may be left empty.

## Parallel testing (PostgreSQL)

- PostgreSQL is the canonical backend test database, configured by `DB_CONNECTION` and `DB_*` (`backend/.env.ci` in CI and the local backend environment for developer runs).
- `php artisan test --parallel` creates a separate PostgreSQL database for each ParaTest worker; the role must be allowed to create databases. Never point parallel runs at a database the role cannot safely create and drop worker databases in.
- `RefreshDatabase` migrates each worker database and isolates test data within that worker. Parallel workers must not share one database.
- Scoped runs use `php artisan test --filter <TestClass>` and create no worker databases.
- The SQLite tuning keys in `config/database.php` (`busy_timeout`, `journal_mode`, `synchronous`, `transaction_mode`) apply only when SQLite is explicitly selected; they do not affect the PostgreSQL suite (`tests/Unit/Support/SqliteConnectionTuningTest.php`).

## Test groups — smoke and feature runs

`php artisan test` stays the backend quality gate and the gate before deployment; the narrower runs only shorten the daily loop. The groups' contents and the local services they need are documented in [`features/tech/04-testing-guidelines.md`](../features/tech/04-testing-guidelines.md).

```bash
composer test:smoke                            # tagged subset, no Meilisearch/Mailpit needed
php artisan test --group=smoke                 # same group, stock environment
composer test:feature                          # tests/Feature in parallel, config:clear first
php artisan test --parallel --testsuite=Feature
```

- The `smoke` group is a **subset** of existing tests tagged `#[Group('smoke')]` on the method: a tag adds no test method and changes no assertion, and every tagged test asserts real behaviour. A tagged test that turns flaky is removed and reported — never retried into the group.
- Neither narrow run replaces the full suite: `tests/Feature` contains no `tests/Unit` coverage, and only `php artisan test` covers everything.
- **`--parallel` has to come first.** `artisan test` forwards unknown options, and Symfony stops at the first unknown option, so `--testsuite=Feature --parallel` silently loses `--parallel`. Use `--parallel --testsuite=Feature`.
