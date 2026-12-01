# AGENTS.md — Backend (Laravel PHP)

Module-scoped operating guidelines for the Laravel backend in `backend/`.

The repository-wide rules in the root [`AGENTS.md`](../AGENTS.md) apply here as well. This file only covers what is specific to the backend module.

## Commands

`php` on `PATH` MUST be **8.5 or newer** (`backend/composer.json` requires `"php": "^8.5"`). Check before the first command, not after a failure:

```bash
php -r 'echo PHP_VERSION, PHP_EOL;'
```

- In scripts use `scripts/check-php-version.sh`; it reads the requirement from `composer.json` and aborts with a clear message. `scripts/e2e-up.sh` calls it first.
- If `php artisan` aborts with `Composer detected issues in your platform`, check the PHP version before suspecting `vendor/`; `composer install` does not fix it.
- macOS (Homebrew): `php` is `/opt/homebrew/bin/php`; from `backend/`: `php artisan test`.
- Windows (Git Bash): `export PATH="/c/Users/flori/.config/herd/bin/php85:$PATH"`; otherwise call the binary directly.
- Backend tests: `php artisan test` with the existing suite green.
- Pint (`STRICT`) is the formatter **and** its own auto-fix: `cd backend && ./vendor/bin/pint` reformats, `./vendor/bin/pint --test` checks only (CI mode). Never fix style violations by hand.
- User-visible money text in check messages uses `PersistedMoney::formatEuroCents()`; numeric fields and API payloads stay integer cents. Never print a raw `ct` amount in a message the UI renders.

## Database Setup Policy (STRICT)

- After EVERY migration you MUST seed: `php artisan db:seed` (or the `--seed` flag). `migrate`/`migrate:fresh` alone is not enough — without the seed there is no admin user and login/auth are dead. **Cutover exception:** when migrating the empty PostgreSQL target for the MariaDB-to-PostgreSQL cutover, do not run `DatabaseSeeder` on the target. Populate that target exclusively with `portal:db-copy` from the already-seeded source, following `deployment/migrate-to-postgres.sh` and the CI cutover procedure; the source database remains seeded as usual. Seeding the target separately would introduce rows outside the source dataset and invalidate copy counts and conflict checks.
- `DatabaseSeeder` is **authoritative** for the settings keys it declares: it `upsert`s its own value on `(key, brand)` and therefore **overwrites those keys in production**. Before `db:seed` in production — and before `php artisan app:seed-if-fresh`, which calls the same seeder — verify whether affected values differ. Keys outside that list are created only when missing. Fields and evidence: [settings key meaning](../features/infrastructure/28-settings-key-meaning.md).
- **The comparison is a command, not a reading exercise.** `php artisan ops:check-seeded-settings` (on the host: `./scripts/check-seeded-settings.sh`) compares the seeder's **own** values — the constant `DatabaseSeeder::AUTHORITATIVE_SETTINGS`, which the seeder itself writes, not a copy of it — with the values that are stored now, and names every key a seed would overwrite. Exit 1 means at least one value differs; the decision whether to seed stays with the human. The seeder's values are a public constant for exactly this reason: a second list of values could drift and then name the wrong differences.
- `ADMIN_EMAIL` and a non-empty `ADMIN_PASSWORD` MUST be set before `composer setup`; `composer setup` copies a missing `.env` unasked and ends with `migrate --force --seed`.
- Local development and test runs use PostgreSQL configured through `DB_CONNECTION` and the `DB_*` environment variables; no SQLite database file is used as the canonical backend database.
- `app:seed-if-fresh` is the first-install automation and runs only when the `users` table is empty. Entrypoint order: `migrate --force && app:seed-if-fresh && admin:update`. A deliberate production seed is the manual `php artisan db:seed --force` only, after the verification above. Contract pinned in `backend/tests/Feature/SeedIfFreshCommandTest.php`.
- E2E locations: `DatabaseSeeder` stays network-free and does not load E2E locations. Fresh E2E databases use `E2ELocationSeeder` plus the Scout location-index commands from `scripts/e2e-up.sh` or `.github/workflows/ci.yml`. Never call `app:import-locations` from the standard seed or production startup.

## Migration Policy (STRICT)

- The current migration frontier is recorded ONLY in [`features/tech/07-architectural-decisions.md`](../features/tech/07-architectural-decisions.md) (AD-2) and is measured there against repository and production; do not keep a number here.
- A deployed migration is never modified.
- A new migration is allowed only when the requirement cannot be met safely with existing tables, indexes and job contracts; document the concrete schema/backfill/rollback decision first.
- `down()` methods are never executed and may be left empty.

## Backend Parallel Testing (PHP) — PostgreSQL

