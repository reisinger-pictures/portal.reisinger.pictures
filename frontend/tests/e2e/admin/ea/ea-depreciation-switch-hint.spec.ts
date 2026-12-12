import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * DEG-013: Die Wechsel-Erinnerung ist ein Hinweis, kein Fehler. Das Anlagegut
 * wird über die API angelegt — die SPA hat bewusst keinen Anlage-Dialog.
 */
test.describe('EAR · DEG-013 Wechsel-Erinnerung', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Zeigt eine nicht blockierende Wechsel-Erinnerung für ein degressives Anlagegut', { tag: ['@feature:ea-degression'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);

        // Eindeutiger Name je Lauf: Anlagegüter sind nicht löschbar, solange
        // Jahre gebucht sind, und der E2E-Brand wird zwischen Läufen geteilt.
        const name = `Degressives E2E-Gut ${Date.now()}`;
        const created = await page.request.post('/api/management/ea/assets', {
            headers: await browserAuthHeadersFromPage(page),
            data: {
                name,
                invoice_no: `R-DEG-013-${Date.now()}`,
                supplier: 'Lieferant',
                purchase_date: '2026-01-15',
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: 100,
                method: 'degressive',
                degressive_rate: 3000,
            },
        });
        expect(created.status()).toBe(201);

        await sidebar.navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        // Server-derived: 240.000 ct / 3 Jahre, 30 % degressiv, Jan 2026 →
        // Wechseljahr 2027. #464: the advantage through the switched plan is
        // 823,19 € (84.000 + 83.999 ct switched vs. 50.400 + 35.280 ct pure
        // degressive in years 2–3; pure degressive no longer balloons in
        // year 3) (DEG-011/013).
        // Das Brand ist über E2E-Shards/tests geteilt; der eindeutige Name hält
        // die Zeile trotzdem eindeutig.
        // #387: cards only at every width.
        const row = main.locator('article:visible').filter({hasText: name}).first();
        await expect(row.getByTestId('ea-asset-switch-hint-badge')).toBeVisible();
        await expect(row.getByTestId('ea-asset-switch-hint-badge')).toHaveText('Wechsel zu linear empfohlen');
        await expect(row.getByTestId('ea-asset-switch-hint-detail')).toBeVisible();
        await expect(row.getByTestId('ea-asset-switch-hint-detail')).toContainText('Ab Jahr 2027');
        await expect(row.getByTestId('ea-asset-switch-hint-detail')).toContainText('823,19');
        // Der Hinweis blockiert keine Buchung und ist ausdrücklich kein Fehler.
        await expect(main.locator('[data-testid="ea-assets-panel"][data-scope="business"]').getByRole('alert')).toHaveCount(0);
    });
});
