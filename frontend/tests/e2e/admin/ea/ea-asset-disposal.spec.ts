import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #348: Ausscheiden und Rücknahme im bestehenden Anlagenverzeichnis.
 *
 * Navigation ausschließlich über die Sidebar und Tabs (`page.goto` ist keine
 * SPA-Navigation), alle Locator auf `<main>` und die Zeile des Guts begrenzt
 * (D-10). Der Test wird auf diesem Host nicht lokal ausgeführt — die
 * Playwright-Suite ist ein CI-Gate; lokal gilt nur `--list`.
 */
test.describe('EAR Anlagegut-Ausscheidung mit Stichtag (#348)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openBusinessDirectory(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Anlagenverzeichnis', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Anlagenverzeichnis', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    async function openPrivateDirectory(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Nutzungseinlagen', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Nutzungseinlagen', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    test('scheidet ein Gut im Anlagenverzeichnis aus und nimmt die Ausscheidung zurück',
        {tag: ['@feature:ea']}, async ({page}) => {
            const headers = await login(page);
            const name = `E2E-Abgang-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    invoice_no: `R-${name}`,
                    supplier: 'Lieferant',
                    purchase_date: '2026-01-15',
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 100,
                    method: 'linear',
                },
            });
            expect(created.status(), await created.text()).toBe(201);
            const assetId = ((await created.json()) as {asset: {id: number}}).asset.id;

            const main = await openBusinessDirectory(page);
            const row = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]')
                .locator('article:visible').filter({hasText: name}).first();
            await expect(row).toBeVisible({timeout: 20_000});
            await row.getByTestId('ea-asset-dispose-open').click();

            const dialog = main.getByTestId('ea-asset-dispose-dialog');
            await expect(dialog).toBeVisible();
            await expect(dialog.getByTestId('ea-dispose-booking-hint')).toContainText('9060');
            await dialog.getByTestId('ea-dispose-date').fill('2026-06-30');
            await dialog.getByTestId('ea-dispose-proceeds').fill('2.710,00');
            await dialog.getByTestId('ea-dispose-confirm').click();

            await expect(row.getByTestId('ea-asset-disposed-badge'))
                .toContainText('ausgeschieden am 30.06.2026', {timeout: 20_000});
            const disposed = await page.request.get(`/api/management/ea/assets/${assetId}/plan`, {headers});
            expect(disposed.ok(), await disposed.text()).toBe(true);
            const plan = (await disposed.json()) as {asset: {status: string; years: Array<{year: number}>}};
            expect(plan.asset.status).toBe('disposed');
            expect(plan.asset.years.map((year) => year.year)).not.toContain(2028);
            expect(plan.asset.years.map((year) => year.year)).toContain(2026);

            await row.getByTestId('ea-asset-dispose-undo').click();
            // #394/L3: die Rücknahme stellt Buchungen wieder her und fragt
            // deshalb wie das Löschen nach (globaler Bestätigungsdialog).
            const undoConfirm = page.locator('.modal-global');
            await expect(undoConfirm.getByRole('heading', {name: 'Ausscheidung zurücknehmen?'})).toBeVisible();
            await undoConfirm.getByRole('button', {name: 'Zurücknehmen'}).click();
            await expect(row.getByTestId('ea-asset-disposed-badge')).toHaveCount(0, {timeout: 20_000});
            const restored = await page.request.get(`/api/management/ea/assets/${assetId}/plan`, {headers});
            expect(restored.ok(), await restored.text()).toBe(true);
            expect(((await restored.json()) as {asset: {status: string}}).asset.status).toBe('active');
        });

    test('scheidet eine Nutzungseinlage rein privat ohne Erlös-Frage aus (#370)',
        {tag: ['@regression', '@feature:ea']}, async ({page}) => {
            const headers = await login(page);
            const name = `E2E-Privatabgang-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    invoice_no: `R-${name}`,
                    supplier: 'Lieferant',
                    purchase_date: '2026-01-15',
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 30,
                    method: 'linear',
                },
            });
            expect(created.status(), await created.text()).toBe(201);

            const main = await openPrivateDirectory(page);
            const row = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]')
                .locator('article:visible').filter({hasText: name}).first();
            await expect(row).toBeVisible({timeout: 20_000});
            await row.getByTestId('ea-asset-dispose-open').click();

            const dialog = main.getByTestId('ea-asset-dispose-dialog');
            await expect(dialog.getByRole('heading', {name: 'Nutzungseinlage ausscheiden'})).toBeVisible();
            await expect(dialog.getByTestId('ea-dispose-proceeds')).toHaveCount(0);
            await expect(dialog.getByTestId('ea-dispose-preview')).toHaveCount(0);
            await dialog.getByTestId('ea-dispose-date').fill('2026-06-30');
            await dialog.getByTestId('ea-dispose-confirm').click();

            const badge = row.getByTestId('ea-asset-disposed-badge');
            await expect(badge).toContainText('ausgeschieden am 30.06.2026', {timeout: 20_000});
            await expect(badge).not.toContainText('Erlös');
            // NE-02/NE-07: nach dem Ausscheiden verspricht das AfA-Feld
            // keine Ausgabe am 31.12. mehr.
            await expect(row.getByTestId('ea-afa-documentation-badge')).toHaveCount(0);
        });
});
