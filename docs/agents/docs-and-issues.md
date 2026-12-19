# Documentation, issues and findings registry — detail

Read this **when opening/closing an issue, touching `features/`, the findings
registry or the glossary, or quoting evidence**. The boundary itself stays in
the root `AGENTS.md` (§2, §4 summary).

## Durable documentation

- `features/` is the durable desired state: architecture, data models, API
  contracts, feature specifications, and the decisions that bind them. Keep it
  current with system changes. Do not place implementation status or session
  history in `features/`; keep it in the issue tracker or Git.
- Mark superseded contracts as superseded and fixed findings as fixed — never
  leave an old failure claim in the present tense.
- Evidence in durable docs must be verifiable: quote the referenced source
  when giving a line anchor, or cite a symbol; give a reproducible command for
  any reported number.
- A statement about how the code looks belongs to a **commit**, not a working
  tree: read it with `git show <sha>:<path>` (or `git show HEAD:<path>`) and
  name the commit. A statement anchored only in the working tree describes a
  state that no commit has.

## Issues (no work-list file)

- **Open work lives in GitHub issues, not in a file.** One issue per actionable
  item; include a finding ID in the title when applicable (`[PAY-3] …`). Put
  evidence in the body and the exact decision/options + consequences only when
  decision-bound. Close with the fixing commit or named measured proof. Never
  reintroduce a work-list file.
- **Issue hygiene:** labels are `finding`, `severity:high`/`severity:medium`,
  `decision-needed`, `manual-check`. A `decision-needed` issue names the
  options and the consequence of each; a `manual-check` issue names the exact
  command or screen and is closed only with the measured result quoted. Close
  from the commit (`Closes #N`) when the commit is the proof. Do not open an
  issue for work that lands in the same change.

## Security findings registry and glossary floors

- **Security findings have a machine-readable registry:**
  [`ratchet.findings.json`](../../ratchet.findings.json), guarded by a monotonic
  ceiling in [`ratchet.config.jsonc`](../../ratchet.config.jsonc). An entry that
  is not `fixed` carries `owner` and `ticket`; the ceiling may only fall. A
  finding is never deleted to make a count move — `accepted` and `wontfix` stay
  visible. The human record stays in `features/security/`. On a fix set
  `status: fixed`, `status_since` and `regression_test`, then run
  `ratchet baseline update`; raising the ceiling requires
  `ratchet baseline raise --reason`. Run `ratchet check` before pushing — CI
  runs the same gate.
- **Fachbegriffe are defined in
  [`features/tech/10-terminology.md`](../../features/tech/10-terminology.md) and
  must be respected:** a term used in code, UI or documentation keeps the
  meaning defined there — do not silently redefine it. A new term gets a
  glossary row in the same change; the glossary is append-only under the
  `glossary-term-count` floor in `ratchet.config.jsonc` — adding a term raises
  the floor via `ratchet baseline update` in the same commit. Removing or
  renaming a term lowers the floor deliberately only, via
  `ratchet baseline raise --reason` justified in the commit — never as a
  drive-by.

## Editing mechanics

- Always use `pnpm lint:fix` for local linting (plain `pnpm lint` is reserved
  for CI/PR checks; run it from `frontend/`).
- Do not use multi-line regular expressions for code search-and-replace or
  Base64 to emit file contents. Any `patch.mjs` replacement must check that
  the target exists before replacing it, then verify the content changed and
  fail clearly otherwise.
