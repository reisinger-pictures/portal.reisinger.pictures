import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// AUDIT-H4 / EUE-081: Ist-Kosten werden im Reise-Dialog erfasst, in der
// Vorschau ausgewiesen und mit der Buchung gespeichert.
test.describe('Reise mit Ist-Kosten (EUE-081)', () => {
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Ist-Kosten-Flow wird einmal geprüft');

    let helper: E2ESessionHelper;
    let admin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        admin = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('erfasst Ist-Fahrt- und Ist-Nächtigungskosten und bucht die Reise',
        { tag: ['@feature:ea-travel-actual-costs'] }, async ({ page }) => {
            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);

            await auth.login(admin.email, admin.password);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await page.getByRole('tab', { name: 'Reisen', exact: true }).click();
            await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();

            const vehicle = main.getByLabel('Fahrzeug');
            await expect(vehicle.locator('option').first()).toBeAttached();

            await main.getByLabel('Kilometer').fill('100');
            await main.getByLabel('Tage').fill('2');
            await main.getByLabel('Tatsächliche Fahrtkosten (Cent)').fill('25000');
            await main.getByLabel('Tatsächliche Nächtigungskosten (Cent)').fill('9000');

            await expect(main.getByTestId('ea-travel-actual-costs-hint')).toBeVisible();
            await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();

            // 25.000 ct Ist-Fahrt + 2 × 3.000 ct Tagesgeld + 9.000 ct
            // Ist-Nächtigung = 40.000 ct; die Pauschalen sind ersetzt.
            await expect(main.getByTestId('ea-travel-actual-drive')).toContainText('25000 Cent');
            await expect(main.getByTestId('ea-travel-actual-night')).toContainText('9000 Cent');
            await expect(main.getByTestId('ea-travel-result')).toContainText('400,00 €');

            const receiptNo = `E2E-IST-${Date.now()}`;
            await main.getByLabel('Belegnummer', { exact: true }).fill(receiptNo);
            await main.getByRole('button', { name: 'Reise speichern', exact: true }).click();

            await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
            const row = main.getByRole('row', { name: new RegExp(receiptNo) });
            await expect(row).toContainText('400,00 €');

            page.once('dialog', (dialog) => void dialog.accept());
            await main.getByRole('button', { name: `Reise ${receiptNo} löschen` }).click();
            await expect(row).toHaveCount(0);
        });
});
