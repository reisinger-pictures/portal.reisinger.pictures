import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #317 — Die Monatsübersicht und die Auswertungen verlinken die zwei
 * Export-Endpunkte: `scope=signed` für die signierte PDF-Fassung, `scope=all`
 * für ein ZIP mit Bericht und Belegen. Beide sind einfache, authentifizierte
 * `<a>`-Links ohne `target`, also Browser-Downloads wie die übrigen EA-PDFs.
 *
 * Navigation rein über die SPA (Login → Sidebar → Tab), ohne `page.goto`.
 * Alle Locators sind auf `<main>` gescoped (D-10); die Monatslinks werden
 * zusätzlich auf die Monatsübersicht, die Jahreslinks auf die Auswertungen
 * eingegrenzt, damit die doppelte Beschriftung „Alles als ZIP herunterladen"
 * eindeutig bleibt.
 */
test.describe('EAR Export — Download-Links (#317)', () => {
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
        await expect(page.getByRole('tablist')).toBeVisible({timeout: 30_000});
        return page.getByRole('main');
    }

    async function selectedYear(page: Page): Promise<string> {
        return page.getByRole('combobox', {name: 'Jahr', exact: true}).inputValue();
    }

    test('Monatsübersicht verlinkt signiertes PDF und Alles-ZIP mit dem gewählten Monat',
        {tag: ['@feature:ea-export']}, async ({page}) => {
            const main = await openEa(page);
            await expect(page).toHaveURL(/[?&]jahr=\d{4}(?:&|$)/);
            await expect(page).toHaveURL(/[?&]monat=\d{1,2}(?:&|$)/);

            const year = await selectedYear(page);
            const month = new URL(page.url()).searchParams.get('monat');
            expect(month).not.toBeNull();

            const overview = main.locator('section')
                .filter({has: main.getByText('Monatsübersicht', {exact: true})});
            await expect(overview).toBeVisible();

            const signed = overview.getByRole('link', {name: 'Signiertes PDF herunterladen'});
            await expect(signed).toBeVisible();
            await expect(signed).toHaveAttribute(
                'href', `/api/management/ea/export/month?year=${year}&month=${month}&scope=signed`);
            await expect(signed).not.toHaveAttribute('target');

            const all = overview.getByRole('link', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toBeVisible();
            await expect(all).toHaveAttribute(
                'href', `/api/management/ea/export/month?year=${year}&month=${month}&scope=all`);
            await expect(all).not.toHaveAttribute('target');

            // Der bestehende Signier-Weg bleibt daneben erhalten und öffnet
            // weiterhin den Dialog — die Links ersetzen ihn nicht.
            await expect(overview.getByRole('button', {name: 'Monat signieren'})).toBeEnabled();
        });

    test('Auswertungen verlinken Jahres-PDF, signiertes Jahres-PDF und Alles-ZIP',
        {tag: ['@feature:ea-export']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Auswertungen', exact: true}).click();

            const analytics = main.getByRole('heading', {name: 'Auswertungen', exact: true})
                .locator('xpath=../..');
            await expect(analytics).toBeVisible({timeout: 30_000});
            const year = await selectedYear(page);

            const annual = analytics.getByRole('link', {name: 'Jahresübersicht als PDF'});
            await expect(annual).toHaveAttribute('href', `/api/management/ea/pdf/annual?year=${year}`);

            const signed = analytics.getByRole('link', {name: 'Signiertes Jahres-PDF herunterladen'});
            await expect(signed).toHaveAttribute(
                'href', `/api/management/ea/export/year?year=${year}&scope=signed`);
            await expect(signed).not.toHaveAttribute('target');

            const all = analytics.getByRole('link', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toHaveAttribute(
                'href', `/api/management/ea/export/year?year=${year}&scope=all`);
            await expect(all).not.toHaveAttribute('target');

            // Die Monatsaktionen bleiben im selben <main> sichtbar, zeigen aber
            // weiterhin auf den Monats-Endpunkt und nicht auf den Jahres-Endpunkt.
            await expect(main.getByRole('link', {name: 'Signiertes PDF herunterladen'}))
                .toHaveAttribute('href', new RegExp(`/export/month\\?year=${year}&month=\\d{1,2}&scope=signed$`));
        });
});
