# AI Operating Guidelines & Engineering Rules

## 1. Language and role
- Treat the user as a senior technical peer; do not address them as “Senior Architekt.”
- Code and documentation are in English. User-facing UI is in German. Mixed-language configuration and established German terms are allowed.

## 2. Documentation boundary (STRICT)
> **`AGENTS.md` files contain only durable, actionable rules and instructions.** No status reports, decision rationales, audit evidence, history, completed work, TODOs, or implementation narratives. Durable product/system contracts and binding decisions go to `features/`, open work to GitHub issues, settled matters stay in git history.

Read on demand: tests/gates/E2E → `docs/agents/quality-and-testing.md`; issues/`features/`/registry/glossary (including new terms in code, UI or any docs) → `docs/agents/docs-and-issues.md`; deploy/`sync.sh` → `docs/agents/deployment.md` + `features/infrastructure/01-deployment.md`; backend DB/tests → `docs/agents/backend-db-and-tests.md`; frontend mechanics → `docs/agents/frontend-rules.md`. Cwd: `pnpm` from `frontend/`, `php artisan`/`composer` from `backend/`, `ratchet`/`./scripts/...` from repo root.

## 3. Definition of Done and quality gates
[`DoD.md`](DoD.md) is the human-readable Definition of Done — do not duplicate/redefine it; its criteria: tests exist and `features/` is current.
- Backend changes require PHPUnit feature/unit tests; frontend logic Vitest; frontend UI/component Playwright E2E. Bug fixes require a regression test; refactoring/dead-code removal may omit tests when justified in the change record.
- Frontend gate (`cd frontend`): `pnpm lint:fix && pnpm build` (TypeScript via `prebuild` + i18n included; standalone `tsc -b` is optional diagnosis, not a replacement). Backend gate (`cd backend`): `php artisan test` green; `composer test:smoke`/`test:feature` shorten the loop, never replace it.
- Do not add `eslint-disable`, `@ts-ignore`, or `any`. Do not begin new work with failing/flaky tests — fix, or record an explicitly accepted risk in the feature/security document.

## 4. Documentation and task management
- `features/` is the durable desired state (architecture, data models, API contracts, specs, binding decisions) — keep current; no implementation status/session history there (tracker/git instead).
- **Open work in GitHub issues, not files:** one per item; include a finding ID in the title when applicable. Put evidence in the body and exact decision/options + consequences only when decision-bound; close with fixing commit or named measured proof. Never restore a work-list file. Details: `docs/agents/docs-and-issues.md`.
- **Registry/glossary floors:** `ratchet.findings.json` under a monotonic ceiling in `ratchet.config.jsonc` (may only fall; never delete a finding to move a count; `accepted`/`wontfix` stay visible; human record in `features/security/`). Fachbegriffe in `features/tech/10-terminology.md` are append-only under `glossary-term-count` — never silently redefine; new terms in code, UI or any documentation need a glossary row in the same change. Read `docs/agents/docs-and-issues.md` for labels, floors, raise procedures and evidence/`git show` rules.

## 5. Engineering rules
- Local lint is `pnpm lint:fix` (`frontend/`); plain `pnpm lint` reserved for CI/PR. Report failures with what failed, logs/DOM evidence, inferred root cause and connected fix. No multi-line-regex search-replace or Base64 file emission; `patch.mjs` MUST fail clearly if the target is missing before replacement or the content is unchanged afterwards.
- **Money only as whole cents** (`*_cents`, `int` PHP, `integer`/`bigint` DB; no float/decimal money columns or values incl. travel/asset models; integer rounding via `Money`/`bcdiv`). Applies to every persisted amount regardless of workbook presentation. All user-read money (incl. backend messages in UI) is German euro text, converted only at the presentation boundary — never in storage/state/API payloads.

## 6. Agent roles and delegation
- Main agent plans/reviews with full context; implementer gets isolated task + relevant files + specific instructions. A `build` agent is an orchestrator, not an implementer: except small typo/policy edits in `AGENTS.md` it works only on that file and directly referenced docs; delegate code/tests/templates/components to a `general` implementer. Visual review by the agent itself (`ui-review` skill; every model vision-capable, no vision subagent — re-read hard images yourself); screenshot harness in `frontend/tests/screenshots/`.
- Delegate independent work in parallel when it reduces coordination cost without coupling tasks. Shared pull/verify/commit/push process: `build-verify` skill — repo commands/constraints live here, not a duplicate workflow.

