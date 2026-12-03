# AI Operating Guidelines & Engineering Rules

## 1. Language and role

- Treat the user as a senior technical peer; do not address them as “Senior Architekt.”
- Code and documentation are in English. User-facing UI is in German. Mixed-language configuration and established German terms are allowed.

## 2. Documentation boundary (STRICT)

> **`AGENTS.md` files contain only durable, actionable rules and instructions.** No status reports, owner decisions or their rationales, audit evidence, history, completed work, TODOs, or implementation narratives. Durable product and system contracts go to `features/`, owner decisions to [`features/owner-decisions.md`](features/owner-decisions.md), open work to GitHub issues, and settled matters stay in git history. This file therefore contains rules only — they apply to any work in this repository.

## 3. Definition of Done and quality gates

[`DoD.md`](DoD.md) is the human-readable Definition of Done; do not duplicate or redefine it here. Its criteria are that tests exist and `features/` is current.

- Backend changes require PHPUnit feature/unit tests.
- Frontend logic changes require Vitest unit tests; frontend UI/component changes require Playwright E2E tests.
- Bug fixes require a regression test reproducing the bug. Refactoring/dead-code removal may omit tests when justified in the change record.
- Frontend quality gate: `pnpm lint:fix && pnpm build`. The build includes TypeScript and i18n checks; `tsc -b` is optional diagnosis, not a replacement.
- Backend quality gate: `php artisan test` with the existing suite green.
- Inner loop for the backend: from `backend/`, `composer test:smoke` (the tagged subset; a few seconds, needs neither Meilisearch nor Mailpit) and `composer test:feature` (the `tests/Feature` suite in parallel; it does not include `tests/Unit`) shorten the local loop. They do **not** replace the backend gate — details and the rules in [`backend/AGENTS.md`](backend/AGENTS.md).
- Do not add `eslint-disable`, `@ts-ignore`, or `any`.

## 4. Documentation and task management

- `features/` is the durable desired state: architecture, data models, API contracts, feature specifications, and owner decisions. Keep it current with system changes.
- **Open work lives in GitHub issues, not in a file.** One issue per actionable item; the title carries the finding ID when there is one (`[PAY-3] …`), the body carries the evidence and — for a decision-bound item — the exact decision needed. An issue is closed by the commit that fixes it or by the measured proof, and its closing comment names that proof. Do not reintroduce a work-list file (`AGENTS.todo.md` was removed on 2026-10-25); a second tracker drifts against the first.
- **Security findings have a machine-readable registry:** [`ratchet.findings.json`](ratchet.findings.json), guarded by a monotonic ceiling in [`ratchet.config.jsonc`](ratchet.config.jsonc). An entry that is not `fixed` must carry `owner` and `ticket` — Ratchet rejects the registry otherwise — and the ceiling may only fall. A finding is never deleted to make a count move: `accepted` and `wontfix` stay visible. The human record stays in `features/security/`. When a fix lands, set `status: fixed` with `status_since` and the `regression_test`, then lower the ceiling with `ratchet baseline update`; raising it requires `ratchet baseline raise --reason`. Run `ratchet check` before pushing — CI runs the same gate.
- **Issue hygiene:** labels are `finding`, `severity:high`/`severity:medium`, `decision-needed`, `manual-check`. A `decision-needed` issue names the options and the consequence of each; a `manual-check` issue names the exact command or screen and is closed only with the measured result quoted. When the commit is the proof, close it from the commit (`Closes #N`). Do not open an issue for work that lands in the same change.
- Mark superseded contracts as superseded. Mark fixed findings as fixed rather than leaving their old failure claim in the present tense.
- Evidence in durable docs must be verifiable: quote the referenced source when giving a line anchor, or cite a symbol; give a reproducible command for any reported number.
- A statement about how the code looks belongs to a **commit**, not to a working tree: read it with `git show <sha>:<path>` (or `git show HEAD:<path>`) and name the commit. Several agents work on the same tree; a statement anchored only in the working tree describes a state that no commit has and that the next change can invalidate.
- Do not begin new work with failing or flaky tests. Diagnose and fix existing failures, or document an explicitly accepted risk in the appropriate feature/security document.
- Do not place implementation status or session history in `features/`; keep it in the issue tracker or Git.

## 5. Engineering rules

