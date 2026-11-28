import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// D-98 (issue #95): the accounting role gets the EA navigation and `/steuern`
// with the EA write rights, but no admin surface outside the EA cockpit and no
// access to another brand.
test.describe('Accounting role (D-98)', () => {
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: Rollenmatrix und Route-Guard werden einmal geprüft');

    let helper: E2ESessionHelper;
    let accounting = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        accounting = await helper.createIsolatedUser('accounting');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('sieht die EA-Navigation und erreicht das Cockpit mit Schreibflächen', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(accounting.email, accounting.password);

        const navigation = page.getByRole('complementary');
        const eaLink = navigation.getByRole('link', { name: 'EA Rechnung', exact: true });
        await expect(eaLink).toBeVisible();

        // No admin surface beyond the EA cockpit (D-98).
        await expect(navigation.getByRole('link', { name: 'Shop-Bestellungen', exact: true })).toHaveCount(0);
        await expect(navigation.getByRole('link', { name: 'Payouts & Abrechnung', exact: true })).toHaveCount(0);
        await expect(navigation.getByRole('link', { name: 'Benutzer & Rechte', exact: true })).toHaveCount(0);
        await expect(navigation.getByRole('link', { name: 'Einstellungen', exact: true })).toHaveCount(0);
        await expect(navigation.getByRole('link', { name: 'Gutscheincode', exact: true })).toHaveCount(0);

        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await expect(page).toHaveURL(/\/steuern/);
        await expect(page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 })).toBeVisible();
        // Same write surface as an admin: the booking tab renders its entry
        // dialog launcher, not a read-only overview.
        await expect(main.getByRole('heading', { name: 'Buchungen', exact: true })).toBeVisible();
        await expect(main.getByRole('button', { name: '+ Ausgabe' })).toBeVisible();
    });

    test('/steuern ist für accounting direkt erreichbar (Route-Guard)', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(accounting.email, accounting.password);

        // Route-guard test: the direct URL access is the subject, not SPA navigation.
        await page.goto('/steuern');

        await expect(page).toHaveURL(/\/steuern/);
        await expect(page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 })).toBeVisible();
    });

    test('wird von reinen Admin-Routen auf das Portal umgeleitet', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(accounting.email, accounting.password);

        // Route-guard test (D-98): the admin URL must not mount its view.
        await page.goto('/admin-orders');

        await expect(page).toHaveURL(/localhost:4321\/?$/);
        await expect(page.getByRole('heading', { name: 'Bestellungen & Anfragen' })).toHaveCount(0);
    });
});
