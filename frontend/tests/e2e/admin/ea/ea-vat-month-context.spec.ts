import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #254 — die Umsatzsteuer-Berechnung startet im Cockpit-Monat, nicht im Januar.
 * Geprüft werden drei sichtbare Quarten desselben Zustands: URL-Parameter,
 * Monatsauswahl im <main> und die Kopfzeile des USt-Panels. Die Auswahl bleibt
 * benutzeränderlich; dieser Test prüft nur den Anfangswert nach einem
 * Cockpit-Wechsel. Navigation: zuerst Tab, dann Monat — ohne `page.goto`.
 */
test.describe('EAR Umsatzsteuer folgt dem Cockpit-Monat (#254)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Monat 9 und 12: Auswahl und Kopfzeile stimmen mit dem Cockpit überein',
        {tag: ['@regression']}, async ({page}) => {
            await new AuthHelper(page).login(superAdmin.email);
            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'USt', exact: true}).click();

            const main = page.getByRole('main');
            const monthSelect = main.getByRole('combobox', {name: 'Monat'});
            await expect(monthSelect).toBeVisible({timeout: 30_000});
            const year = String(new Date().getUTCFullYear());
            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(year);
            await expect(yearSelect).toHaveValue(year);

            const rail = page.getByRole('complementary', {name: 'Monate'});
            for (const [month, name] of [[9, 'September'], [12, 'Dezember']] as const) {
                const toggle = rail.getByTestId('ea-months-toggle');
                if (await toggle.isVisible()) await toggle.click();
                await rail.getByTestId(`ea-month-option-${month}`).click();

                await expect(page).toHaveURL(new RegExp(`[?&]monat=${month}(?:&|$)`));
                await expect(monthSelect).toHaveValue(String(month));
                await expect(monthSelect.locator('option:checked')).toHaveText(name);
                await expect(main.getByTestId('ea-vat-month')).toContainText(`${name} ${year}`);
            }
        });
});
