import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// D-99 (issue #97): the travel tab is a guided save flow — calculate, check,
// save with a mandatory receipt number, list the stored trips and delete them.
test.describe('Reisekosten speichern (D-99)', () => {
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Speicher-Flow wird einmal geprüft');

    let helper: E2ESessionHelper;
    let admin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        admin = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('berechnet, validiert die Belegnummer, speichert und löscht eine Reise', { tag: ['@feature:ea-travel'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(admin.email, admin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Reisen', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Gespeicherte Reisen', exact: true })).toBeVisible();

        // The vehicle list comes from the pinned reference; the calculate button
        // stays disabled until it has arrived.
        const vehicle = main.getByLabel('Fahrzeug');
        await expect(vehicle.locator('option').first()).toBeAttached();

        await main.getByLabel('Kilometer').fill('120');
        await main.getByLabel('Tage').fill('2');
        await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();

        await expect(main.getByText('Betrieblicher Anteil')).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Reise speichern', exact: true })).toBeVisible();

        // Mandatory receipt number (#120): the save button stays disabled and
        // the inline message names the requirement before any request.
        const saveButton = main.getByRole('button', { name: 'Reise speichern', exact: true });
        await expect(saveButton).toBeDisabled();
        await expect(main.getByTestId('ea-travel-receipt-error')).toContainText('Bitte eine Belegnummer angeben.');

        const receiptNo = `E2E-${Date.now()}`;
        await main.getByLabel('Belegnummer', {exact: true}).fill(receiptNo);
        await expect(saveButton).toBeEnabled();
        await saveButton.click();

        await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
        const row = main.getByRole('row', { name: new RegExp(receiptNo) });
        await expect(row).toBeVisible();
        await expect(row).toContainText('Österreich');

        // Delete needs the confirmation; Playwright auto-dismisses dialogs unless
        // the test accepts them explicitly.
        page.once('dialog', (dialog) => void dialog.accept());
        await main.getByRole('button', { name: `Reise ${receiptNo} löschen` }).click();
        await expect(row).toHaveCount(0);
    });

    // #127: a private trip is stored with purpose = Privat and 0 % share; the
    // API zeroes the deductible amount (EUE-073).
    test('erfasst eine private Reise mit Betriebsanteil 0', { tag: ['@feature:ea-travel'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(admin.email, admin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Reisen', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();

        const vehicle = main.getByLabel('Fahrzeug');
        await expect(vehicle.locator('option').first()).toBeAttached();

        await main.getByLabel('Reiseveranlassung').selectOption('Privat');
        await expect(main.getByTestId('ea-travel-private-hint')).toContainText('Private Reisen sind nicht abziehbar');
        await expect(main.getByLabel('Betriebsanteil (%)')).toHaveValue('0');

        await main.getByLabel('Kilometer').fill('120');
        await main.getByLabel('Tage').fill('2');
        await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();
        await expect(main.getByText('Betrieblicher Anteil')).toBeVisible();

        const receiptNo = `E2E-PRIVAT-${Date.now()}`;
        await main.getByLabel('Belegnummer', {exact: true}).fill(receiptNo);
        await main.getByRole('button', { name: 'Reise speichern', exact: true }).click();

        await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
        const row = main.getByRole('row', { name: new RegExp(receiptNo) });
        await expect(row).toBeVisible();
        // Privat bleibt der abziehbare Betriebsanteil bei 0,00 €; die Gesamt-
        // spalte ist für eine gefahrene Reise nie null.
        await expect(row).toContainText('0,00 €');

        page.once('dialog', (dialog) => void dialog.accept());
        await main.getByRole('button', { name: `Reise ${receiptNo} löschen` }).click();
        await expect(row).toHaveCount(0);
    });
});
