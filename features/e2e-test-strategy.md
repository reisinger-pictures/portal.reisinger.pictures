# E2E Test Execution Strategy

## Status: Current contract (reviewed 2026-09-24; shard split 2026-11-28)

This document describes the current Playwright setup in
`frontend/playwright.config.ts` and `.github/workflows/ci.yml`. Test counts and
individual feature coverage change with the suite; use
`npx playwright test --list` instead of relying on a stale count in this file.

## Test topology

The suite runs in two browser projects:

- `Desktop Chrome` (1920×950 viewport)
- `Mobile Chrome` (Galaxy A55 device profile)

`fullyParallel` is enabled. Local runs use two workers by default — the local
backend is `php artisan serve`, which serves one request at a time, so a higher
worker count only queues behind that slot (see "Shard maintenance" §3); CI uses
the matrix worker count described below. Each test has a 120-second timeout and the
whole run has a bounded 25-minute (`1500000` ms) global budget. CI retries a test
up to two times (`retries: 2`); local runs do not retry automatically.

### Explicit timeout decision (2026-09-25)

The completed CI run `36035927250` measured a 6m51s serial entry and a 17m09s
slowest parallel shard; the former 900000-ms cap stopped that shard with 26
tests not run. The generic doubling guideline would produce 34m18s from
17m09s, but the user-approved contract deliberately caps the whole run at
25 minutes (`1500000` ms), leaving 7m51s above the measured maximum. The
per-test budget remains `120000` ms. This is an explicit, auditable exception
to the generic doubling rule, not an inferred timeout: any change requires a
new CI measurement and explicit approval. The task board records the same
decision and the fact that no local Playwright evidence is being claimed.

### Shard split: stable path groups (2026-11-28)

The matrix has nine entries: four stable file groups per browser project plus
one serial entry. The groups are disjoint and exhaustive — each test belongs to
exactly one of them by its file path, so a new spec needs no matrix change and
cannot silently drop out of the suite.

2026-12-10: each of the eight project groups additionally splits via
`--shard=1/2|2/2` *within* the group (17 matrix entries including serial), halving
the slowest jobs for faster feedback now that the suite has grown well past the
counts below. Union completeness was measured per group via `playwright --list`
(185=93+92, 105=53+52, 83=42+41, 41=21+20 per device project). The serial entry
stays unsharded — its suites must run exactly once at `--workers=1`.

| Matrix entry | Project | Test count | Workers |
|---|---|---:|---:|
| Desktop (EA/Public) | Desktop Chrome | 50 | 2 |
| Desktop (Admin) | Desktop Chrome | 81 | 2 |
| Desktop (Client) | Desktop Chrome | 32 | 1 |
| Desktop (Photographer/Workspace) | Desktop Chrome | 80 | 2 |
| Mobile (EA/Public) | Mobile Chrome | 50 | 2 |
| Mobile (Admin) | Mobile Chrome | 81 | 2 |
| Mobile (Client) | Mobile Chrome | 32 | 1 |
| Mobile (Photographer/Workspace) | Mobile Chrome | 80 | 2 |
| serial (isolated suites) | Both projects | 56 | 1 |

The counts are `npx playwright test --list` output for the tree that introduced
the split (542 tests, 242 file/project pairs); they drift with the suite and are
orientation only.

```text
S = projects-board|production-board|project-clear-fields|brand-settings|billing-details|ea-booking-kinds|ea-signature-batch

EA/Public               --grep "admin/ea/|guest/|brand/|selection/" --grep-invert "$S"
Admin                   --grep "admin/" --grep-invert "admin/ea/|$S"
Client                  --grep "client/" --grep-invert "$S"
Photographer/Workspace  --grep-invert "admin/|client/|guest/|brand/|selection/|$S"
serial                  --grep "$S"
```

Every project-scoped entry adds `--project="Desktop Chrome"` or
`--project="Mobile Chrome"`; EA/Public, Admin, and Photographer/Workspace use
`--workers=2`, Client and serial use `--workers=1`.

Group rules:

- **EA/Public** is `admin/ea/` plus the guest-facing surfaces `guest/`,
  `brand/`, and `selection/`. The EA area alone is too small to occupy a shard,
  and the public pages are the lightest block in the suite; together they fill
  one two-worker entry.
- **Admin** is everything under `admin/` that is neither EA nor a serial suite.
- **Client** is exactly `client/` and runs with one worker. Checkout and quota
  flows react to parallel backend/database/runner load; commit `92221256`
  ("fix(e2e): stabilize checkout shard and payment verification") pinned them
  to a single worker for that reason. A dedicated entry gives them that worker
  without slowing an unrelated shard.
