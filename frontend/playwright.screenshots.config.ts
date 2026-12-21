// Playwright config for the UI-review screenshot set.
//
// Deliberately SEPARATE from the standard playwright.config.ts: this set only
// captures screenshots and must never run inside the normal E2E suite
// (`playwright test` / CI). Run it with `pnpm test:screenshots`.
// Video is intentionally OFF here — demo recordings are their own category
// (see tests/video/README.md and playwright.video.config.ts).
import { defineConfig, devices } from '@playwright/test';
import { SCREENSHOTS_BASE_URL, SCREENSHOT_OUTPUT_DIR } from './tests/screenshots/harness';

export default defineConfig({
    testDir: './tests/screenshots',
    testMatch: '**/*.spec.ts',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 2 : 0,
    // A modest worker count keeps the screenshot set under the backend's
    // per-IP login throttle: every admin test logs in through the UI and every
    // seed authenticates via the API, so high concurrency can burst past the
    // budget. Login-bearing seeds are cached per worker (see seeds.ts).
    workers: process.env.CI ? 2 : 2,
    timeout: 120000,
    reporter: [
        ['html', { open: 'never', outputFolder: 'playwright-report/ui-screenshots' }],
    ],
    // Golden gate (#477): comparisons are exact except for an explicit 1 %
    // pixel budget; animations and the caret are never part of a baseline.
    expect: {
        toHaveScreenshot: {
            maxDiffPixelRatio: 0.01,
            animations: 'disabled',
            caret: 'hide',
            scale: 'css',
        },
    },
    // Baselines are checked in; review captures stay in the ignored output dir.
    // `{arg}` only (not `{testFilePath}`): the arg is the route name, unique per
    // project, and a directory literally named `*.spec.ts` would be read as a
    // spec file by the e2e-spec-max-tests ratchet counter.
    snapshotPathTemplate: '__screenshots__/{projectName}/{arg}{ext}',
    // Never write a baseline implicitly: UPDATE_GOLDENS=1 is the local-only
    // re-baseline switch, and CI must fail on a missing baseline instead.
    updateSnapshots: process.env.UPDATE_GOLDENS === '1' ? 'all' : 'none',
    use: {
        baseURL: SCREENSHOTS_BASE_URL,
        // Pinned, not inherited: nothing here and no device profile defines a
        // locale, so Chromium fell back to the developer's host language — which
        // is why a native <input type="date"> rendered mm/dd/yyyy inside an
        // otherwise German UI. A German photographer on a German browser sees
        // TT.MM.JJJJ, so the English rendering was a capture-fidelity bug, not a
        // product bug. Pinning it here makes every capture reproducible on any
        // developer machine; both projects inherit it.
        locale: 'de-DE',
        // Same reason for the zone: the CI container is UTC, developer hosts are
        // not. The app is Austrian, so pin Europe/Vienna everywhere.
        timezoneId: 'Europe/Vienna',
        trace: 'off',
        video: 'off',
    },
    outputDir: SCREENSHOT_OUTPUT_DIR,
    projects: [
        { name: 'Desktop Chrome', use: { ...devices['Desktop Chrome'], viewport: { width: 1920, height: 950 } } },
        { name: 'Mobile Chrome', use: { ...devices['Galaxy A55'] } },
    ],
});
