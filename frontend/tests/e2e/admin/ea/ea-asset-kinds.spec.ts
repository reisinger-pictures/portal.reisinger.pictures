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
});