- **Photographer/Workspace** is defined by exclusion: everything outside the
  listed prefixes (`photographer/`, `crm/`, `auth/`, `delivery/` today). A new
  top-level directory is therefore covered without a matrix edit.
- The selection is prefix-based, not tag-based, because a path is the one
  attribute every spec has; the functional tags stay the axis for focused runs
  (`--grep @feature:<name>`), not for sharding.

The serial entry deliberately runs without a `--project` restriction so the
selected suites are offered to both browser projects; explicit project skips
remain authoritative. It covers seven files:

- `frontend/tests/e2e/admin/boards/projects-board.spec.ts`
- `frontend/tests/e2e/photographer/production-board.spec.ts`
- `frontend/tests/e2e/admin/boards/project-clear-fields.spec.ts`
- `frontend/tests/e2e/admin/settings/brand-settings.spec.ts`
- `frontend/tests/e2e/admin/commerce/billing-details.spec.ts`
- `frontend/tests/e2e/admin/ea/ea-booking-kinds.spec.ts`
- `frontend/tests/e2e/admin/ea/ea-signature-batch.spec.ts`

The first four use Playwright serial mode; billing-details is isolated because
it writes global settings. `ea-booking-kinds` writes the brand-wide booking-kind
list as one PUT, so two parallel projects would overwrite each other's newly
created kind; the spec skips Mobile Chrome itself (`test.skip` with an
`isMobile` predicate) and therefore runs exactly once in the serial entry.
`ea-signature-batch` signs every complete month of its booking year
brand-wide with no way to lift a signature (D-136), so it must not lock
months for the EA/Public shard running beside it; in the serial entry's
database no other EA booking spec writes, and #404 leaves no future booking
year for its fixture. This is a scheduling constraint for known shared
state, not permission for new tests to depend on one another or share
fixtures.

Measurement base (run `46183016669`, green) for the split that this replaces:

| Entry (old) | Wall time | Workers |
|---|---:|---:|
| Desktop 1/3 | 6m55s | 2 |
| Desktop 2/3 | 8m59s | 1 |
| Desktop 3/3 | 5m49s | 2 |
| Mobile 1/3 | 5m30s | 2 |
| Mobile 2/3 | 8m04s | 1 |
| Mobile 3/3 | 5m59s | 2 |
| serial | 4m13s | 1 |

`--shard` splits by file order, not by runtime: the two single-worker entries
happened to receive the checkout-heavy third of the file list, which is why two
entries ran ~3m30s longer than the rest for an equal share of files. The
per-test evidence for the new split comes from the `Desktop (1/3)` job log of
that run (`gh run view 46183016669 --log --job=141096631010`): 80 selected
tests, 80 passed in 5.3 min at two workers, and the sum of the per-test
durations Playwright reported is 625 s — 7.8 s per test serial-equivalent.
Files without a reported duration are costed at that average. Expected load per
entry:

| Entry | Load (serial-equivalent) | Workers | Expected wall time |
|---|---:|---:|---:|
| EA/Public | ~357 s (24 of 50 tests measured) | 2 | ~3.0 min |
| Admin | ~660 s (57 of 81 tests measured) | 2 | ~5.5 min |
| Client | ~250 s (estimated) | 1 | ~4.2 min |
| Photographer/Workspace | ~625 s (estimated) | 2 | ~5.2 min |
| serial | 4m13s measured for 27×2 tests; now 28×2 | 1 | ~4.4 min |

The spread is ~3.0 min to ~5.5 min against a median of ~4.7 min (+17 % for the
slowest entry), down from 5m30s–8m59s against a median of 6m27s (+39 % for the
slowest old entry).

These are estimates derived from one measured job, not a forecast: the first CI
run of this matrix replaces them, and the matrix is re-balanced only on that
measurement (see "Shard maintenance").

## Functional tag-based execution

Tests are categorized by criticality and scope using Playwright's native
singular `tag` option. The option accepts a string or a string array; `tags` is
not a valid test option.

| Tag | Meaning | When to run |
|---|---|---|
| `@smoke` | Critical path such as login, guest access, and basic CRUD | After every code change |
| `@regression` | Broader functional regression coverage | Before deployment and in the full CI run |
| `@feature:<name>` | Feature-specific selection | While changing that feature |
| `@mobile` | Device-specific behavior | With the relevant functional tag on mobile coverage |

New E2E tests must include at least one **functional** tag (`@smoke`,
`@regression`, or `@feature:<name>`). Legacy untagged tests remain part of the
full suite until they are tagged; they are not silently included in a feature
grep. `@smoke` coverage must execute on Desktop Chrome. A desktop-only smoke
test may explicitly skip Mobile Chrome. Device-specific tests use `@mobile` in
addition to their functional tag; `@mobile` alone is not a functional tier.

### Adding a tag

