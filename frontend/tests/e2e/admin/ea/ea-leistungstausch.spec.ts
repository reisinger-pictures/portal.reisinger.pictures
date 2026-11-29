import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-115: Leistungstausch is its own booking type. One save creates both the
 * income and the expense on the server, and the two rows share one receipt
 * number — the user never makes two bookings.
 */
test.describe('EA Leistungstausch', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('books one barter and shows an income and an expense row with one shared receipt', { tag: ['@feature:ea-leistungstausch'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen' }).click();

        const receiptNo = `E2E-LT-${Date.now()}`;

        await main.getByRole('button', { name: '+ Leistungstausch' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neuer Leistungstausch' });
        await expect(dialog).toBeVisible();

        // D-115: Leistungstausch is preselected on both sides and the amounts
        // default to one shared field.
        await expect(dialog.getByLabel('Kategorie Einnahme')).toHaveValue('Leistungstausch');
        await expect(dialog.getByLabel('Kategorie Ausgabe')).toHaveValue('Leistungstausch');
        await expect(dialog.getByLabel('Beträge gleich')).toBeChecked();
        await expect(dialog.getByLabel('Betrag (€)')).toBeVisible();
        await expect(dialog.getByLabel('Betrag Ausgabe (€)')).toHaveCount(0);

        await dialog.getByLabel('Belegnummer').fill(receiptNo);
        await dialog.getByLabel('Beschreibung').fill('E2E Leistungstausch');
        await dialog.getByLabel('Betrag (€)').fill('250');
        await dialog.getByRole('button', { name: 'Leistungstausch speichern' }).click();
        await expect(dialog).toHaveCount(0);

        // The bookings panel renders cards below md and a table from md upwards;
        // both markups stay in the DOM, so `:visible` picks the rendered one.
        const rows = main.locator('#ea-buchungen')
            .locator('article:visible, tr:visible')
            .filter({ hasText: receiptNo });
        await expect(rows).toHaveCount(2, { timeout: 20_000 });

        const incomeRow = rows.filter({ hasText: 'Einnahme' });
        const expenseRow = rows.filter({ hasText: 'Ausgabe' });
        await expect(incomeRow).toHaveCount(1);
        await expect(expenseRow).toHaveCount(1);
        await expect(incomeRow).toContainText('Leistungstausch');
        await expect(expenseRow).toContainText('Leistungstausch');
        await expect(incomeRow).toContainText('250,00 €');
        await expect(expenseRow).toContainText('250,00 €');
    });
});
