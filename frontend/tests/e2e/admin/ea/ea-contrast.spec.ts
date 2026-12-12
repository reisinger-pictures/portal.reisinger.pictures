import {test, expect} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';
import {contrastRatio} from '../../helpers/contrast';

/**
 * #163-#166: check computed colors on real EA summary values and the actual
 * disabled invoice action. jsdom cannot resolve Tailwind utilities; this
 * browser test keeps the utility → stylesheet → rendered-control chain intact.
 *
 * Flaky history (CI 48877714936) — file:
 * frontend/tests/e2e/admin/ea/ea-contrast.spec.ts
 * - "real summary text and a disabled primary action keep their measured
 *   contrast" (Mobile Chrome)
 *   Cause: first attempt hit the 2.0m test timeout with no locator call log,
 *   retry #1 green in 4.6s — plausibly shard load, not a locator defect; the
 *   EA/Public 4-shard split (#460) lowers per-shard load. No spec change
 *   beyond this note.
 *   Recurrence (CI 48958294073, #464 head 154c2130): same test/project,
 *   all attempts (initial + 2 retries) hit the 2.0m timeout with no locator
 *   call log; local Mobile Chrome re-runs 3/3 green in ~13s each. Second
 *   occurrence — a third recurrence requires a root-cause analysis instead
 *   of another as-is re-push.
 */
test.use({colorScheme: 'light'});

test.describe('EA semantic colour tokens', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('real summary text and a disabled primary action keep their measured contrast',
        {tag: ['@feature:ea-contrast']}, async ({page}) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const sidebar = new SidebarHelper(page);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await expect(page.locator('html')).toHaveAttribute('data-theme', 'rp-light');
            await expect(main.getByRole('heading', {name: 'Übersicht 2026'})).toBeVisible();

            const income = main.getByTestId('ea-summary-value-income');
            const expense = main.getByTestId('ea-summary-value-expense');
            const depreciation = main.getByTestId('ea-summary-value-afa');
            await expect(income).toBeVisible();
            await expect(expense).toBeVisible();
            await expect(depreciation).toBeVisible();

            const surface = main.locator('.card.bg-base-100').first();
            const background = await surface.evaluate((element) => getComputedStyle(element).backgroundColor);
            const [incomeColor, expenseColor, depreciationColor] = await Promise.all([
                income.evaluate((element) => getComputedStyle(element).color),
                expense.evaluate((element) => getComputedStyle(element).color),
                depreciation.evaluate((element) => getComputedStyle(element).color),
            ]);
            const summaryRatios = {
                background,
                success: contrastRatio(incomeColor, background),
                error: contrastRatio(expenseColor, background),
                warning: contrastRatio(depreciationColor, background),
            };

            const expected = [
                {name: 'real income value', ratio: summaryRatios.success, measured: 5.2},
                {name: 'real expense value', ratio: summaryRatios.error, measured: 6.14},
                {name: 'real depreciation value', ratio: summaryRatios.warning, measured: 5.7},
            ];
            for (const {name, ratio, measured} of expected) {
                expect(ratio, `${name} on ${summaryRatios.background} must reach AA`).toBeGreaterThanOrEqual(4.5);
                expect(ratio, `${name} must match the measured token value`).toBeCloseTo(measured, 0);
            }

            // EAR is a standalone sub-application without the portal sidebar.
            // Return through its explicit portal link before using the sidebar.
            // Keyboard activation (focus + Enter): the mobile click keeps
            // failing its hit test at the viewport edge (stackless 120 s test
            // timeout, CI 48744236823 and 48757849397) even after
            // pre-centering; Enter is the real keyboard path.
            const portalLink = page.getByRole('banner').getByRole('link', {name: 'Zurück zum Portal'});
            await portalLink.focus();
            await page.keyboard.press('Enter');
            await sidebar.navigateTo('Manuelle Rechnung');
            const invoiceMain = page.getByRole('main');
            const generate = invoiceMain.getByRole('button', {name: 'PDF Generieren'});
            await expect(generate).toBeVisible();
            await expect(generate).toBeDisabled();
            const disabledColors = await generate.evaluate((button) => {
                const style = getComputedStyle(button);
                return {foreground: style.color, background: style.backgroundColor};
            });
            const disabledRatio = contrastRatio(disabledColors.foreground, disabledColors.background);
            expect(disabledRatio, 'the real disabled primary action must reach AA').toBeGreaterThanOrEqual(4.5);
            expect(disabledRatio, 'the real disabled primary action must match the measured value').toBeCloseTo(5.57, 0);
        });
});
