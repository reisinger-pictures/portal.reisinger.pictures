// Curated visual golden gate (#477).
//
// The ui-review capture loop (ui-screenshots.spec.ts) is deliberately NOT
// gating: it produces review images for a human. This spec reuses the very
// same manifest routes/seeds/navigation but compares a curated pilot set
// against committed baselines, so an unintended visual change turns CI red
// and an intended one needs an explicit, reviewed re-baseline.
//
// Platform contract: baselines are platform-stamped. They may only be
// generated inside the CI image (ghcr.io/reisinger-pictures/portal-e2e,
// Linux) because font rendering differs between hosts. See
// features/e2e-test-strategy.md and the visual-goldens rules.
//
// Update mode is local-only: UPDATE_GOLDENS=1 pnpm test:goldens regenerates
// the baselines; CI never sets it, and a missing baseline is a failure there
// (updateSnapshots: 'none' in playwright.screenshots.config.ts).

import { expect, test } from '@playwright/test';
import { APP_TITLE } from './harness';
import { GOLDEN_CLOCK, goldenRoutes } from './golden-routes';
import {
    applyNavStep,
    loginAdminViaUi,
    loginViaUi,
    resolvePath,
    viewportForProject,
    waitForAppSettled,
} from './navigation';

for (const golden of goldenRoutes) {
    const { route } = golden;

    test(`golden ${route.name}`, { tag: ['@golden'] }, async ({ page, request }, testInfo) => {
        // A baseline is only valid for the project whose rendering environment
        // it was captured in; the pilot matrix is the desktop viewport.
        test.skip(
            viewportForProject(testInfo.project.name) !== 'desktop',
            `goldens are captured for the desktop viewport only, not ${testInfo.project.name}`,
        );

        // Freeze the browser clock BEFORE the app boots: month rails, "today"
        // markers and relative dates must not depend on the day the gate runs.
        await page.clock.setFixedTime(GOLDEN_CLOCK);

        const state = route.states[0];
        const seed = route.seeds?.[state] ? await route.seeds[state]({ request }) : {};

        if (route.auth === 'admin') {
            await loginAdminViaUi(page);
        } else if (route.auth === 'photographer') {
            await loginViaUi(page, String(seed.email ?? ''));
        }

        await page.goto(resolvePath(route.path, seed));
        await waitForAppSettled(page, route.expectedTitle ?? APP_TITLE);

        for (const step of route.nav ?? []) {
            await applyNavStep(page, step, seed);
        }

        await expect(page.getByRole('main')).toBeVisible();

        await expect(page).toHaveScreenshot(`${route.name}.png`, {
            fullPage: true,
            // Explicit 1 % pixel budget; everything below is exact.
            maxDiffPixelRatio: 0.01,
            // Environment-dependent text is masked, never tolerated away.
            mask: golden.mask.map(selector => page.locator(selector)),
        });
    });
}
