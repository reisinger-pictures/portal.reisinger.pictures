import { test, expect, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// #235: EA selects render a sorted copy of the reference data. These tests
// assert the order property only — never a hardcoded catalogue list — so a
// changed pinned reference does not break them.
test.describe('EA Select-Reihenfolge (#235)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const optionValues = async (select: Locator): Promise<string[]> =>
        select.locator('option').evaluateAll((options) => options
            .map((option) => (option as HTMLOptionElement).value)
            .filter((value) => value !== ''));

    const expectGermanOrder = (values: string[]) => {
        expect(values).toEqual([...values].sort((left, right) => left.localeCompare(right, 'de')));
    };

    test('sortiert die Kategorien des Ausgaben-Dialogs deutsch alphabetisch', { tag: ['@feature:ea-select-order'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen' }).click();
        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(dialog).toBeVisible();

        // The registered field name is the stable hook; the visible label is "Kategorie".
        const select = dialog.locator('select[name="kindType"]');
        await expect.poll(async () => (await optionValues(select)).length).toBeGreaterThan(1);
        const values = await optionValues(select);
        expectGermanOrder(values);
    });

    test('sortiert Fahrzeuge und stellt Österreich bei den Reisezielen voran', { tag: ['@feature:ea-select-order'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Reisen', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();

        const vehicleSelect = main.getByLabel('Fahrzeug');
        await expect.poll(async () => (await optionValues(vehicleSelect)).length).toBeGreaterThan(1);
        const vehicles = await optionValues(vehicleSelect);
        expectGermanOrder(vehicles);

        const countrySelect = main.getByLabel('Reiseziel');
        const countries = await optionValues(countrySelect);
        expect(countries.length).toBeGreaterThan(1);
        // #235: documented default exception — Österreich is the pinned default destination.
        expect(countries[0]).toBe('Österreich');
        expectGermanOrder(countries.slice(1));
    });
});