```typescript
import { test } from '@playwright/test';

test('critical path test', {
    tag: ['@smoke', '@feature:auth'],
}, async ({ page }) => {
    // ...
});
```

Tags are additive, but `--grep @feature:auth` selects tests carrying that tag;
it is not a reason to run untagged tests. A failed focused run can be repeated
with `pnpm test:e2e:failed`, but an agent gets at most three fix attempts. After
three unsuccessful attempts, stop and report the logs and root-cause analysis
instead of entering an unbounded retry loop.

## FTP upload-event coverage (`@feature:ftp-import`)

`frontend/tests/e2e/photographer/ftp-import-event.spec.ts` is the contract
holder for D-36's "no button press" path: it puts a JPEG into the configured
inbox root (`FTP_STORAGE_PATH`, absolute in both stacks), posts the
SFTPGo-shaped upload event with the shared secret from `FTP_EVENT_SECRET`, and
then asserts — after one reload of the gallery, with the browser kept off the
dashboard so the card's catch-up import cannot mask a broken trigger — that the
photo is in the target gallery and that the source file has left the inbox
(moved, not copied). It deliberately proves **event → import → gallery**, not
the FTPS transport (`tests/scripts/ftp-transport-test/`); no SFTPGo delivers the
event in CI, because the service container cannot reach the job's backend, so
the spec sends the event itself. Both the backend and the spec read
`FTP_EVENT_SECRET` and `FTP_STORAGE_PATH` from the E2E job's environment, so a
mismatch cannot make the spec pass against a differently configured backend.

## Commands and workflow

### Local development

```bash
cd frontend
pnpm test:e2e:smoke                         # after every code change
pnpm test:e2e:grep @feature:checkout        # feature-focused run
pnpm test:e2e                               # full pre-deployment run
pnpm test:e2e:failed                        # reproduce the last failed tests
```

Without `VITE_API_PROXY` the Vite proxy targets `https://portal.test` and
needs Valet/Herd. Under CI the `webServer` block is not used: the workflow
starts its own backend on 8000 and its own Vite on 4321.

The default local integration path is the isolated backend started by
`scripts/e2e-up.sh`, backed by the PostgreSQL 16 test service in
`docker-compose.test.yml` (`portal_db_test`, host port `5433`) and the test
Meilisearch service. The E2E database is distinct from the developer's local
`portal_db`; never point Playwright at that working database. After the normal seed, that setup explicitly runs
`Database\Seeders\E2ELocationSeeder` from the checked-in
`backend/database/fixtures/e2e-locations.json` fixture, then flushes and imports
the `Location` Scout index. This supplies the stable Salzburg/Graz/Linz contract
for location E2E specs without network access in `DatabaseSeeder` or production
startup.

That database and port are shared within the user's machine session — every
worktree of that user reaches the same containers — and `migrate:fresh`
destroys state a concurrent run depends on. `scripts/e2e-up.sh`
therefore takes a reset lock (`scripts/e2e-lock.sh`) before the reset and holds
it until its `artisan serve` process ends; a second starter fails with a message
naming the holder's PID instead of resetting the database under the running
suite (`E2E_LOCK_WAIT_SECONDS` waits instead of failing). Because every finished
run leaves a lock file with a dead PID, the stale-reap path is the normal one: it
is serialized under a guard and re-checks the observed lock content before
deleting, so N starters that see the same dead PID still produce exactly one
winner (`tests/infrastructure/e2e-lock-contract.sh`). Playwright probes
readiness with `GET /api/ping` — a real API answer from the application, not a
bare port check — so a foreign listener on :8001 cannot satisfy it.

### CI and deployment

CI runs the full nine-entry E2E matrix on pushes and on normal same-repository
pull requests. Dependabot's `pull_request` event is intentionally skipped for
the secret-dependent E2E job and its aggregate gate because that event has no
usable repository secrets; the push run on the same head SHA is the sole
authoritative `CI gate (push)`. Fork pull requests are also skipped because
their secrets are not available, while normal same-repository PRs remain
fail-closed. A deployment requires the full suite; `@smoke` is the fast local
post-change check, not a replacement for the CI matrix. Every fresh CI E2E
matrix database runs the same explicit, offline location-fixture seeder and Scout
import before the backend server starts.

