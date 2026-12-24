# Backend database and test mechanics — detail

Read this **when seeding/migrating, running parallel tests, or using the
smoke/feature groups**. The STRICT seeding and migration policies stay in
`backend/AGENTS.md`; all commands below run from `backend/` unless stated.

## Parallel testing (PostgreSQL)

- PostgreSQL is the canonical backend test database, configured by
  `DB_CONNECTION` and `DB_*` (`backend/.env.ci` in CI and the local backend
  environment for developer runs).
- `php artisan test --parallel` creates a separate PostgreSQL database for
  each ParaTest worker; the role must be allowed to create databases. Never
  point parallel runs at a database the role cannot safely create and drop
  worker databases in.
- `RefreshDatabase` migrates each worker database and isolates test data
  within that worker. Parallel workers must not share one database.
- Scoped runs use `php artisan test --filter <TestClass>` and create no worker
  databases.
- The SQLite tuning keys in `config/database.php` (`busy_timeout`,
  `journal_mode`, `synchronous`, `transaction_mode`) apply only when SQLite is
  explicitly selected; they do not affect the PostgreSQL suite
  (`backend/tests/Unit/Support/SqliteConnectionTuningTest.php`).

## Test groups — smoke and feature runs

`php artisan test` stays the backend quality gate in CI and before
deployment; locally only focused runs (`php artisan test --filter=<class>`)
execute. The groups' contents and the local services they need are documented in
[`features/tech/04-testing-guidelines.md`](../../features/tech/04-testing-guidelines.md).

```bash
composer test:smoke                            # tagged subset, no Meilisearch/Mailpit needed
php artisan test --group=smoke                 # same group, stock environment
composer test:feature                          # tests/Feature in parallel, config:clear first
php artisan test --parallel --testsuite=Feature
```

- The `smoke` group is a **subset** of existing tests tagged `#[Group('smoke')]`
  on the method: a tag adds no test method and changes no assertion, and every
  tagged test asserts real behaviour. A tagged test that turns flaky is removed
  and reported — never retried into the group.
- Neither narrow run replaces the full suite: `tests/Feature` contains no
  `tests/Unit` coverage, and only `php artisan test` covers everything.
- **`--parallel` has to come first.** `artisan test` forwards unknown options,
  and Symfony stops at the first unknown option, so `--testsuite=Feature
  --parallel` silently loses `--parallel`. Use `--parallel --testsuite=Feature`.

## E2E locations

- `DatabaseSeeder` stays network-free and does not load E2E locations. Fresh
  E2E databases use `E2ELocationSeeder` plus the Scout location-index commands
  from `scripts/e2e-up.sh` (repository root) or `.github/workflows/ci.yml`.
  Never call `app:import-locations` from the standard seed or production
  startup.
