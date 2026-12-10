# AI Operating Guidelines & Engineering Rules

## 1. Language and role

- Treat the user as a senior technical peer; do not address them as “Senior Architekt.”
- Code and documentation are in English. User-facing UI is in German. Mixed-language configuration and established German terms are allowed.

## 2. Documentation boundary (STRICT)

> **`AGENTS.md` files contain only durable, actionable rules and instructions.** No status reports, decision rationales, audit evidence, history, completed work, TODOs, or implementation narratives. Durable product and system contracts and the decisions that bind them go to `features/`, open work to GitHub issues, and settled matters stay in git history. This file therefore contains rules only — they apply to any work in this repository.

## 3. Definition of Done and quality gates

[`DoD.md`](DoD.md) is the human-readable Definition of Done; do not duplicate or redefine it here. Its criteria are that tests exist and `features/` is current.

- Backend changes require PHPUnit feature/unit tests.
- Frontend logic changes require Vitest unit tests; frontend UI/component changes require Playwright E2E tests.
- Bug fixes require a regression test reproducing the bug. Refactoring/dead-code removal may omit tests when justified in the change record.
- Frontend quality gate: `pnpm lint:fix && pnpm build`. The build includes TypeScript and i18n checks; `tsc -b` is optional diagnosis, not a replacement.
- Backend quality gate: `php artisan test` with the existing suite green.
- Backend inner loop: `composer test:smoke` and `composer test:feature` from `backend/` shorten the loop but never replace the gate ([`backend/AGENTS.md`](backend/AGENTS.md)).
- Do not add `eslint-disable`, `@ts-ignore`, or `any`.

## 4. Documentation and task management

- `features/` is the durable desired state: architecture, data models, API contracts, feature specifications, and the decisions that bind them. Keep it current with system changes.
- **Open work lives in GitHub issues, not in a file.** One issue per actionable item; the title carries the finding ID when there is one (`[PAY-3] …`), the body carries the evidence and — for a decision-bound item — the exact decision needed. Close an issue with the commit that fixes it or the measured proof, and name that proof. Do not reintroduce a work-list file.
- **Security findings have a machine-readable registry:** [`ratchet.findings.json`](ratchet.findings.json), guarded by a monotonic ceiling in [`ratchet.config.jsonc`](ratchet.config.jsonc). An entry that is not `fixed` carries `owner` and `ticket`; the ceiling may only fall. A finding is never deleted to make a count move — `accepted` and `wontfix` stay visible. The human record stays in `features/security/`. On a fix set `status: fixed`, `status_since` and `regression_test`, then run `ratchet baseline update`; raising the ceiling requires `ratchet baseline raise --reason`. Run `ratchet check` before pushing — CI runs the same gate.
- **Fachbegriffe are defined in [`features/tech/10-terminology.md`](features/tech/10-terminology.md) and must be respected:** a term used in code, UI or documentation keeps the meaning defined there — do not silently redefine it. A new term gets a glossary row in the same change; the glossary is append-only under the `glossary-term-count` floor in [`ratchet.config.jsonc`](ratchet.config.jsonc) — adding a term raises the floor via `ratchet baseline update` in the same commit. Removing or renaming a term lowers the floor deliberately only, via `ratchet baseline raise --reason` justified in the commit — never as a drive-by.
- **Issue hygiene:** labels are `finding`, `severity:high`/`severity:medium`, `decision-needed`, `manual-check`. A `decision-needed` issue names the options and the consequence of each; a `manual-check` issue names the exact command or screen and is closed only with the measured result quoted. Close from the commit (`Closes #N`) when the commit is the proof. Do not open an issue for work that lands in the same change.
- Mark superseded contracts as superseded and fixed findings as fixed — never leave an old failure claim in the present tense.
- Evidence in durable docs must be verifiable: quote the referenced source when giving a line anchor, or cite a symbol; give a reproducible command for any reported number.
- A statement about how the code looks belongs to a **commit**, not a working tree: read it with `git show <sha>:<path>` (or `git show HEAD:<path>`) and name the commit. A statement anchored only in the working tree describes a state that no commit has.
- Do not begin new work with failing or flaky tests. Diagnose and fix existing failures, or record an explicitly accepted risk in the appropriate feature/security document.
- Do not place implementation status or session history in `features/`; keep it in the issue tracker or Git.