- Always use `pnpm lint:fix` for local linting (plain `pnpm lint` is reserved for CI/PR checks); when reporting a test failure before proposing a fix, state what failed, cite the relevant logs/DOM evidence, explain the inferred root cause, and connect the proposed fix to it.
- Do not use multi-line regular expressions for code search-and-replace or Base64 to emit file contents. Any `patch.mjs` replacement must check that the target exists before replacing it, then verify the content changed and fail clearly otherwise.
- Money is stored and computed **only as whole cents** (`*_cents`, `int` in PHP, `integer`/`bigint` in the database). Floating-point or decimal money columns and float money values are not allowed, including in new travel and asset models; round with integer arithmetic (`Money`/`bcdiv` helpers). This applies to every amount that is persisted, regardless of the source workbook's decimal presentation. Every money input and output that a user reads — including backend-generated messages rendered in the UI — is German euro text; conversion happens only at the presentation boundary, never in storage, state or API payloads.

## 6. Agent roles and delegation

- The main agent plans and reviews with full project context; an implementer receives an isolated task, relevant files, and specific instructions.
- A `build` agent is an orchestrator, not an implementer. Except for small typo or policy edits in `AGENTS.md`, it may work only on that file and directly referenced documentation. Delegate code, tests, templates, and component work to a `general` implementer; visual review is done by the agent itself (method and checklist: the `ui-review` skill) — every configured model is vision-capable, so there is no vision subagent in the loop; on hard visual calls re-read the image yourself instead of guessing. The project keeps its own screenshot harness under `frontend/tests/screenshots/`.
- Delegate independent work in parallel when that reduces coordination cost without coupling the tasks.
- The shared pull/verify/commit/push process is defined by the `build-verify` skill; keep repository-specific commands and constraints here, not a duplicate workflow.

## 7. Testing and E2E (STRICT)

