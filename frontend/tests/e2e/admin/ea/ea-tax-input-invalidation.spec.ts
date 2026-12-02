import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #239 Befund 8 (#219/#220): eine Eingabeänderung darf ein altes Steuer-
 * Ergebnis nicht stehen lassen, als wäre es aktuell.
 *
 * Beide Panels behalten das letzte Ergebnis sichtbar und markieren es als
 * „veraltet" (`ea-vat-stale`, `ea-income-tax-stale`). Der Test prüft genau
 * diesen Übergang: rechnen → ändern → Banner sichtbar → neu rechnen → Banner
 * weg. Die KZ-Tabelle belegt, dass wirklich ein Ergebnis vorliegt.
 *
 * Die Panels sind pro Cockpit-Monat/Jahr gemountet (#254); der Test bleibt im
 * Vorgabemonat. Locators sind auf <main> gescoped (D-10).
 */
test.describe('EAR Steuer-Eingaben invalidieren das Ergebnis (#220, #239)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openEa(page: Page): Promise<Locator> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        return page.getByRole('main');
    }

    test('USt: geänderte Eingabe markiert die Kennzahlen als veraltet',
        {tag: ['@feature:ea-tax-inputs']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'USt', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Umsatzsteuer', exact: true}))
                .toBeVisible({timeout: 30_000});

            await main.getByLabel('Kleinunternehmer-Umsatz (€)').fill('1000');
            await main.getByRole('button', {name: 'Kennzahlen berechnen'}).click();
            await expect(main.getByRole('cell', {name: 'KZ 016'})).toBeVisible({timeout: 20_000});
            await expect(main.getByTestId('ea-vat-stale')).toHaveCount(0);

            await main.getByLabel('Kleinunternehmer-Umsatz (€)').fill('2000');
            const stale = main.getByTestId('ea-vat-stale');
            await expect(stale).toBeVisible();
            await expect(stale).toContainText('Bitte neu berechnen');
            // The old numbers stay readable, but no longer as current ones.
            await expect(main.getByRole('cell', {name: 'KZ 016'})).toBeVisible();

            await main.getByRole('button', {name: 'Kennzahlen berechnen'}).click();
            await expect(stale).toHaveCount(0);
            await expect(main.getByRole('cell', {name: 'KZ 016'})).toBeVisible();
        });

    test('Einkommensteuer: geänderter Gewinn markiert das Ergebnis als veraltet',
        {tag: ['@feature:ea-tax-inputs']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Steuer', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Einkommensteuer', exact: true}))
                .toBeVisible({timeout: 30_000});

            await main.getByLabel('Gewinn (€)').fill('30000');
            await main.getByRole('button', {name: 'Steuer berechnen'}).click();
            await expect(main.getByText('Aufteilung der Einkommensteuer')).toBeVisible({timeout: 20_000});
            await expect(main.getByTestId('ea-income-tax-stale')).toHaveCount(0);

            await main.getByLabel('Gewinn (€)').fill('40000');
            const stale = main.getByTestId('ea-income-tax-stale');
            await expect(stale).toBeVisible();
            await expect(stale).toContainText('Bitte neu berechnen');
            await expect(main.getByText('Aufteilung der Einkommensteuer')).toBeVisible();

            await main.getByRole('button', {name: 'Steuer berechnen'}).click();
            await expect(stale).toHaveCount(0);
            await expect(main.getByText('Aufteilung der Einkommensteuer')).toBeVisible();
        });
});
