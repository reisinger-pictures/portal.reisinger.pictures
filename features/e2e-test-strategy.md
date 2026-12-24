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

The matrix has twenty-two entries: four stable file groups per browser project
(each additionally split via `--shard`, see below) plus one serial entry and
one EA state-shard entry (#432). The groups are disjoint and exhaustive — each
test belongs to exactly one of them by its file path, so a new spec needs no
matrix change and cannot silently drop out of the suite.

2026-12-10: each of the eight project groups additionally splits via
`--shard=1/2|2/2` *within* the group (18 matrix entries including serial and the
state shard), halving the slowest jobs for faster feedback now that the suite has
grown well past the counts below. Union completeness was measured per group via
`playwright --list` (167=84+83, 119=60+59, 93=47+46, 41=21+20 per device project).
The serial entry stays unsharded; its remaining suites need one shared,
browser-visible brand-settings surface and run at `--workers=1`.

2026-12-11 (#460): the EA/Public groups (both devices) split further via
`--shard=1/4|2/4|3/4|4/4` (22 matrix entries in total), re-partitioning the
same file lists after shard 1/2 ran 7m43s (Desktop) / 9m11s (Mobile) in CI
48877714936 while its siblings finished in ~6m / ~4.7m. The other groups keep
`--shard=1/2|2/2`.

### State shard: irreversible month state (#432)

A month is a shared, irreversible resource: closing it (`EaMonthlyReport.status =
closed`), signing its monthly PDF, or assigning the year-wide `r` number series
cannot be undone, and every later spec in that month observes the result.
Measurements that forced this split: `ea-signature-upload` failed with
`signature.signed_pdf === true` although it expects an untouched month;
`ea-month-close-receipts` was blocked by the `SV-9225` quarter check that other
specs create in June; month collisions exist in 5 (4 specs), 3 (4 specs) and
11 (3 specs).

The matrix therefore has a dedicated `EA (Monatszustand)` entry (own job → own
database, `--workers=2`) containing `ea-month-close`,
`ea-month-close-receipts`, `ea-monthly-signature-upload`,
`ea-signature-upload`, `ea-closing-preparation`, `ea-export`, `ea-year-pdf`,
`ea-year-report-link` and the explicit flow `ea-month-irreversibility`. Those
specs are grep-inverted in all EA/Public entries; the union over the whole
matrix still equals the full suite (measured 2026-12-10, see below). Everything
else keeps running in parallel — the state split does not weaken any assertion,
it only gives irreversible writers their own database.

**Named test locks (Playwright ≥1.63).** The state shard no longer serializes
the whole job with `--workers=1`. Playwright 1.63 introduced test locks: tests
that declare the same `lock` never run concurrently, across files, workers and
projects, while every other test keeps running in parallel. `test.details.lock`
is typed in `node_modules/playwright/types/test.d.ts:2789`
(`lock?: string | string[]`), `test.describe('…', {lock}, …)` is documented at
`:3141`, `test.describe.configure({lock})` is supported since 1.64, and 1.65
adds the built-in `-exclusive-` lock (`:2898`). Declaring a
lock on a single test is the same mechanism:
`test('…', {lock: 'ea-month-2026-09'}, …)`.

Locks are named after the **shared resource**, not the spec:
`ea-month-<year>-<MM>` for any test that writes or asserts bookings, receipts,
close state or signatures of a month, and `ea-number-series-<year>` for the
year-wide `r`/`NE` number series (`ea-closing-preparation`, `ea-export`). A test
may hold several locks (`lock: [...]`). Two tests in different months may run
side by side; two tests in September may not. The lock is a **mutex** against
concurrent access; the reset endpoint below is the answer to **accumulated**
state between runs. Neither replaces the other.

The separate matrix job stays: each job gets its own PostgreSQL database, so
locks are not needed *between* jobs — but they are needed *inside* a job, where
two workers of the same project and both browser projects otherwise meet on one
server state. `fullyParallel: true` in `frontend/playwright.config.ts:19` is the
precondition for the lock to serialize only its tests instead of the whole file.


`testIsolation: 'on'` (fresh browser context per test) does not help here: it
isolates the browser, not server state. The durable follow-up is an E2E-only
`/test/ea/reset-month|reset-year` endpoint (local/testing only, like
`/test/ea/sign-document`) so specs become order-independent and locally
repeatable without `migrate:fresh`.

**Reset seam (2026-12-10).** `POST /api/test/ea/reset-month` (`{year, month}`)
and `POST /api/test/ea/reset-year` (`{year}`) now exist behind the same
`local`/`testing` registration and a controller-level environment guard. The
reset deletes the current brand's bookings (including soft-deleted ones),
receipts and their stored files/OCR rows, monthly row, signature and the
close-gate inputs of the period — warehouse entries, travel trips, hours and
invoice preparations (the preparation is month-scoped when the reset names a
month) — and unbooks any asset-year row that pointed at a deleted booking
while keeping the row itself (`ea_entry_id` cleared, `status = planned`,
`booked_at` cleared); database rows are deleted in one transaction and stored
files are deleted right after the commit, so a storage failure can orphan files
whose rows are already gone; a second call is a 200 with zero counters. Neighbour
months and other brands are untouched
(`backend/tests/Feature/Ea/EaTestStateResetApiTest.php`). The E2E helper is
`frontend/tests/e2e/helpers/EaMonthResetHelper.ts`; `ea-month-close.spec.ts`
resets its February in `beforeEach`, so the month no longer depends on
`migrate:fresh` between runs.

**Explicit irreversibility flow.** `ea-month-irreversibility.spec.ts` is the
state shard's one locked test with named `test.step`s for one exclusive month:
booking without a receipt → missing-receipt blocker → receipt upload → signed
monthly PDF closes the month → second close is idempotent (same `closed_at`) →
a new booking is allowed and marks the month dirty per D-136, after which the
close endpoint refuses with `stale_proof`. It is deliberately **one** test, not
four `.serial` tests: the flow is inherently sequential, and the month lock
belongs to the whole flow. `features/ea/05-ui.md` and
`06-api-contracts.md` define this dirty-not-blocked behaviour; the suite proves
the shipped contract, not a write lock.

**Month ownership registry.** `frontend/tests/e2e/admin/ea/ea-month-ownership.ts`
is the source of truth for the shard's `(year, month)` claims. `Vitest`
(`src/logic/__tests__/e2eMonthOwnership.test.ts`) parses the spec contents,
compares both directions, checks the matrix `--grep` and all four
`--grep-invert` entries, and fails on a duplicate `(year, month)`. The existing
state-shard collision on February was resolved by moving
`ea-closing-preparation` to May; every shard month is now unique: February
(`ea-month-close`), March/July/August/October
(`ea-monthly-signature-upload`), April and June
(`ea-month-close-receipts`), May (`ea-closing-preparation`), September
(`ea-signature-upload`), November (`ea-export`), December
(`ea-month-irreversibility`); the two year-PDF specs own no month. Parallel EA
specs may still share a calendar month because every matrix job has its own
database and locally the reset helper addresses repetition; the guard
deliberately covers the irreversible owners, where a collision actually leaks
into a later run. The spec-side locks use the same month names, so a shard
collision would also be a lock collision.

**Kanban retrospective (2026-12-10).** The serial grep used to hold
`projects-board|production-board|project-clear-fields` purely because of the
shared board state. With named locks the distinction is measurable:

- `projects-board.spec.ts` and `production-board.spec.ts` replace their
  file-level `test.describe.configure({mode: 'serial'})` with
  `lock: 'board-workflow'`. They still create/move/delete cards on the same
  brand-wide entity (`features/b2b/11-kanban-board.md`, D-137), so they must not
  overlap — but a lock expresses exactly that without serializing the whole
  job. They now run in the Admin and Photographer parallel entries with
  `--workers=2`; those are separate jobs with separate databases.
- `workflow-shared-name.spec.ts` and `workflow-unified.spec.ts` mutate the same
  `workflow_items` entity on both tracks, so they hold the same
  `board-workflow` lock. They were already in the Admin parallel entry.
- `project-clear-fields.spec.ts` is a **separate file** with one self-contained
  test: it creates its own project through the API and clears only that
  project's fields, so `mode: 'serial'` was meaningless for a single test. It
  drops the serial mode, keeps the `board-workflow` lock, and runs in the Admin
  parallel entry.
- `brand-settings` and `billing-details` stay in the serial entry. They write
  and reset the same brand-wide settings surface (bank/legal details and the
  pricing overlay) and a reset between another file's save and assertion would
  fail; the in-process `GlobalSettingsLock` only covers the pricing overlay,
  and readers outside these files do not declare it. Finding: keep
  `--workers=1` for this pair, do not split it.
- `ea-booking-kinds` stays: it writes the brand-wide booking-kind list with a
  full-list `PUT`, so two concurrent writers overwrite each other, and the flow
  is desktop-only. No lock can protect the readers that do not declare it.
- `ea-signature-batch` stays and needs its own **database**, not merely a lock:
  `sign-all` signs every complete month of the year and there is no endpoint to
  lift a signature. A lock would serialize it but leave the signed months for
  every later test in the same job. That is the line between concurrency
  (lock) and accumulation (own DB or reset), and it is why this spec keeps its
  isolated entry while the board specs leave it.

The serial entry therefore keeps only the four remaining suites at
`--workers=1`; the two board files moved into the parallel entries, and the
union below still equals the full suite.


| Matrix entry | Project | Test count | Workers |
|---|---|---:|---:|
| Desktop (EA/Public) | Desktop Chrome | 167 | 2 |
| Desktop (Admin) | Desktop Chrome | 119 | 2 |
| Desktop (Client) | Desktop Chrome | 41 | 1 |
| Desktop (Photographer/Workspace) | Desktop Chrome | 93 | 2 |
| Mobile (EA/Public) | Mobile Chrome | 167 | 2 |
| Mobile (Admin) | Mobile Chrome | 119 | 2 |
| Mobile (Client) | Mobile Chrome | 41 | 1 |
| Mobile (Photographer/Workspace) | Mobile Chrome | 93 | 2 |
| serial (isolated suites) | Both projects | 20 | 1 |
| EA (Monatszustand) | Both projects | 38 | 2 |

Measured 2026-12-10 with #432 (`--list` per entry): the matrix sum is
**898 = 898** against `npx playwright test --list`, including the new
`ea-month-irreversibility` flow. The raw number fell from 902 to 898 because the
flow is one test instead of three, and the board specs moved from the serial
entry into the Admin/Photographer entries.

The counts are `npx playwright test --list` output for the matrix as of
2026-12-10 (#432); they drift with the suite and are orientation only. Each
project/workspace group is additionally split within the group — EA/Public
via `--shard=1/4|2/4|3/4|4/4` (#460), the others via `--shard=1/2|2/2` — so the
per-job numbers are about a quarter (EA/Public) or about half (others).

```text
S = brand-settings|billing-details|ea-booking-kinds|ea-signature-batch
M = ea-month-close|ea-month-close-receipts|ea-monthly-signature-upload|ea-signature-upload|ea-closing-preparation|ea-export|ea-year-pdf|ea-year-report-link|ea-month-irreversibility

EA/Public               --grep "admin/ea/|guest/|brand/|selection/" --grep-invert "$S|$M"
Admin                   --grep "admin/" --grep-invert "admin/ea/|$S"
Client                  --grep "client/" --grep-invert "$S"
Photographer/Workspace  --grep-invert "admin/|client/|guest/|brand/|selection/|$S"
serial                  --grep "$S"
EA (Monatszustand)      --grep "$M"
```

Every project-scoped entry adds `--project="Desktop Chrome"` or
`--project="Mobile Chrome"`; EA/Public, Admin, Photographer/Workspace and the EA
state shard use `--workers=2`, Client and serial use `--workers=1`.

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
remain authoritative. It covers four files — the board specs left it in #432
and now run in the parallel entries under `lock: 'board-workflow'`:

- `frontend/tests/e2e/admin/settings/brand-settings.spec.ts`
- `frontend/tests/e2e/admin/commerce/billing-details.spec.ts`
- `frontend/tests/e2e/admin/ea/ea-booking-kinds.spec.ts`
- `frontend/tests/e2e/admin/ea/ea-signature-batch.spec.ts`

Of these, only `brand-settings` uses Playwright serial mode;
`billing-details` is isolated at `--workers=1` because it writes global
settings. `ea-booking-kinds` writes the brand-wide booking-kind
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

## Visual golden gate (#477)

A curated pilot set of stable screens is gated by checked-in Playwright
`toHaveScreenshot` baselines. The non-gating review captures stay in the
ui-review harness (`ui-screenshots.spec.ts`, gitignored output); the gate is
its own spec (`frontend/tests/screenshots/golden-gate.spec.ts`) and reuses the
manifest routes, seeds and navigation by name (`golden-routes.ts` →
`ui-review.config.ts`), so a reviewed screen and a gated screen cannot drift
into different login/seed behaviour.

- **Pilot set:** `login` (anonymous landing), `dashboard` (admin landing,
  empty) and `ea-einstellungen` (EA settings). The ui-review manifest is the
  selection basis; the gated set is curated, not everything that renders.
- **Determinism:** fixed viewport/`deviceScaleFactor` from the project,
  `locale: de-DE` and `timezoneId: Europe/Vienna` pinned in
  `playwright.screenshots.config.ts`, the browser clock frozen to
  `GOLDEN_CLOCK` before the app boots, animations disabled and the caret
  hidden. Environment-dependent text is masked per route (`mask` in
  `golden-routes.ts`), never absorbed by the tolerance.
- **Tolerance:** `maxDiffPixelRatio: 0.01` (1 % of pixels); everything else is
  compared exactly.
- **Platform:** baselines are Linux/`portal-e2e` renders. They are
  platform-stamped and must only be generated inside the CI image
  (`ghcr.io/reisinger-pictures/portal-e2e:1.65.1`, the tag the E2E job pins);
  a macOS render is not a valid baseline.
- **Baselines:** `frontend/__screenshots__/{projectName}/{name}.png`, checked
  in. A missing baseline is a CI failure: `updateSnapshots: 'none'` unless
  `UPDATE_GOLDENS=1`, the local-only re-baseline switch that CI never sets.
- **CI:** one `Visual goldens` matrix entry in the E2E job (desktop-only, one
  worker) runs the spec against that job's backend and dev server; it is not
  sharded and does not run in the other entries.
- **Re-baseline process:** generate with `UPDATE_GOLDENS=1` inside the
  portal-e2e image, inspect every changed image, and commit the baselines with
  the change that caused them, listing each changed file and its reason in the
  commit/PR. A baseline change without that list is a finding; a suite-wide
  rubber-stamp refresh is the failure mode this gate exists to prevent.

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
npx playwright test --grep @feature:checkout # focused local run (changed code only)
npx playwright test path/to/touched.spec.ts  # focused local run (touched specs)
npx playwright test --last-failed            # reproduce the last failed tests
# CI only: pnpm test:e2e:smoke, pnpm test:e2e (full pre-deployment run)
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

CI runs the full twenty-two-entry E2E matrix on pushes and on normal same-repository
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
6. The dedicated serial entry stays: it carries the brand-settings surface
   and the global settings writer `billing-details`, the brand-wide list writer
   `ea-booking-kinds`, and the brand-wide month signer `ea-signature-batch`.
   The board suites left it in #432 and run in the parallel entries under
   `lock: 'board-workflow'`.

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
