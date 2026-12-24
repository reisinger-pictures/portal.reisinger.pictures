# Quality gates and E2E — detail

Read this **when writing or fixing tests, or running a quality gate**. The
invariants stay in the root `AGENTS.md` (§3, §7) and `frontend/AGENTS.md`;
[`DoD.md`](../../DoD.md) is the human-readable Definition of Done — do not
redefine it elsewhere.

Commands run from the directory stated; `pnpm` commands need `frontend/`,
`php artisan`/`composer` commands need `backend/`, `ratchet` and
`./scripts/...` run from the repository root.

## Test obligations

- Backend changes require PHPUnit feature/unit tests.
- Frontend logic changes require Vitest unit tests; frontend UI/component
  changes require Playwright E2E tests.
- Bug fixes require a regression test reproducing the bug.
  Refactoring/dead-code removal may omit tests when justified in the change
  record.
- Do not add `eslint-disable`, `@ts-ignore`, or `any`.
- Do not begin new work with failing or flaky tests. Diagnose and fix existing
  failures, or record an explicitly accepted risk in the appropriate
  feature/security document.

## Quality gates

- Frontend gate (`cd frontend`): `pnpm lint:fix && pnpm build`. The build
  includes TypeScript (via the `prebuild` `tsc -b --force`) and i18n checks;
  a standalone `tsc -b` is optional diagnosis, not a replacement.
- Local test runs are **focused**: only new tests and tests covering changed
  code (`pnpm vitest run <file>`, `php artisan test --filter=<class>`,
  `npx playwright test <spec>` or `--grep @feature:<name>`). Full suites are
  expensive and disturb shared local services, so `pnpm test:run`,
  `php artisan test`, `composer test:feature`, `pnpm test:e2e:smoke` and full
  `pnpm test:e2e` run in CI only (full E2E also before deployment).
- Backend gate in CI (`cd backend`): `php artisan test` with the existing suite
  green (see `backend/AGENTS.md` and `docs/agents/backend-db-and-tests.md`).
- `sh scripts/gates.sh fast` (repository root) runs the frontend gate, the
  Pint check (`backend/vendor/bin/pint --test`) and `git diff --check`; it
  never runs a test suite. `gates.sh full ...` is CI-only.

## E2E (Playwright) rules

- Every new Playwright test uses the singular `{ tag: [...] }` option and at
  least one functional tag: `@smoke`, `@regression`, or `@feature:<name>`.
  `@mobile` is an additional device-scope tag, not a functional tag. Legacy
  untagged tests remain in the full suite.
- Run locally only the E2E specs covering changed code (`cd frontend`):
  `npx playwright test --grep @feature:<name>` or the touched spec files.
  `pnpm test:e2e:smoke` and full `pnpm test:e2e` are CI-only (full E2E also
  before deployment); a focused run does not replace the full pre-deployment
  suite. Re-run failures with `npx playwright test --last-failed`.
- For test fixes, document the intended contract first, then fix/write backend
  tests, frontend unit tests, and E2E tests in that order where applicable.
- Stop after three unsuccessful attempts to fix a failing test. Return the
  evidence and root-cause analysis instead of continuing a retry loop.
- Keep E2E locators scoped to semantic landmarks such as `<main>`. If a dialog
  is outside the scoped landmark, fix the rendered structure; do not weaken
  the scope ([contract](../../features/e2e-test-strategy.md#d-10-main-scoped-e2e-dialogs)).
- Flaky tests are always fixed and never accepted as a risk. Document a flake
  in the spec header with file, test name and cause; after three failed fixes,
  deliver the root-cause analysis instead of another retry loop. A rule change
  that requires a Ratchet raise uses `ratchet baseline raise --reason` and is
  justified in the commit.
- When reporting a test failure, state what failed, cite the relevant
  logs/DOM evidence, name the inferred root cause, and connect the proposed
  fix to it.
