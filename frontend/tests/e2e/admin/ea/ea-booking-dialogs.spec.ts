import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-95 (#79/#80/#81/#86): one dedicated button and dialog per booking type.
 * There is no generic booking form and the direction is fixed by the dialog.
 */
test.describe('EA booking dialogs', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('expense and income each open their own dialog with date and receipt', { tag: ['@feature:ea-booking-dialogs'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen' }).click();

        await expect(main.getByRole('button', { name: '+ Ausgabe' })).toBeVisible({ timeout: 20_000 });
        await expect(main.getByRole('button', { name: '+ Einnahme' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Rechnung erstellen' })).toBeVisible();
        await expect(main.getByRole('button', { name: '+ Buchung' })).toHaveCount(0);

        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const expense = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(expense).toBeVisible();
        await expect(expense.getByLabel('Betriebsanteil (%)')).toHaveAttribute('step', '5');
        await expect(expense.getByText('Privatanteil: 0 %', { exact: true })).toBeVisible();
        await expect(expense.getByLabel('Datum')).toBeVisible();
        await expect(expense.getByLabel('Belegnummer')).not.toBeEmpty();

        await expense.locator('select[name="kindType"]').selectOption({ label: 'Software' });
        await expense.getByLabel('Betrag (€)').fill('120');
        await expense.getByLabel('Betriebsanteil (%)').fill('70');
        await expense.getByLabel('Beschreibung').fill('E2E Softwarelizenz');
        await expect(expense.getByText(/Privatanteil: 30 %/)).toBeVisible();
        await expense.getByRole('button', { name: 'Buchung speichern' }).click();
        await expect(expense).toHaveCount(0);

        const booked = main.locator('#ea-buchungen').locator('article:visible, tr:visible').filter({ hasText: 'Software' }).first();
        await expect(booked).toContainText('70 %');
        await expect(booked).toContainText('120,00 €');

        await main.getByRole('button', { name: '+ Einnahme' }).click();
        const income = main.getByRole('dialog', { name: 'Neue Einnahme' });
        await expect(income).toBeVisible();
        await expect(income.getByLabel('Betriebsanteil')).toBeVisible();
        await income.getByRole('button', { name: 'Schließen' }).click();
        await expect(income).toHaveCount(0);
    });
});
