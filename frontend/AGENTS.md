# AGENTS.md — Frontend (React Vite SPA)
Module rules for `frontend/`; root [`AGENTS.md`](../AGENTS.md) applies too. Commands from `frontend/` unless stated. Compiler/Tailwind/Playwright mechanics: [`../docs/agents/frontend-rules.md`](../docs/agents/frontend-rules.md).

## Stack
React 19 + Vite (TS strict, `noUnusedLocals`) + Tailwind v4 + daisyUI v5; React Router v7, SWR, react-hook-form + zod (`@hookform/resolvers/zod`), Lingui (UI German); Vitest + Playwright.

## React Compiler (STRICT)
`useMemo`/`useCallback`/`React.memo`/`forwardRef` are **antipatterns — never use them** (plain functions/values; compiler memoizes; don't re-add `useCallback` for effect deps). Preset order in `vite.config.ts` is load-bearing (compiler first, Lingui second — Babel reverses); unsupported constructs (try/catch-value, throw-in-try, try/finally, module mutation, ref-in-render) stay in helpers/effects so components compile.

## Commands (pnpm, NOT npm)
```bash
pnpm vitest run <file>       # focused unit tests locally; full `pnpm run test:run` is CI-only
pnpm lint:fix && pnpm build  # lint, tsc -b/i18n (prebuild), vite build
```

## E2E (Playwright)
Locally run only specs covering changed code (`npx playwright test --grep @feature:<name>` or the touched spec files); failures `npx playwright test --last-failed`; `pnpm test:e2e:smoke` and **full `npx playwright test` are CI-only** (full E2E also before deployment; focused never replaces it). Locally Playwright starts backend (`scripts/e2e-up.sh`, root) + frontend :4321 via `webServer` (`reuseExistingServer` true; CI workflow starts both) — contract: [`../features/e2e-test-strategy.md`](../features/e2e-test-strategy.md).
- Every new test needs a functional tag (`@smoke`/`@regression`/`@feature:<name>`); `@mobile` never substitutes. Flake → spec-header file+test+cause, commit/PR tag `flaky`, max 3 fixes then root-cause analysis.
- Visual golden gate: `pnpm test:goldens` compares the curated pilot screens against committed Linux baselines; a missing baseline fails. Re-baseline only with `UPDATE_GOLDENS=1` inside the CI image and justify every changed baseline (`features/e2e-test-strategy.md`, #477).

### Timeout policy (STRICT)
Before each session measure min full-suite runtime (`npx playwright test`), set `timeout` to 2× it, record measurement above `timeout` in `frontend/playwright.config.ts`; re-measure after E2E changes. Approved exception stands: `globalTimeout` **25 min (`1500000` ms)**, per-test **120 s (`120000` ms)** — never change silently (new measurement + explicit owner approval required).

## STRICT Frontend Rules
### useEffect & Derived State
`useEffect` for user-event side effects (e.g. object URLs) forbidden — handlers MUST do them. `useState` for render-derivable values forbidden.

### Tailwind JIT / Tailwind-Only
Dynamic class concatenation (`btn-${color}`) **strictly forbidden** (JIT purges) — full static classes (mapping/ternary). `style` attribute **strictly forbidden** except runtime-changing values (computed size/animated); static vh/vw/dvh/dvw MUST be Tailwind. JIT brackets (`w-[30%]`…) **strictly forbidden** except Iconify icons — use native fractions/spacing/`dvh` or `@utility` in `index.css` (detail: `frontend-rules.md`).

### Money UI
All money in/out is German euro text: render `formatEuro`/`formatEuroDecimal` (`formatMoney` legacy cents-in only), parse `parseGermanEuroCents`, prefill `formatGermanEuroInput`; no label/placeholder/help/value may name whole cents (`*_cents` internal to state/payloads only).

### Validation (Zod)
Every react-hook-form MUST use `@hookform/resolvers/zod`. Untrusted local data (e.g. `localStorage`) MUST be Zod-parsed (`safeParse`/`catch`) before state.

### ESLint & TypeScript
`eslint-disable`, `@ts-ignore`, `any` **strictly forbidden** — structural typing (`unknown`, generics, exact interfaces); ESLint `--max-warnings 0` (unused imports/locals are errors).

### E2E locators and navigation
Scope locators via landmarks (`main`/`aside`/`footer`), not CSS classes. `page.goto()` antipattern for SPA nav — exceptions: external links (invite/magic-link/setup), initial guest `/`, route-guard/brand-isolation tests, hosted-checkout return; use `sidebar.navigateTo()`/clicks/API, never localStorage+`goto('/cart')`. State injection via `page.evaluate`/`addInitScript` into `localStorage` forbidden — follow user flow or API `E2ESessionHelper`.

### Field labels
Required fields MUST carry HTML `required` (star appended by CSS `.form-control:has(input[required]) .label-text::after` in `index.css` — central, never bypass). `(Optional)`/`(optional)` in labels **strictly forbidden** (absence of star marks optional).

### Lingui / i18n — no module-scope `t`
`t` macro only inside function/render body; module scope **strictly forbidden** (e.g. `z.object({...t\`...\`...})` at top level). Shell-component schemas (statically reachable from `App`/`PageLayout`/`DashboardLayout`) use a factory called in the component:
```tsx
const createProfileSchema = () => z.object({ email: z.string().email(t`...`), displayName: z.string().min(1, t`...`) });
type ProfileFormValues = z.infer<ReturnType<typeof createProfileSchema>>; // in component: const profileSchema = createProfileSchema();
```
Verify: `pnpm build` + `pnpm preview` (:4173), no Lingui page error in console.
