import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Portal #90 / D-93 in features/ea/04-data-model.md: der Abschreibungsverlauf
 * zeigt linear vs. degressiv je Kalenderjahr, der degressive Satz bleibt ein
 * Eingabefeld (1–30 %, DEG-002), und degressiv ist nur für Neuware im
 * Betriebsverzeichnis zulässig.
 *
 * Gerechnet wird gegen `GET /ea/assets/compare`; gebucht wird in diesem Test
 * nichts, die Anlage wird nur projiziert.
 */
test.describe('EAR Abschreibungsprojektion (D-93, #90)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('degressiver Satz ist wählbar und bei Gebrauchtware gesperrt', { tag: ['@feature:ea-depreciation-projection'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const businessPanel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await businessPanel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();

        await dialog.getByLabel('Bezeichnung').fill(`Projektion-${Date.now()}`);
        await dialog.getByLabel('Rechnungsnummer des Lieferanten').fill(`PROJ-${Date.now()}`);
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('20000');
        await dialog.getByLabel('Nutzungsdauer (Jahre)').fill('10');

        const projection = dialog.getByTestId('ea-depreciation-projection');
        const rate = dialog.getByLabel('Degressiver Satz (%)');

        await test.step('Vorgabe 30 % und degressiver Abschlag im ersten Jahr', async () => {
            await expect(rate).toBeVisible({ timeout: 20_000 });
            await expect(rate).toHaveValue('30');
            // 20.000 € × 30 % = 6.000,00 € degressiv; linear 20.000 / 10 = 2.000,00 €.
            // `exact` ist Pflicht: sonst matcht „16.000,00 €" aus der
            // Restbuchwert-Spalte die Substring-Suche nach „6.000,00 €".
            await expect(projection.getByRole('cell', { name: '6.000,00 €', exact: true }).first()).toBeVisible({ timeout: 20_000 });
            await expect(projection.getByRole('cell', { name: '2.000,00 €', exact: true }).first()).toBeVisible();
            await expect(projection.getByRole('columnheader', { name: 'Rest degressiv', exact: true })).toBeVisible();
        });

        await test.step('Ein anderer Satz ändert die Projektion', async () => {
            // 20.000 € × 20 % = 4.000,00 €; die 30-%-Zeile verschwindet.
            await rate.fill('20');
            // Nur die Zeile des ersten Jahres prüfen: „6.000,00 €" steht bei
            // 20 % weiterhin in der Spalte Restbuchwert linear (2032), und
            // „4.000,00 €" taucht dort ebenfalls auf (2033).
            const firstYearRow = projection.getByRole('row').filter({ hasText: '2026' }).first();
            await expect(firstYearRow.getByRole('cell', { name: '4.000,00 €', exact: true })).toBeVisible({ timeout: 20_000 });
            await expect(firstYearRow.getByRole('cell', { name: '6.000,00 €', exact: true })).toHaveCount(0);
        });

        await test.step('Gebrauchtware schließt degressiv aus (D-93)', async () => {
            await dialog.getByLabel('Gebraucht gekauft').check();
            await expect(rate).toHaveCount(0);
            await expect(dialog.getByRole('button', { name: 'Degressiv anlegen' })).toHaveCount(0);
            await expect(dialog.getByRole('button', { name: 'Linear anlegen' })).toBeVisible();
        });

        await dialog.getByRole('button', { name: 'Schließen' }).click();
        // Getippte Werte machen den Dialog „dirty": der gemeinsame Schutz aus
        // #221/#239 fragt vor dem Verwerfen nach.
        await page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' })
            .getByRole('button', { name: 'Verwerfen' }).click();
        await expect(dialog).toHaveCount(0);
    });
});
