// Navigation shared by the ui-review capture loop and the golden gate.
//
// The capture loop is deliberately not gating; the golden gate reuses the very
// same manifest-driven route preparation so a reviewed screen and a gated
// screen can never drift into different login/seed/nav behaviour. Keep this
// module free of test() calls: both specs import it.

import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import { AuthHelper } from '../e2e/helpers/AuthHelper';
import { APP_TITLE } from './harness';
import type { UiReviewNavStep, UiReviewViewport } from './ui-review.config';

export const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';

export function viewportForProject(projectName: string): UiReviewViewport {
    return projectName === 'Mobile Chrome' ? 'mobile' : 'desktop';
}

export function resolvePath(pattern: string, params: Record<string, unknown>): string {
    return pattern.replace(/:([A-Za-z]+)/g, (_match, key: string) => {
        const value = params[key];
        if (value === undefined || value === null) {
            throw new Error(`Route param "${key}" was not resolved by the seed for "${pattern}"`);
        }
        return String(value);
    });
}

/** Let the SPA + i18n settle so later clicks never race a layout shift. */
export async function waitForAppSettled(page: Page, expectedTitle?: string): Promise<void> {
    await page.waitForLoadState('networkidle');
    if (expectedTitle) {
        // Guard: ensures this app is rendered and not a foreign dev server that
        // happens to occupy the port (prevents silent wrong captures).
        await expect(page).toHaveTitle(expectedTitle);
    }
    await page.waitForTimeout(300);
}

export async function loginAdminViaUi(page: Page): Promise<void> {
    await loginViaUi(page, ADMIN_EMAIL);
}

/**
 * Opens a session for an explicit account. The sidebar password form is gone,
 * so this uses the same E2E-only session helper as the functional suite
 * (registered for local/testing only).
 */
export async function loginViaUi(page: Page, email: string): Promise<void> {
    await new AuthHelper(page).login(email);
}

/** Apply one manifest nav step (deterministic post-load UI interaction). */
export async function applyNavStep(page: Page, step: UiReviewNavStep, seed: Record<string, unknown>): Promise<void> {
    if (step.kind === 'goto') {
        if (!step.path) throw new Error('nav step "goto" requires a path');
        // Direct-URL load — only for justified deep links; the manifest documents each case.
        await page.goto(resolvePath(step.path, seed));
        await waitForAppSettled(page);
        return;
    }

    if (step.kind === 'click') {
        if (!step.target) throw new Error('nav step "click" requires target');
        // `{key}` placeholders come from the seed result, so a click can target
        // the row this run created instead of a fixed, accumulating label.
        const target = step.target.replace(/\{([A-Za-z]+)\}/g, (_match, key: string) => {
            const value = seed[key];
            if (value === undefined || value === null) {
                throw new Error(`nav step "click": seed key "${key}" is missing for target "${step.target}"`);
            }
            return String(value);
        });
        // A dialog leaves the URL untouched, so it is reachable only by activation.
        await page.locator('main').locator(target).click();
        if (step.waitFor) {
            await expect(page.locator('main').locator(step.waitFor)).toBeVisible({ timeout: 10000 });
        }
        await waitForAppSettled(page);
        return;
    }

    if (step.kind === 'upload') {
        if (!step.valueKey) throw new Error('nav step "upload" requires valueKey');
        const filePath = String(seed[step.valueKey] ?? '');
        if (filePath === '') throw new Error(`nav step "upload": seed key "${step.valueKey}" is empty`);
        // A file input is scoped to <main> like every other manifest target.
        const input = page.locator('main').locator(
            step.target ?? 'input[aria-label="Datei auswählen"]',
        );
        await input.setInputFiles(filePath);
        if (step.waitFor) {
            await expect(page.locator('main').locator(step.waitFor)).toBeVisible({ timeout: 10000 });
        }
        await waitForAppSettled(page);
        return;
    }

    if (!step.valueKey) throw new Error('nav step "fill" requires valueKey');
    if (step.target) {
        // Explicit locator wins over `label`: several controls can share one
        // accessible name (on /admin-models three are called "Suche"), which
        // makes a label-only step a strict-mode violation.
        await page.locator('main').locator(step.target).fill(String(seed[step.valueKey] ?? ''));
    } else if (step.label) {
        // Backwards compatible: a step that only sets `label` keeps resolving
        // exactly as it did before.
        await page.locator('main').getByLabel(step.label, { exact: true }).fill(String(seed[step.valueKey] ?? ''));
    } else {
        throw new Error('nav step "fill" requires label or target');
    }
    await waitForAppSettled(page);
}

export { APP_TITLE };
