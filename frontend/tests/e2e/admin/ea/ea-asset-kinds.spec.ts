import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-128 (#151): Grund und Boden ist ein ausdrücklicher Sonderfall.
 *
 * Der Anlagegut-Dialog fragt die Wirtschaftsgutart ab; bei Grund und Boden
 * verschwinden Nutzungsdauer, AfA-Kategorie und AfA-Projektion, und der
 * gespeicherte Payload trägt weder Kennzahl noch Nutzungsdauer. Alle Locators
 * sind über `<main>` gescoped (D-10).
 */
test.describe('EAR · Wirtschaftsgutarten (D-128)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Grund und Boden wird ohne Nutzungsdauer, Kategorie und Plan angelegt', { tag: ['@feature:ea-asset-kinds'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();

        const name = `Grundstück-${Date.now()}`;
        await dialog.getByLabel('Wirtschaftsgutart').selectOption('land');

        await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toHaveCount(0);
        await expect(dialog.getByLabel('AfA-Kategorie')).toHaveCount(0);
        await expect(dialog.getByLabel('Degressiver Satz (%)')).toHaveCount(0);
        await expect(dialog.getByTestId('ea-depreciation-projection')).toHaveCount(0);
        await expect(dialog.getByText(/Grund und Boden wird nicht abgeschrieben/)).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Anlegen' })).toBeDisabled();

        await dialog.getByLabel('Bezeichnung').fill(name);
        await dialog.getByLabel('Rechnungsnummer').fill(`GB-${Date.now()}`);
        await dialog.getByLabel('Lieferant').fill('Gemeinde');
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('50000');

        const submit = dialog.getByRole('button', { name: 'Anlegen' });
        await expect(submit).toBeEnabled();

        const [response] = await Promise.all([
            page.waitForResponse((candidate) => candidate.url().endsWith('/api/management/ea/assets')
                && candidate.request().method() === 'POST'),
            submit.click(),
        ]);

        expect(response.status()).toBe(201);
        const body = await response.json() as {
            asset: { asset_kind: string; useful_life_years: number | null; category: string | null; years: unknown[] };
        };
        expect(body.asset.asset_kind).toBe('land');
        expect(body.asset.useful_life_years).toBeNull();
        expect(body.asset.category).toBeNull();
        expect(body.asset.years).toHaveLength(0);

        await expect(dialog).toHaveCount(0);
        await expect(panel.locator('article:visible, tr:visible').filter({ hasText: name }).first()).toBeVisible();
    });

    test('Gebäude wählt 2,5 % oder 1,5 % und legt den Satzplan an', { tag: ['@feature:ea-asset-kinds'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();

        await dialog.getByLabel('Wirtschaftsgutart').selectOption('building');
        const rate = dialog.getByLabel('AfA-Satz pro Jahr');
        await expect(rate).toHaveValue('250');
        await expect(rate.getByRole('option', { name: '2,5 % pro Jahr' })).toHaveCount(1);
        await expect(rate.getByRole('option', { name: '1,5 % pro Jahr' })).toHaveCount(1);
        await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toBeVisible();
        const category = dialog.getByLabel(/AfA-Kategorie/);
        await expect(category).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Degressiv anlegen' })).toHaveCount(0);

        await dialog.getByLabel('Bezeichnung').fill(`Gebäude-${Date.now()}`);
        await dialog.getByLabel('Rechnungsnummer').fill(`GEB-${Date.now()}`);
        await dialog.getByLabel('Lieferant').fill('Bau GmbH');
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('200000');
        // M1: der Katalogvorschlag bleibt für Gebäude aktiv; nur die
        // Projektionsanzeige entfällt. Die Kategorie wird vorbelegt.
        await expect(category).toHaveValue('Andere Anlagegüter');
        await expect(dialog.getByText(/9130 - Anlagegüter/)).toBeVisible();
        await rate.selectOption('150');

        const submit = dialog.getByRole('button', { name: 'Linear anlegen' });
        await expect(submit).toBeEnabled();

        const [response] = await Promise.all([
            page.waitForResponse((candidate) => candidate.url().endsWith('/api/management/ea/assets')
                && candidate.request().method() === 'POST'),
            submit.click(),
        ]);

        expect(response.status()).toBe(201);
        const body = await response.json() as {
            asset: {
                asset_kind: string;
                building_rate_per_10000: number | null;
                years: Array<{year: number; depreciation_cents: number}>;
            };
        };
        expect(body.asset.asset_kind).toBe('building');
        expect(body.asset.building_rate_per_10000).toBe(150);
        // 200.000 € × 1,5 % = 3.000,00 € pro Jahr; 1,5 % → 67 Planjahre.
        expect(body.asset.years).toHaveLength(67);
        expect(body.asset.years[0].depreciation_cents).toBe(300000);

        await expect(dialog).toHaveCount(0);
    });
});
