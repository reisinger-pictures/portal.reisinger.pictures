// Generic manifest-driven screenshot spec for the ui-review skill.
//
// Reads the route × state × viewport matrix from ui-review.config.ts and
// captures, per combo, a full-page PNG PLUS viewport-height section PNGs (see
// `captureSections`). This file is intentionally generic — route specifics
// (paths, auth, seeds, nav steps) live in the manifest. Adding a route is a
// manifest edit only.
//
// WHY SECTIONS: full-page PNGs of long pages get downscaled for the vision
// model — regions below the fold become unreadable. `captureSections` scrolls
// the REAL scroll container in 80 %-viewport steps (20 % overlap) and writes
// `<name>-secN.png`. It detects both window scrolling and an inner overflow
// container (100vh layout with `<main class="…overflow-auto">`).
//
// The manifest's `expectedTitle` (default APP_TITLE) is asserted so a foreign
// dev server on the port can never be silently screenshotted.
//
// Navigation: guest pages load by direct URL (initial-load exception). Admin
// pages open a session through the E2E-only session helper and then load the
// route by URL — the app derives the admin view from the path and the sidebar is
// off-canvas on mobile, so header-driven clicks are unreliable there. This is
// the dedicated screenshot harness, not the functional E2E suite.

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import path from 'node:path';
import process from 'node:process';
import { APP_TITLE, SCREENSHOT_OUTPUT_DIR } from './harness';
import { applyNavStep, loginAdminViaUi, loginViaUi, resolvePath, viewportForProject, waitForAppSettled } from './navigation';
import { routes } from './ui-review.config';
import type { UiReviewRoute, UiReviewState, UiReviewViewport } from './ui-review.config';

const out = (state: UiReviewState, viewport: UiReviewViewport, file: string) =>
    // page.screenshot resolves relative paths against process.cwd(), not the
    // config outputDir — build the absolute path explicitly.
    path.resolve(process.cwd(), SCREENSHOT_OUTPUT_DIR, state, viewport, file);

/**
 * Captures the whole page in readable viewport-height sections (80 % step,
 * 20 % overlap). Detects the real scroll container: prefers the window
 * (document.scrollingElement); if the app scrolls in an INNER overflow
 * container, that container is scrolled instead.
 */
async function captureSections(
    page: Page,
    state: UiReviewState,
    viewport: UiReviewViewport,
    name: string,
): Promise<void> {
    const scroller = await page.evaluate(() => {
        const doc = document.scrollingElement;
        const winH = window.innerHeight;
        if (doc && doc.scrollHeight > winH + 4) {
            return { kind: 'window', max: doc.scrollHeight - winH, step: Math.round(winH * 0.8) };
        }
        const main = document.querySelector('main');
        if (main && main.scrollHeight > main.clientHeight + 4) {
            return {
                kind: 'main',
                max: main.scrollHeight - main.clientHeight,
                step: Math.round(main.clientHeight * 0.8),
            };
        }
        return { kind: 'window', max: 0, step: Math.round(winH * 0.8) };
    });
    const scroll = (y: number) =>
        page.evaluate(
            ({ kind, y }) => {
                if (kind === 'main') {
                    const el = document.querySelector('main');
                    if (el) el.scrollTop = y;
                } else {
                    window.scrollTo(0, y);
                }
            },
            { kind: scroller.kind, y },
        );
    let y = 0;
    let i = 0;
    for (;;) {
        await scroll(y);
        await page.waitForTimeout(150);
        await page.screenshot({ path: out(state, viewport, `${name}-sec${i}.png`), fullPage: false });
        if (y >= scroller.max) break;
        i += 1;
        y = Math.min(scroller.max, y + scroller.step);
    }
    await scroll(0);
}

async function settleAndCapture(
    page: Page,
    route: UiReviewRoute,
    state: UiReviewState,
    viewport: UiReviewViewport,
): Promise<void> {
    await waitForAppSettled(page, route.expectedTitle ?? APP_TITLE);
    await expect(page.getByRole('main')).toBeVisible();
    await page.screenshot({ path: out(state, viewport, `${route.name}.png`), fullPage: true });
    await captureSections(page, state, viewport, route.name);
}

for (const route of routes) {
    for (const state of route.states) {
        for (const viewport of route.viewports ?? ['desktop', 'mobile']) {
            test(`screenshot ${route.name} (${state}, ${viewport})`, { tag: ['@screenshot'] }, async ({ page, request }, testInfo) => {
                test.skip(
                    viewportForProject(testInfo.project.name) !== viewport,
                    `project ${testInfo.project.name} renders the ${viewportForProject(testInfo.project.name)} viewport`,
                );

                // Seed BEFORE navigation so route params exist. Seed helpers are
                // per-worker cached (see seeds.ts).
                const seed = route.seeds?.[state] ? await route.seeds[state]({ request }) : {};

                if (route.auth === 'admin') {
                    await loginAdminViaUi(page);
                } else if (route.auth === 'photographer') {
                    await loginViaUi(page, String(seed.email ?? ''));
                }

                // Initial load: the guest initial-load / deep-link exception.
                await page.goto(resolvePath(route.path, seed));
                await waitForAppSettled(page, route.expectedTitle ?? APP_TITLE);

                for (const step of route.nav ?? []) {
                    await applyNavStep(page, step, seed);
                }

                await settleAndCapture(page, route, state, viewport);
            });
        }
    }
}
