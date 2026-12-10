import {test, expect} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';

/**
 * #163-#166: check computed colors on real EA summary values and the actual
 * disabled invoice action. jsdom cannot resolve Tailwind utilities; this
 * browser test keeps the utility → stylesheet → rendered-control chain intact.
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

    const contrastRatio = (foreground: string, background: string): number => {
        const luminance = (color: string): number => {
            const match = color.match(/rgba?\(([^)]+)\)/);
            if (!match?.[1]) throw new Error(`Unsupported computed color: ${color}`);
            const channels = match[1].split(/[,\s/]+/).filter(Boolean).slice(0, 3).map(Number);
            if (channels.length !== 3 || channels.some((channel) => !Number.isFinite(channel))) {
                throw new Error(`Unsupported computed color: ${color}`);
            }
            const [red, green, blue] = channels.map((channel) => {
                const value = channel / 255;
                return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
            }) as [number, number, number];
            return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
        };
        const foregroundLuminance = luminance(foreground);
        const backgroundLuminance = luminance(background);
        const [high, low] = foregroundLuminance > backgroundLuminance
            ? [foregroundLuminance, backgroundLuminance]
            : [backgroundLuminance, foregroundLuminance];
        return Number(((high + 0.05) / (low + 0.05)).toFixed(2));
    };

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
