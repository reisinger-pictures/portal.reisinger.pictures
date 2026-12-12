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
 *   Third occurrence (CI 48968215170, #466 head 2cb7a4c1): same signature,
 *   Mobile Chrome only, shard 35 passed in 6.4m. Root cause found by local
 *   reproduction with trace (CI uploads no Playwright artifacts,
 *   ci.yml:1062): the hang was NOT the portal-link return — a trace shows
 *   the second `SidebarHelper.navigateTo('Manuelle Rechnung')` after the
 *   portal return. Its one-shot `menuBtn.isVisible()` gate raced the
 *   remounting dashboard (trigger appears ~1.5s after the return, probe
 *   measured): the check read false, the drawer was never opened, the
 *   off-canvas link still counted as Playwright-visible, and the unbounded
 *   `link.click()` retried "element is outside of the viewport" until the
 *   120s test timeout (trace gaxj@180-184). Fix: `navigateTo` now polls the
 *   drawer opening by real viewport width (mobile waits for the trigger;
 *   desktop asserts the link) and the link click is bounded at 10s so any
 *   recurrence fails loudly at the step instead of eating the test budget
 *   (helpers/SidebarHelper.ts). The portal-link return above keeps its
 *   keyboard activation, now with bounded scroll/focus waits. Verified:
 *   Mobile Chrome 3/3 + Desktop green
 *   locally (~13s each); ea-tabs/ea-smoke Mobile green against the helper
 *   change. No timeouts raised.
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
            // History at this step: the mobile click kept failing its hit
            // test at the viewport edge (stackless 120 s test timeouts,
            // CI 48744236823 and 48757849397), so activation is keyboard
            // (focus + Enter) — proven by the passing runs. The third 120 s
            // hang (CI 48968215170) traced (#466 CI-fix round) NOT to this
            // step but to the `navigateTo` below (drawer-open race in
            // SidebarHelper, fixed there); occurrences 1-2 are only known by
            // their identical signature. The waits here are bounded anyway
            // so this step can only fail loudly.
            const portalLink = page.getByRole('banner').getByRole('link', {name: 'Zurück zum Portal'});
            await portalLink.scrollIntoViewIfNeeded({timeout: 10_000});
            await portalLink.focus({timeout: 10_000});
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