## 7. Testing and E2E (STRICT)
Summary — full text `docs/agents/quality-and-testing.md`: new Playwright tests use singular `{ tag: [...] }` with a functional tag (`@smoke`/`@regression`/`@feature:<name>`; `@mobile` additional only, legacy untagged stay in full suite); run `pnpm test:e2e:smoke` (`frontend/`) after every CODE change, full `pnpm test:e2e` before deployment (focused never replaces full); three failed fixes → stop, return evidence + root-cause analysis; locators scoped to semantic landmarks (`<main>`) — fix structure, never weaken scope; flaky tests fixed and documented in spec header, never accepted; ratchet raises via `ratchet baseline raise --reason`, justified in commit.

## 8. Module instructions
Module `AGENTS.md` files apply additionally (loaded on reading their files):
- [`frontend/AGENTS.md`](frontend/AGENTS.md) — React/Vite, frontend tests/gates, Tailwind, forms, E2E.
- [`backend/AGENTS.md`](backend/AGENTS.md) — Laravel tests, DB setup/seeding, migrations, parallel DBs. Migration frontier ONLY in [`features/tech/07-architectural-decisions.md`](features/tech/07-architectural-decisions.md) AD-2; add migrations only for unavoidable schema needs.
- [`deployment/AGENTS.md`](deployment/AGENTS.md) — production deploy, dependency install, post-deploy proof.
- [`admin.lrplugin/AGENTS.md`](admin.lrplugin/AGENTS.md) — Lightroom Lua plugin scope/conventions.

## 9. Security
- Never weaken tenant isolation, authentication, upload validation, authenticated file delivery, server-authoritative pricing, or HTML-sanitization boundaries; follow the applicable `features/` contract. Accepted dependency risk C8 (`features/security/accepted-risks.md`) — do not change its boundary without a reviewed decision.

## 10. Optional CodeGraph index and Git hook
- `.codegraph/` optional/machine-local (only `.codegraph/.gitignore` tracked; never commit DB/daemon files); check `codegraph status` before relying on an initialized (directory may exist uninitialized). Optional `.githooks/pre-commit` sync is best-effort/fails-open, not a freshness guarantee/commit gate; activate with `git config core.hooksPath .githooks`.

## 11. Skills ownership
- Shared repo-owned skills live in `~/dev/agents-skills/`, registered globally — do not copy them here. Third-party packs stay installer-managed; genuinely repo-specific skills stay in the project.

## 12. Deployment and sync (STRICT)
Summary — full text `docs/agents/deployment.md` + `deployment/AGENTS.md`: `sync.sh` (root) only copies files (no build/restart/migrate/seed; migrations deliberate/separate per `backend/AGENTS.md`); **every** deploy installs dependencies even without `composer.lock` change (sync → `composer_init` → restart backend; frontend frozen-lockfile install after lock changes, then `pnpm lint:fix && pnpm build` in `frontend/`; `dist/index.html` must postdate latest frontend commit — epoch compare, bundle hash proves integrity not freshness); PHP syncs → restart `portal_backend` (OPcache/caches), `dist/` needs no restart, recreate (not restart) after Compose runtime changes (`command`/`entrypoint`/`environment`/`volumes`/`user`); order sync → restart/recreate → health check + request exercising the change; green full CI for exact pushed head (Dependabot matching-tree exception in detail doc).
- Pre-deploy (root): licence-money deploys `./scripts/check-license-pricing.sh --expect=base_price=14900` (prod 14900¢, deliberately not seeder's 8000); only before PRODUCTION seeding, run `./scripts/check-seeded-settings.sh` (SSH to production; not a local/dev-seed gate); on asset-origin/Stripe/inline-style changes `./scripts/check-csp-policy.sh` (E2E runs without CSP header).

## Gates
Rules at this level. What only affects one directory belongs in that directory's `AGENTS.md`, which is loaded when a file from it is read.
A plan in `docs/plans/` starts with `**Status:** Plan | In Arbeit | Done | Empfehlung, nicht implementiert`.
The canonical agent rules run through `ratchet` (preset `agent-rules`, `.github/workflows/agent-gates.yml`): `ratchet check` before every commit and in CI.
