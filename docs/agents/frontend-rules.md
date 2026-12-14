# Frontend rule mechanics — detail

Read this **when a frontend rule below blocks the obvious implementation**
(compiler bailouts, Tailwind limits, effects loops). The STRICT invariants
stay in `frontend/AGENTS.md`; all `pnpm` commands run from `frontend/`.

## React Compiler mechanics

React Compiler is enabled in `vite.config.ts` via `reactCompilerPreset` passed
to `@rolldown/plugin-babel`. Order matters: the Lingui macro preset is listed
**second** because Babel runs presets in reverse order, so Lingui expands
macros *before* the compiler runs:

```ts
babel({presets: [reactCompilerPreset(), linguiTransformerBabelPreset()]})
```

- `useMemo`, `useCallback`, `React.memo`, and `forwardRef` are antipatterns —
  do not use them; write plain functions/values and let the compiler memoize.
- Effects whose deps no longer contain a manual callback may re-run more often
  — that is intended. Do not add `useCallback` back.
- The compiler bails safely on unsupported constructs (try/catch around value
  blocks, throw inside try/catch, try/finally, mutation of module-scope
  variables, ref access during render). Keep such logic in module-level helper
  functions or effect bodies so components/hooks stay compilable.
- If a genuinely problematic infinite loop appears, restructure minimally
  (e.g. the ref-delegation pattern: sync a `useRef` with the unstable function,
  use the ref inside the effect).

## Tailwind mechanics

JIT bracket syntax (`w-[30%]`, `text-[10px]`, `max-w-[200px]`) is strictly
forbidden, except on Iconify icons. Tailwind 4 offers native fractions
(`w-3/10`, `w-1/5`), spacing (`max-w-xs`, `text-xs`, `h-80`) and `dvh`
utilities (`h-dvh`, `max-h-dvh`); otherwise extend the config (`@utility` in
`index.css`) rather than using inline styles.

## Playwright harness

Playwright starts its own servers: a `webServer` array brings up the isolated
backend (`scripts/e2e-up.sh`, repository root), holds the reset lock over the
whole run, and serves the frontend on 4321 with `VITE_API_PROXY`;
`reuseExistingServer` is true. Under CI the block is unset and the workflow
starts both servers. Harness, fallback and the full contract:
[`features/e2e-test-strategy.md`](../../features/e2e-test-strategy.md).

## Lingui verification

Verify Lingui changes with `pnpm build` + `pnpm preview` (port 4173): no
Lingui page error in the console.