The E2E job runs in the tag-pinned `ghcr.io/reisinger-pictures/portal-e2e`
image (the concrete version tag `1.65.1` is maintained in `ci.yml`; the job
never pulls `latest`) and installs the current application dependencies on the
mounted workspace. That tag is the **resolved** `@playwright/test` version from
`frontend/pnpm-lock.yaml` (`e2e-image.yml` reads the lockfile, not the range
floor of `frontend/package.json`); `ci.yml` carries the same number as the
consuming pin, and `tests/infrastructure/verify-playwright-version.sh` fails
closed when the two drift apart. Four places carry it, not
three — the rule and its evidence are in
`infrastructure/28-ci-test-image.md`. The image supplies the environment and
browser; it never supplies application code, `node_modules`, or `vendor`. The
namespace is the
GitHub org that owns this repository, which is also where `e2e-image.yml`
publishes. This records the configured tag only; it does not assert that the
published GHCR image has been freshly rebuilt or is currently available. A tag
is a mutable pin, so artifact freshness is not visible in the pin: it is
enforced separately by `tests/infrastructure/verify-image-freshness.sh`
(`MAX_IMAGE_PIN_AGE_DAYS`, 14 days — `deployment/image-pin-freshness.md`).

## Test isolation and security rules

- Tests must use real login, navigation, and form flows or the API-based
  `E2ESessionHelper`; injecting application state or `localStorage` with
  `page.evaluate()` or `addInitScript` is forbidden. A documented external
  provider-widget stub, such as the Turnstile test renderer, is a separate
  boundary exception and must not seed application storage.
- Test fixtures must be dynamic and isolated. Never hard-code shared users,
  gallery names, order IDs, or credentials, and always clean up resources in
  `test.afterEach()`.
- Internal API route mocks are forbidden in E2E tests. This includes CRUD,
  authentication/authorization, status/failure fixtures, and configuration
  responses under `/api/*`; use real backend/test fixtures or component/
  integration tests for those states. Only an explicitly documented external
  provider/widget boundary (for example Turnstile or a documented provider
  widget) may be replaced as an external integration stub, and it must not seed
  application storage.
- CI never uploads Playwright HTML reports, `test-results`, traces, screenshots,
  or videos. They can contain browser storage, cookies, request data, or PII.
  CI uses the list reporter and retains only a sanitized step summary. Local
  HTML reports and traces remain local; tracing is opt-in with `PW_TRACE=1`.

## Card-testing and Turnstile flow

The `@feature:card-testing` E2E flow (the tag name is legacy; the specs cover
checkout risk gating, not a card form) exercises the risk-triggered Turnstile
path with documented test/dummy values and can be selected with
`npx playwright test --grep @feature:card-testing`. Turnstile is **fail-closed
only while it is active**, meaning both the site key and secret are configured
and a challenge is required. In that state a missing/invalid token or
verification failure rejects the checkout and no payment attempt is created. If
the configuration is missing, Turnstile is intentionally inactive and the other
checkout controls (validation, account age, limits, idempotency, and the
payment-attempt identity checks) still apply. Missing configuration must not be
described as a Turnstile failure.

## Shard maintenance

The selection is defined by file path, not by `--shard`. A matrix entry may only
change on a current measurement:

1. Measure every entry of the last run (wall time and the per-test durations
   Playwright reports) and compare the parallel entries with each other.
2. Acceptance: no parallel entry more than ~20 % above the median of the
   parallel entries. A short entry is harmless — it wastes one runner but does
   not extend the run — so the ceiling applies only upwards.
3. Worker counts stay between 1 and 2. Eight-worker local full runs produced
   twelve distributed 5-s locator timeouts; two workers ran the EA and smoke
   selections green. Raising workers is a change to the load model, not a
   balance fix, and needs its own measurement.
4. The Client entry keeps `--workers=1` (see the group rules above). If its
   selection grows, prefer moving non-checkout specs to another group over
   adding a worker.
5. Re-balance by moving a whole path prefix between groups, never by
   re-introducing `--shard` and never by splitting a single spec file across
   entries.
6. The dedicated serial entry stays: it carries the board suites, the global
   settings writer `billing-details`, the brand-wide list writer
   `ea-booking-kinds`, and the brand-wide month signer `ea-signature-batch`.

The `1500000` ms global timeout is a bounded CI budget, not an SLA, and the
per-test budget stays `120000` ms. The explicit 25-minute decision and its
exception to the generic doubling policy are recorded above; the former
`900000` ms cap was hit by the slowest parallel shard in completed run
`36035927250` (17m09s, with 26 tests not run), so it was replaced with the
25-minute budget. Keep the selection in this document and in
`features/infrastructure/28-ci-test-image.md` in sync with `ci.yml` after a
measured change.

## Owner Decisions

### D-8: Admin E2E organization

Organize `frontend/tests/e2e/admin/` by domain like the other domain directories, and treat that reorganization as a separately planned task rather than incidental cleanup. See [E2E test strategy](e2e-test-strategy.md).

### D-10: Main-scoped E2E dialogs

Keep E2E dialog locators scoped to `<main>`; a dialog outside that landmark is fixed in its rendered structure, not by weakening the test scope.
