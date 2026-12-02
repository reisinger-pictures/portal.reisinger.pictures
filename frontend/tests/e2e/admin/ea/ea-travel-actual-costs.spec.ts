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
            // #285: "Tage" also matches "Geschäftliche Tage"; use the canonical
            // aria-label. The business units default to 1 day / 0 nights, so set
            // them explicitly to keep the 2-day / 1-night Ist-Kosten expectation.
            await main.getByLabel('Reisetage', { exact: true }).fill('2');
            await main.getByLabel('Geschäftliche Tage', { exact: true }).fill('2');
            await main.getByLabel('Geschäftliche Nächte', { exact: true }).fill('1');
            await main.getByLabel('Tatsächliche Fahrtkosten (€)').fill('250,00');
            await main.getByLabel('Tatsächliche Nächtigungskosten (€)').fill('90,00');

            await expect(main.getByTestId('ea-travel-actual-costs-hint')).toBeVisible();
            await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();

            // 250,00 € Ist-Fahrt + 2 × 30,00 € Tagesgeld + 90,00 €
            // Ist-Nächtigung = 400,00 €; die Pauschalen sind ersetzt.
            await expect(main.getByTestId('ea-travel-actual-drive')).toContainText(/250,00\s*€/);
            await expect(main.getByTestId('ea-travel-actual-night')).toContainText(/90,00\s*€/);
            await expect(main.getByTestId('ea-travel-result')).toContainText('400,00 €');

            const receiptNo = `E2E-IST-${Date.now()}`;
            await main.getByLabel('Belegnummer', { exact: true }).fill(receiptNo);
            await main.getByRole('button', { name: 'Reise speichern', exact: true }).click();

            await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
            const row = main.getByRole('row', { name: new RegExp(receiptNo) });
            await expect(row).toContainText('400,00 €');

            // #209: the project dialog replaces the native browser confirm.
            await main.getByRole('button', { name: `Reise ${receiptNo} löschen` }).click();
            const dialog = page.getByRole('dialog', { name: 'Reise löschen?' });
            await expect(dialog).toContainText(receiptNo);
            await dialog.getByRole('button', { name: 'Löschen' }).click();
            await expect(row).toHaveCount(0);
        });
});
