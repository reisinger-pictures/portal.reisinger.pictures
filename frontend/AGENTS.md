# AGENTS.md — Frontend (React Vite SPA)

Module-scoped operating guidelines for the React frontend in `frontend/`. The repository-wide rules in the root [`AGENTS.md`](../AGENTS.md) apply here as well.

## Stack

- React 19 + Vite (TypeScript strict, `noUnusedLocals`) + Tailwind CSS v4 + daisyUI v5
- React Router v7, SWR, react-hook-form + zod (`@hookform/resolvers/zod`), Lingui (i18n, UI strings German)
- Vitest (unit tests) + Playwright (E2E)

## React Compiler (STRICT)

React Compiler is enabled in `vite.config.ts` via `reactCompilerPreset` passed to `@rolldown/plugin-babel`. Order matters: the Lingui macro preset is listed **second** because Babel runs presets in reverse order, so Lingui expands macros *before* the compiler runs:

```ts
babel({presets: [reactCompilerPreset(), linguiTransformerBabelPreset()]})
```

- `useMemo`, `useCallback`, `React.memo`, and `forwardRef` are **antipatterns — do not use them**; write plain functions/values and let the compiler memoize.
- Effects whose deps no longer contain a manual callback may re-run more often — that is intended. Do not add `useCallback` back.
- The compiler bails safely on unsupported constructs (try/catch around value blocks, throw inside try/catch, try/finally, mutation of module-scope variables, ref access during render). Keep such logic in module-level helper functions or effect bodies so components/hooks stay compilable.
- If a genuinely problematic infinite loop appears, restructure minimally (e.g. the ref-delegation pattern: sync a `useRef` with the unstable function, use the ref inside the effect).

## Commands (pnpm, NOT npm)

```bash
cd frontend && pnpm run test:run            # unit tests
cd frontend && pnpm lint:fix && pnpm build  # lint, tsc -b, i18n check, vite build
```

## E2E (Playwright)

- After every code change: `pnpm test:e2e:smoke`
- A specific feature: `npx playwright test --grep @feature:<name>`
- Re-run failures: `npx playwright test --last-failed`
- Only before deployment: `npx playwright test` (full suite; a focused run never replaces it)

Playwright starts its own servers: a `webServer` array brings up the isolated backend (`scripts/e2e-up.sh`), holds the reset lock over the whole run, and serves the frontend on 4321 with `VITE_API_PROXY`; `reuseExistingServer` is true. Under CI the block is unset and the workflow starts both servers. Harness, fallback and the full contract: [`features/e2e-test-strategy.md`](../features/e2e-test-strategy.md).

- Every new E2E test requires at least one functional tag (`@smoke`, `@regression`, or `@feature:<name>`); `@mobile` is only an additional device tag and never replaces a functional tag.
- Document a flaky test in the spec header (`frontend/tests/e2e/…/…spec.ts`) with file + test name and the cause, and tag the commit/PR `flaky`. At most three fix attempts, then return the root-cause analysis.

### Timeout policy (STRICT)

- Before each session measure the current minimum full-suite runtime (`npx playwright test`) and set the timeout to twice the measured value; record the measurement in the comment immediately above `timeout` in `frontend/playwright.config.ts`. Re-measure after E2E changes.
- The approved exception stands: `globalTimeout` is **25 minutes (`1500000` ms)** and the per-test timeout is **120 s (`120000` ms)**. Do not change it silently; any change needs a new measurement and explicit owner approval.

## STRICT Frontend Rules

### useEffect & Derived State
`useEffect` for side effects triggered by user events (e.g. creating object URLs) is forbidden; handlers MUST perform these actions. `useState` for values that can be derived during rendering is forbidden.

### Tailwind JIT
Dynamic string concatenation for Tailwind classes (e.g. `btn-${color}`) is **strictly forbidden**: the JIT compiler misses it and purges it. Write classes fully and statically (explicit mapping object or ternary).

### Tailwind-Only
The `style` attribute is **strictly forbidden** — except for values that change at runtime (computed widths/heights from user input, animated values). Static layout values (esp. vh/vw/dvh/dvw) MUST use Tailwind classes. JIT bracket syntax (`w-[30%]`, `text-[10px]`, `max-w-[200px]`) is **strictly forbidden**, except on Iconify icons. Tailwind 4 offers native fractions (`w-3/10`, `w-1/5`), spacing (`max-w-xs`, `text-xs`, `h-80`) and `dvh` utilities (`h-dvh`, `max-h-dvh`); otherwise extend the config (`@utility` in `index.css`) rather than using inline styles.

### Money UI
Every money input and output is German euro text: render with `formatEuro`/`formatEuroDecimal` (`formatMoney` only in legacy cents-in call sites), parse with `parseGermanEuroCents`, prefill with `formatGermanEuroInput`. No label, placeholder, help text or visible value may name whole cents; `*_cents` stays internal to state and payloads.

### Validation (Zod)
- Every `react-hook-form` implementation MUST use `@hookform/resolvers/zod`.
- Data from untrusted local sources (e.g. `localStorage`) MUST be parsed with Zod (`safeParse` or `catch`) before entering state.

### ESLint & TypeScript
`eslint-disable`, `@ts-ignore`, and `any` are **strictly forbidden**; resolve typing structurally with exact interfaces, `unknown`, or generic constraints. ESLint runs with `--max-warnings 0` — unused imports and locals are errors.

### E2E locators and navigation
- Scope Playwright locators through landmarks (`main`, `aside`, `footer`) rather than visual CSS classes, for uniqueness.
- `page.goto()` is an antipattern for SPA navigation. Exceptions: external links (invite, magic-link, setup), the initial guest page (`/`), route-guard tests, brand-isolation tests, and hosted-checkout return simulation. Navigate via `sidebar.navigateTo()`, UI clicks or API calls; never inject cart state with localStorage + `page.goto('/cart')`.
- Injecting state into `localStorage` via `page.evaluate()` or `addInitScript` is forbidden; localStorage is a frontend implementation detail. Tests follow the user flow (login → navigation → form) or use the API-based `E2ESessionHelper`.

### Field labels
- Required fields MUST carry the HTML `required` attribute; the star is appended by CSS (`.form-control:has(input[required]) .label-text::after`).
- `(Optional)` or `(optional)` in labels is **strictly forbidden**; optional fields are marked by the absence of the star.
- The CSS rule in `index.css` is the central mechanism and must not be bypassed.

### Lingui / i18n — no module-scope `t`
The `t` macro MUST be called inside a function or render body; module scope is **strictly forbidden** (e.g. `const schema = z.object({ ... t\`...\` ... })`).

For schemas in shell components (reachable statically from `App`/`PageLayout`/`DashboardLayout`), create a factory and call it in the component body:

```tsx
const createLoginSchema = () => z.object({ email: z.string().email(t`...`), password: z.string().min(1, t`...`) });
type LoginFormValues = z.infer<ReturnType<typeof createLoginSchema>>;
// in the component: const loginSchema = createLoginSchema();
```

Verify with `pnpm build` + `pnpm preview` (port 4173): no Lingui page error in the console.