## 5. Engineering rules

- Always use `pnpm lint:fix` for local linting (plain `pnpm lint` is reserved for CI/PR checks). When reporting a test failure, state what failed, cite the relevant logs/DOM evidence, name the inferred root cause, and connect the proposed fix to it.
- Do not use multi-line regular expressions for code search-and-replace or Base64 to emit file contents. Any `patch.mjs` replacement must check that the target exists before replacing it, then verify the content changed and fail clearly otherwise.
- Money is stored and computed **only as whole cents** (`*_cents`, `int` in PHP, `integer`/`bigint` in the database). No floating-point or decimal money columns and no float money values, including in travel and asset models; round with integer arithmetic (`Money`/`bcdiv` helpers). This applies to every persisted amount, regardless of the source workbook's decimal presentation. Every money input and output a user reads — including backend-generated messages rendered in the UI — is German euro text; conversion happens only at the presentation boundary, never in storage, state or API payloads.

## 6. Agent roles and delegation

- The main agent plans and reviews with full project context; an implementer receives an isolated task, relevant files, and specific instructions.
- A `build` agent is an orchestrator, not an implementer. Except for small typo or policy edits in `AGENTS.md`, it works only on that file and directly referenced documentation. Delegate code, tests, templates, and component work to a `general` implementer. Visual review is done by the agent itself (method and checklist: the `ui-review` skill); every configured model is vision-capable, so there is no vision subagent — on hard visual calls re-read the image yourself. The project screenshot harness lives in `frontend/tests/screenshots/`.
- Delegate independent work in parallel when that reduces coordination cost without coupling the tasks.
- The shared pull/verify/commit/push process is defined by the `build-verify` skill; keep repository-specific commands and constraints here, not a duplicate workflow.

## 7. Testing and E2E (STRICT)