- PostgreSQL is the canonical backend test database, configured by `DB_CONNECTION` and the `DB_*` environment variables (`backend/.env.ci` in CI and the local backend environment for developer runs).
- `php artisan test --parallel` creates a separate PostgreSQL database for each ParaTest worker, using Laravel's test database suffix. The configured database role must be allowed to create databases; never point parallel runs at a database the role cannot safely create and drop worker databases in.
- `RefreshDatabase` migrates each worker database and isolates test data within that worker. Parallel workers must not share one database.
- Scoped runs use the configured PostgreSQL connection: `php artisan test --filter <TestClass>`. The filtered command does not create worker databases.
- The SQLite tuning keys in `config/database.php` (`busy_timeout`, `journal_mode`, `synchronous`, `transaction_mode`, each overridable via `DB_*`) apply only when a test or tool explicitly selects SQLite; they do not affect the PostgreSQL test suite. `tests/Unit/Support/SqliteConnectionTuningTest.php` covers those SQLite-specific options.

## Backend Test Groups — Smoke and Feature Runs

`php artisan test` is the backend quality gate and stays the gate before a deployment. Two narrower runs exist for the daily loop. Neither replaces the full suite.

### The `smoke` group

A small, deliberately chosen set of **existing** tests, tagged with `#[Group('smoke')]` — the same PHPUnit attribute the `mailpit` group uses, applied to the single test method and not to the whole class.

```bash
composer test:smoke                # the fast local loop: neither Meilisearch nor Mailpit
php artisan test --group=smoke     # the same group, with the stock environment
```

The group covers the critical paths whose breakage means "do not continue", not "one feature is broken":

- the access/authorization path — `AuthorizationService`, the org scope, the brand filter, the group chain,
- the notification subscriptions — the gallery and the group opt-in and their repair commands,
- the FTP import path — the inbox importer and the event chain,
- the model file path — the store, the encryption, the image budget, the contact sheet,
- the order/payout path — the checkout, the money fields in cents, the ZIP.

The group spans both test suites: 17 of the 19 tagged methods live in `tests/Feature`, two (`PersistedMoneyTest` and `CleanRoomParityTest`) in `tests/Unit`. The parity method is data-driven, so the group runs 63 cases.

Rules for the group:

- It is a **subset** of the existing suite: a tag is an addition to a test, it never adds a test method and never changes an assertion.
- Every tagged test asserts real behaviour. A skipped test or a test without a meaningful assertion does not belong in the group.
- A tagged test that turns flaky is removed from the group and reported — it is not retried into it.
- The group is **not** a replacement for the full suite: `php artisan test` stays the gate before a deployment, and the group is not a licence to skip it after a backend change.

`composer test:smoke` pins the Scout `collection` driver and the `array` mailer, so the inner loop needs neither Meilisearch nor Mailpit; none of the tagged tests asserts search-index behaviour, so the driver does not change what they prove. The plain `php artisan test --group=smoke` runs the group with the stock environment of `phpunit.xml` (`meilisearch` / `smtp`) and therefore needs both services, exactly like the full suite.

The group is a **3-second sanity subset**: it proves that the critical paths still work and it proves **nothing about the untagged tests**. A green group is not evidence that the rest of the suite is green — only `php artisan test` is that evidence.

### The Feature-only run

During feature work the Feature suite carries the change:

```bash
composer test:feature                         # the same run, with a config:clear in front
php artisan test --parallel --testsuite=Feature
```

`--testsuite=Feature` runs `tests/Feature` only; the `Unit` suite is `tests/Unit`. The Feature run therefore contains **no** `tests/Unit` coverage — a unit test that breaks is not caught by it. `--parallel` gives every ParaTest worker its own PostgreSQL database; the role must have permission to create those databases. A scoped run without the worker setup is `php artisan test --filter <TestClass>`. The Feature run has the same environment requirements as the full suite: Meilisearch and Mailpit.

The gate `php artisan test` runs **both** suites — `tests/Feature` and `tests/Unit` — and is the only run that covers everything.

### The local services the full suite needs

The full suite talks to **Meilisearch** (`127.0.0.1:7701`) and **Mailpit** (`127.0.0.1:1025`
SMTP, `127.0.0.1:8025` API). Meilisearch runs as the `search` container of the local Docker
stack (`docker-compose.test.yml`). **Mailpit is not part of that file** — it is a separate
process on the developer machine (`brew install mailpit`, then `mailpit` on the command line;
any container binding 1025 and 8025 serves the same purpose). The CI starts both as workflow
services (`.github/workflows/ci.yml`, the `backend` and the `e2e` job). The backend test
suite uses PostgreSQL, not a file-backed SQLite database. E2E PostgreSQL is provisioned by
`docker-compose.test.yml` and published on port `5433` (`127.0.0.1:5433`).

If the Docker daemon is not running, the mail and the search tests fail with connection
errors (`cURL error 7`, `TransportException`) — **environmental, not defects**: the same
failure set appears on the unmodified tree, and the CI, where the services are started by
the workflow, is green. With the daemon up, the full local suite is green
(measured 2026-10-21: 3240 passed, 4 skipped, 14387 assertions, 0 failures). Start Rancher
Desktop (or any Docker daemon) before a full local run and do not read a connection error as
a regression.

**`--parallel` has to come first.** `artisan test` forwards the options it does not know to PHPUnit, and Symfony's argument parser stops at the first unknown option — so `php artisan test --testsuite=Feature --parallel` loses the `--parallel` silently and PHPUnit refuses it with `Unknown option "--parallel"`. `--parallel --testsuite=Feature` runs.
