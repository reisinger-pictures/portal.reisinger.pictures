import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// D-99/D-126 (issue #97): the travel tab is a guided save flow — calculate,
// check, save with a receipt number, list the stored trips and delete them.
// #206/#207/#212: the fields are grouped, the share source is explicit and an
// outdated calculation blocks saving; #209: deletion uses the styled dialog.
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

    test('berechnet, zeigt den Gesamtbetrag, markiert veraltete Ergebnisse, speichert und löscht eine Reise', { tag: ['@feature:ea-travel'] }, async ({ page }) => {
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

        // #285 supersedes #207: the business share comes from whole business
        // days/nights, not from a percentage field or derived times. The
        // defaults cover the whole one-day trip, and the hint names the source.
        await expect(main.getByLabel('Geschäftliche Tage', { exact: true })).toHaveValue('1');
        await expect(main.getByLabel('Geschäftliche Nächte', { exact: true })).toHaveValue('0');
        await expect(main.getByTestId('ea-travel-split-hint')).toContainText('Geschäftstagen');

        await main.getByLabel('Kilometer').fill('120');
        await main.getByLabel('Reisetage', { exact: true }).fill('2');
        await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();

        await expect(main.getByText('Betrieblicher Anteil')).toBeVisible();
        // #212: the total is part of the checked result, not only of the list.
        await expect(main.getByTestId('ea-travel-result')).toContainText('Gesamtbetrag der Reise');
        await expect(main.getByTestId('ea-travel-total')).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Reise speichern', exact: true })).toBeVisible();

        // #212: an edit keeps the calculation on screen, marks it as outdated
        // and blocks saving until it has been recalculated.
        await main.getByLabel('Kilometer').fill('150');
        await expect(main.getByTestId('ea-travel-stale')).toContainText('veraltet');
        const saveButton = main.getByRole('button', { name: 'Reise speichern', exact: true });
        await expect(saveButton).toBeDisabled();
        await expect(main.getByTestId('ea-travel-save-blocker')).toContainText('neu berechnen');
        await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();
        await expect(main.getByTestId('ea-travel-stale')).toHaveCount(0);

        // #212: no red pre-touched error on the receipt field. An empty number
        // is allowed; the server assigns one when the trip is saved.
        await expect(saveButton).toBeEnabled();
        await expect(main.getByTestId('ea-travel-save-blocker')).toHaveCount(0);
        await expect(main.getByTestId('ea-travel-receipt-hint')).toContainText('vergibt der Server beim Speichern');

        const receiptNo = `E2E-${Date.now()}`;
        await main.getByLabel('Belegnummer', {exact: true}).fill(receiptNo);
        await expect(saveButton).toBeEnabled();
        await saveButton.click();

        await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
        const row = main.getByRole('row', { name: new RegExp(receiptNo) });
        await expect(row).toBeVisible();
        await expect(row).toContainText('Österreich');

        // #209: the styled dialog names receipt, amount and month; cancelling
        // keeps the trip, confirming removes it.
        const deleteButton = main.getByRole('button', { name: `Reise ${receiptNo} löschen` });
        await deleteButton.click();
        const dialog = page.getByRole('dialog', { name: 'Reise löschen?' });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(receiptNo);
        await expect(dialog).toContainText(/\d+,\d{2}\s*€/);
        await expect(dialog).toContainText(
            /(Jänner|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember) \d{4}/,
        );
        await expect(dialog.getByRole('button', { name: 'Löschen' })).toHaveClass(/btn-error/);

        await dialog.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(dialog).toHaveCount(0);
        await expect(row).toBeVisible();

        await deleteButton.click();
        await dialog.getByRole('button', { name: 'Löschen' }).click();
        await expect(dialog).toHaveCount(0);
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
        await expect(main.getByTestId('ea-travel-split-hint'))
            .toContainText('private Tage und Nächte bleiben ohne Abzug');
        // #285 supersedes #207: purpose makes every unit private, so the
        // business share is a derived 0 without a percentage input. `exact`
        // keeps this from matching "Standard-Betriebsanteil (%)" in <main>.
        await expect(main.getByTestId('ea-travel-private-days')).toContainText('Private Tage: 1');
        await expect(main.getByTestId('ea-travel-private-nights')).toContainText('Private Nächte: 0');
        await expect(main.getByLabel('Betriebsanteil (%)', { exact: true })).toHaveCount(0);

        await main.getByLabel('Kilometer').fill('120');
        await main.getByLabel('Reisetage', { exact: true }).fill('2');
        await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();
        await expect(main.getByText('Betrieblicher Anteil')).toBeVisible();
        // #285: no business units were entered, so every day is private and
        // produces no deduction; there is no time-derived share any more.
        await expect(main.getByTestId('ea-travel-day-row-1')).toContainText('Privat – kein Abzug');

        const receiptNo = `E2E-PRIVAT-${Date.now()}`;
        await main.getByLabel('Belegnummer', {exact: true}).fill(receiptNo);
        await main.getByRole('button', { name: 'Reise speichern', exact: true }).click();

        await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
        const row = main.getByRole('row', { name: new RegExp(receiptNo) });
        await expect(row).toBeVisible();
        // Privat bleibt der abziehbare Betriebsanteil bei 0,00 €; die Gesamt-
        // spalte ist für eine gefahrene Reise nie null.
        await expect(row).toContainText('0,00 €');

        await main.getByRole('button', { name: `Reise ${receiptNo} löschen` }).click();
        const dialog = page.getByRole('dialog', { name: 'Reise löschen?' });
        await expect(dialog).toContainText(receiptNo);
        await dialog.getByRole('button', { name: 'Löschen' }).click();
        await expect(row).toHaveCount(0);
    });
});
