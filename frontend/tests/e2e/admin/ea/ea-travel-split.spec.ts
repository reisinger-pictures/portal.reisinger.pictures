import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Issue #285: eine mehrtägige Reise wird über ganze Tage und Nächte
 * aufgeteilt, nicht über Prozent oder BT/PT-Minuten. Die Inline-Übersicht
 * zeigt jede Einheit mit Nutzung und Grund; Desktop nutzt Tabellen, das
 * Telefon Karten mit vollständigen Labels.
 *
 * Läuft in beiden Projekten (Desktop und Mobile Chrome); die Device-Auswahl
 * steuert nur, welche der beiden Darstellungen geprüft wird.
 */
test.describe('Reise mit Tages-/Nachtaufteilung (#285)', () => {
    let helper: E2ESessionHelper;
    let admin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        admin = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('10 Tage / 6 Nächte / 4 Geschäftstage: Übersicht, Speichern, Liste',
        {tag: ['@feature:ea-travel-split', '@regression', '@mobile']}, async ({page}) => {
            await new AuthHelper(page).login(admin.email, admin.password);
            await new SidebarHelper(page).navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await page.getByRole('tab', {name: 'Reisen', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Reisekosten', exact: true})).toBeVisible();
            await expect(main.getByLabel('Fahrzeug').locator('option').first()).toBeAttached();

            // #285: "Tage"/"Nächte" are substrings of the new business fields,
            // so every count uses the canonical aria-label with exact matching.
            await main.getByLabel('Reisetage', { exact: true }).fill('10');
            await expect(main.getByLabel('Nächte', { exact: true })).toHaveValue('9');
            await main.getByLabel('Nächte', { exact: true }).fill('6');
            await main.getByLabel('Geschäftliche Tage', { exact: true }).fill('4');
            await main.getByLabel('Geschäftliche Nächte', { exact: true }).fill('5');
            await expect(main.getByTestId('ea-travel-private-days')).toContainText('Private Tage: 6');
            await expect(main.getByTestId('ea-travel-private-nights')).toContainText('Private Nächte: 1');
            // `exact` prevents a match on "Standard-Betriebsanteil (%)" in <main>.
            await expect(main.getByLabel('Betriebsanteil (%)', { exact: true })).toHaveCount(0);

            await main.getByRole('button', {name: 'Reisekosten berechnen'}).click();
            await expect(main.getByTestId('ea-travel-overview')).toBeVisible();
            await expect(main.getByTestId('ea-travel-day-overview')).toContainText('Geschäftlich: 4 von 10 Tagen');
            await expect(main.getByTestId('ea-travel-night-overview')).toContainText(
                'Geschäftlich: 5 von 6 Nächten',
            );

            const isMobile = test.info().project.name === 'Mobile Chrome';

            if (isMobile) {
                await expect(main.getByTestId('ea-travel-day-card-5')).toContainText('Privat – kein Abzug');
                await expect(main.getByTestId('ea-travel-night-card-6')).toContainText(/Nutzung\s*Privat/);
                await expect(main.getByTestId('ea-travel-day-total-mobile')).toBeVisible();
            } else {
                await expect(main.getByTestId('ea-travel-day-row-5')).toContainText('Privat – kein Abzug');
                await expect(main.getByTestId('ea-travel-night-row-6')).toContainText('Privat – kein Abzug');
            }

            const receiptNo = `E2E-SPLIT-${Date.now()}`;
            await main.getByLabel('Belegnummer', {exact: true}).fill(receiptNo);
            await main.getByRole('button', {name: 'Reise speichern', exact: true}).click();
            await expect(main.getByText(/Reise gespeichert und gebucht\. Belegnummer:/)).toBeVisible();

            if (isMobile) {
                const tripCard = main.getByTestId('ea-travel-cards').locator('article').filter({hasText: receiptNo});
                await expect(tripCard).toBeVisible();
                await expect(tripCard).toContainText('4 Geschäftstage · 5 Geschäftsnächte');
            } else {
                const row = main.getByRole('row', {name: new RegExp(receiptNo)});
                await expect(row).toBeVisible();
                await expect(row).toContainText('4 Geschäftstage · 5 Geschäftsnächte');
            }
        });
});