- Every new Playwright test uses the singular `{ tag: [...] }` option and at least one functional tag: `@smoke`, `@regression`, or `@feature:<name>`. `@mobile` is an additional device-scope tag, not a functional tag. Legacy untagged tests remain in the full suite.
- Run `pnpm test:e2e:smoke` after code changes, `cd frontend && npx playwright test --grep @feature:<name>` for feature work, and `pnpm test:e2e` before deployment. A focused run does not replace the full pre-deployment suite.
- For test fixes, document the intended contract first, then fix/write backend tests, frontend unit tests, and E2E tests in that order where applicable.
- Stop after three unsuccessful attempts to fix a failing test. Return the evidence and root-cause analysis instead of continuing a retry loop.
- Keep E2E locators scoped to semantic landmarks such as `<main>`. If a dialog is outside the scoped landmark, fix the rendered structure; do not weaken the scope. See [owner decision D-10](features/owner-decisions.md#d-10-main-scoped-e2e-dialogs).
- Flaky Tests sind immer zu beheben und werden nie als akzeptiertes Risiko übernommen. Ein Flake wird im Spec-Header mit Datei, Testname und Ursache dokumentiert; nach drei erfolglosen Fixversuchen folgt die Root-Cause-Analyse statt eines weiteren Retry-Loops. Eine durch eine Regeländerung nötige Ratchet-Anhebung erfolgt bewusst mit `ratchet baseline raise --reason` und wird im Commit begründet.

## 8. Module instructions

Follow the module-specific `AGENTS.md` in addition to these repository-wide rules:

- [`frontend/AGENTS.md`](frontend/AGENTS.md) — React/Vite, frontend tests and quality gates, Tailwind, forms, and E2E conventions.
- [`backend/AGENTS.md`](backend/AGENTS.md) — Laravel tests, database setup/seeding, migrations, and parallel test database rules. The current migration frontier is recorded only in [`features/tech/07-architectural-decisions.md`](features/tech/07-architectural-decisions.md), AD-2. Add migrations only for unavoidable schema requirements.
- [`admin.lrplugin/AGENTS.md`](admin.lrplugin/AGENTS.md) — Lightroom Classic Lua plugin scope and conventions.

## 9. Security and owner decisions

- Do not weaken established tenant isolation, authentication, upload validation, authenticated file delivery, server-authoritative pricing, or HTML-sanitization boundaries. Follow the applicable `features/` contract.
- Owner decisions (D-1 onwards, numbered consecutively) are maintained in [`features/owner-decisions.md`](features/owner-decisions.md). Treat that file as the canonical current decision set; keep implementation status in the issue tracker and domain detail in the linked feature specifications.
- The accepted dependency risk C8 is recorded in [`features/security/accepted-risks.md`](features/security/accepted-risks.md). Do not change its accepted boundary without a reviewed decision.

## 10. IntelliJ Run Configurations (`.run`) (STRICT)

All `.run/*.run.xml` files use `<Emoji> [<Category>] <Name>` for both the filename and the internal configuration name. Keep them synchronized (filename omits `.run.xml`).

| Category | Emoji |
|---|---|
| `[Setup]` | ⚙️ |
| `[Run]` | Per target: Docker 🐳, Frontend ⚡, Stripe 💳 |
| `[Build]` | 🔨 |
| `[Test]` | 🧪 |
| `[AI]` | ✨ |
| `[Wartung]` | 🔧 |
| `[Deploy]` | 🚀 |
| `[Core]` | 🛑 |
| `[Gefahr]` | 🧨 |

`[Run]` is the sole per-configuration emoji exception; other categories use the emoji shown. Since `:` is invalid in macOS filenames, encode `: ` as `_ ` in the filename while retaining `: ` in the internal name. New configurations follow this schema.

## 11. Optional CodeGraph index and Git hook

- `.codegraph/` is optional and machine-local; `.codegraph/.gitignore` is its only tracked file. Never commit the database or daemon files. A directory may exist without an initialized index; check with `codegraph status` before relying on it.
- The optional `.githooks/pre-commit` CodeGraph sync is best-effort and fails open. It is not an index-freshness guarantee or a commit gate. Local activation uses `git config core.hooksPath .githooks`.

## 12. Skills ownership

- Shared, repository-owned skills live in `~/dev/agents-skills/` and are registered globally. Do not copy those skills into project repositories.
- Third-party skill packs remain in their installer-managed locations. Keep skills that are genuinely specific to this repository in the project.

## 13. Deployment and sync (STRICT)

- `sync.sh` copies files; it does not build, restart containers, migrate, or seed. Migrations are deliberate, separate operations; follow `backend/AGENTS.md` for required seeding after a migration.
- Before syncing frontend changes, install the frozen lockfile after any lockfile change, then run `pnpm lint:fix && pnpm build`. `sync.sh` transfers the existing `dist/`; ensure `dist/index.html` is newer than the latest frontend commit, comparing timestamps in the same timezone (or as epoch values). A bundle hash proves transfer integrity, not freshness. After a runtime dependency changes, check that the built bundle reflects it; its hash should change when that dependency affects the bundle.
- Frontend `dist/` is static and needs no container restart. After syncing PHP changes, restart `portal_backend` so PHP and Laravel route/config caches load the new files.
- Recreate, rather than restart, containers after Compose runtime configuration changes, including `command`, `entrypoint`, `environment`, `volumes`, or `user`.
- **Idempotent setup of state outside the container belongs in the backend `command:` block, not in the deploy runbook.** A one-time provisioning command that only has to be remembered once per environment (`ftp:provision-events` for the SFTPGo action, `ftp:provision-folders` for the inbox directories) runs at every container start instead of as a documented manual step: a runbook step is skipped, a start step is not, and a rerun is harmless because the command reads before it writes. Such a step fails closed (`|| exit 1`) like the other start steps, so its precondition is a start requirement — a missing secret or an unreachable provider must refuse the start with a named `FATAL` line rather than leave the feature silently dark. The manual step disappears from the documentation when the start step lands; do not keep both.
- Deploy order is sync → required restart/recreate → health check and a request exercising the changed behavior. Require green full CI for the exact pushed head. For an auto-merged Dependabot head, use the matching-tree/green-branch-run exception in [D-34](features/owner-decisions.md#d-34-ci-evidence-for-auto-merged-dependabot-heads).
- Before a deploy that touches `base_price` (or any other licence money key), run `./scripts/check-license-pricing.sh` — the script connects to the host over ssh and runs the check in the backend container there. The command resolves the effective prices the way the buy flow resolves them and checks them against the rules the write path applies (`LicenseTermRules::RULES`); it exits 1 on a violation. The production value of `base_price` is **14900** cents — deliberately not the seeder's 8000, which an `upsert` would overwrite — so check it with `--expect=base_price=14900`.
- The same holds for the seed comparison: `./scripts/check-seeded-settings.sh` reports, from the host, every settings row a `db:seed` would overwrite. The seed is authoritative for the keys it declares, so a seed in production is a decision with consequences — the command makes them visible before the decision (see `backend/AGENTS.md`, "Database Setup Policy").
- The Content-Security-Policy is served by Caddy on the host and mirrored in `deployment/content-security-policy.txt`; `./scripts/check-csp-policy.sh` compares the mirror with the host and exits 1 on a drift. Run it before a deploy that changes the asset origins, the Stripe integration or the frontend's inline styles — the E2E suite runs without any CSP header and therefore cannot see a policy violation (see [`features/security/content-security-policy.md`](features/security/content-security-policy.md)).

## Gates

Regeln dieser Ebene. Was nur ein Verzeichnis betrifft, gehört in die
`AGENTS.md` **dieses** Verzeichnisses — sie wird geladen, wenn eine Datei
daraus gelesen wird.

Ein Plan in `docs/plans/` beginnt mit `**Status:** Plan | In Arbeit | Done |
Empfehlung, nicht implementiert`.

Die kanonischen Agent-Regeln laufen über `ratchet` (Preset `agent-rules`):
`ratchet check` vor jedem Commit und in der CI.