- Every new Playwright test uses the singular `{ tag: [...] }` option and at least one functional tag: `@smoke`, `@regression`, or `@feature:<name>`. `@mobile` is an additional device-scope tag, not a functional tag. Legacy untagged tests remain in the full suite.
- Run `pnpm test:e2e:smoke` after code changes, `cd frontend && npx playwright test --grep @feature:<name>` for feature work, and `pnpm test:e2e` before deployment. A focused run does not replace the full pre-deployment suite.
- For test fixes, document the intended contract first, then fix/write backend tests, frontend unit tests, and E2E tests in that order where applicable.
- Stop after three unsuccessful attempts to fix a failing test. Return the evidence and root-cause analysis instead of continuing a retry loop.
- Keep E2E locators scoped to semantic landmarks such as `<main>`. If a dialog is outside the scoped landmark, fix the rendered structure; do not weaken the scope ([contract](features/e2e-test-strategy.md#d-10-main-scoped-e2e-dialogs)).
- Flaky tests are always fixed and never accepted as a risk. Document a flake in the spec header with file, test name and cause; after three failed fixes, deliver the root-cause analysis instead of another retry loop. A rule change that requires a Ratchet raise uses `ratchet baseline raise --reason` and is justified in the commit.

## 8. Module instructions

Follow the module-specific `AGENTS.md` in addition to these repository-wide rules:

- [`frontend/AGENTS.md`](frontend/AGENTS.md) — React/Vite, frontend tests and quality gates, Tailwind, forms, and E2E conventions.
- [`backend/AGENTS.md`](backend/AGENTS.md) — Laravel tests, database setup/seeding, migrations, and parallel test database rules. The current migration frontier is recorded only in [`features/tech/07-architectural-decisions.md`](features/tech/07-architectural-decisions.md), AD-2. Add migrations only for unavoidable schema requirements.
- [`deployment/AGENTS.md`](deployment/AGENTS.md) — production deploy, dependency install, and post-deploy proof.
- [`admin.lrplugin/AGENTS.md`](admin.lrplugin/AGENTS.md) — Lightroom Classic Lua plugin scope and conventions.

## 9. Security

- Do not weaken established tenant isolation, authentication, upload validation, authenticated file delivery, server-authoritative pricing, or HTML-sanitization boundaries. Follow the applicable `features/` contract.
- The accepted dependency risk C8 is recorded in [`features/security/accepted-risks.md`](features/security/accepted-risks.md). Do not change its accepted boundary without a reviewed decision.

## 10. Optional CodeGraph index and Git hook

- `.codegraph/` is optional and machine-local; `.codegraph/.gitignore` is its only tracked file. Never commit the database or daemon files. A directory may exist without an initialized index; check with `codegraph status` before relying on it.
- The optional `.githooks/pre-commit` CodeGraph sync is best-effort and fails open. It is not an index-freshness guarantee or a commit gate. Local activation uses `git config core.hooksPath .githooks`.

## 11. Skills ownership

- Shared, repository-owned skills live in `~/dev/agents-skills/` and are registered globally. Do not copy those skills into project repositories.
- Third-party skill packs remain in their installer-managed locations. Keep skills that are genuinely specific to this repository in the project.

## 12. Deployment and sync (STRICT)

- `sync.sh` copies files; it does not build, restart containers, migrate, or seed. Migrations are deliberate, separate operations; follow `backend/AGENTS.md` for required seeding.
- Every deploy installs its dependencies, even without a `composer.lock` change: sync → `composer_init` → restart backend. Frontend: install the frozen lockfile after any lockfile change, then run `pnpm lint:fix && pnpm build`. `sync.sh` transfers the existing `dist/`, so `dist/index.html` must be newer than the latest frontend commit (compare in one timezone or as epoch values); a bundle hash proves transfer integrity, not freshness. Details: [`features/infrastructure/01-deployment.md`](features/infrastructure/01-deployment.md).
- Frontend `dist/` is static and needs no container restart. After syncing PHP changes, restart `portal_backend` so OPcache and the route/config caches load the new files. Recreate, rather than restart, after Compose runtime changes (`command`, `entrypoint`, `environment`, `volumes`, `user`).
- Idempotent setup of state outside the container belongs in the backend `command:` block, not in the deploy runbook: it runs at every start, fails closed (`|| exit 1`) with a named `FATAL` line, and is harmless on rerun. Remove the manual runbook step when the start step lands; do not keep both.
- Deploy order is sync → required restart/recreate → health check and a request exercising the changed behavior. Require green full CI for the exact pushed head. For an auto-merged Dependabot head, use the [matching-tree/green-branch-run exception](features/infrastructure/28-ci-test-image.md#d-34-ci-evidence-for-auto-merged-dependabot-heads).
- Before a deploy that touches `base_price` (or any other licence money key), run `./scripts/check-license-pricing.sh --expect=base_price=14900`; production is 14900 cents, deliberately not the seeder's 8000. Before production seeding run `./scripts/check-seeded-settings.sh` ([settings](features/infrastructure/28-settings-key-meaning.md)). Before a deploy changing asset origins, Stripe or inline styles run `./scripts/check-csp-policy.sh`; the E2E suite runs without a CSP header ([CSP](features/security/content-security-policy.md)).

## Gates

Rules at this level. What only affects one directory belongs in that directory's `AGENTS.md`, which is loaded when a file from it is read.

A plan in `docs/plans/` starts with `**Status:** Plan | In Arbeit | Done | Empfehlung, nicht implementiert`.

The canonical agent rules run through `ratchet` (preset `agent-rules`): `ratchet check` before every commit and in CI.
