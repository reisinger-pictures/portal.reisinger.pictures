import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-131/#289: genau 50 % darf in beiden Verzeichnissen liegen. Der Wechsel
 * läuft über eine ausdrückliche Aktion mit Pflichtbegründung und erzeugt einen
 * documentation-only Verzeichniswechsel-Beleg.
 *
 * Navigation ist SPA-only; alle Locators sind auf <main> und das Panel begrenzt
 * (D-10). Playwright läuft auf dem Entwicklungsrechner nicht (RAM-Policy); die
 * CI ist das Gate für diese Spec.
 */
test.describe('EAR · Verzeichniswechsel mit Beleg (D-131, #289)', {lock: [`ea-month-${new Date().getUTCFullYear()}-12`]}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const year = new Date().getUTCFullYear();

    async function login(page: Page) {
        await new AuthHelper(page).login(superAdmin.email);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openAssets(page: Page, tab: 'Anlagenverzeichnis' | 'Nutzungseinlagen'): Promise<Locator> {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));
        await page.getByRole('tab', { name: tab, exact: true }).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: tab, exact: true })).toBeVisible();
        return main;
    }

    function visibleAsset(panel: Locator, name: string): Locator {
        return panel.locator('article:visible').filter({ hasText: name }).first();
    }

    test('wechselt bei 50 % mit Begründung und aktualisiert beide Verzeichnisse', { tag: ['@feature:ea-asset-directory-switch', '@regression'] }, async ({ page }) => {
        const headers = await login(page);
        const name = `D131-Wechsel-${Date.now()}`;
        const created = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                supplier: 'Lieferant',
                purchase_date: `${year}-01-01`,
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: 50,
                scope: 'business',
                method: 'linear',
            },
        });
        expect(created.status(), await created.text()).toBe(201);
        const assetId = ((await created.json()) as { asset: { id: number; scope: string } }).asset.id;

        const main = await openAssets(page, 'Anlagenverzeichnis');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        const row = visibleAsset(panel, name);
        await expect(row).toBeVisible({ timeout: 20_000 });

        await row.getByTestId('ea-asset-directory-switch-open').click();
        const dialog = main.getByTestId('ea-directory-switch-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('ea-directory-switch-explanation'))
            .toContainText('dokumentiert nur und bucht selbst nichts');
        const reason = dialog.getByTestId('ea-directory-switch-reason');
        const confirm = dialog.getByTestId('ea-directory-switch-confirm');
        await expect(confirm).toBeDisabled();

        await reason.fill('zu kurz');
        await expect(confirm).toBeDisabled();
        const switchResponse = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith(`/api/management/ea/assets/${assetId}/switch-directory`)
            && response.status() === 200);
        await reason.fill('Die Nutzung wechselt dauerhaft in den Betrieb.');
        await confirm.click();
        expect((await switchResponse).ok()).toBe(true);

        const body = await (await switchResponse).json() as {
            asset: { scope: string };
            document: { receipt_no: string | null; original_name: string } | null;
        };
        expect(body.asset.scope).toBe('nutzungseinlage');
        // #384: der Wechsel schreibt nur den Datensatz. Beleg, PDF und WECHSEL-
        // Nummer entstehen erst in der Abschlussvorbereitung.
        expect(body.document).toBeNull();
        await expect(panel.getByRole('status')
            .filter({ hasText: 'Der Verzeichniswechsel-Beleg entsteht mit der Abschlussvorbereitung.' }))
            .toBeVisible();
        await expect(dialog).toHaveCount(0);

        // Ein Mutate aktualisiert beide Tabs: das Gut erscheint jetzt in den
        // Nutzungseinlagen und nicht mehr im Anlagenverzeichnis.
        await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
        const privatePanel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
        await expect(main.getByRole('heading', { name: 'Nutzungseinlagen', exact: true })).toBeVisible();
        await expect(visibleAsset(privatePanel, name)).toContainText('Verzeichnis wechseln');

        const list = await page.request.get('/api/management/ea/assets', { headers });
        const assets = (await list.json()) as { assets: Array<{ id: number; scope: string }> };
        expect(assets.assets.find((candidate) => candidate.id === assetId)?.scope).toBe('nutzungseinlage');

        // Die Abschlussvorbereitung (derselbe POST, den die UI vor Downloads
        // aufruft) erzeugt den WECHSEL-Beleg: Dokumentzeile mit Nummer und
        // PDF-Name, am Gut verlinkt.
        const prepared = await page.request.post('/api/management/ea/closing-preparation', {
            headers,
            data: { year },
        });
        expect(prepared.status(), await prepared.text()).toBe(200);

        const documentsResponse = await page.request.get(`/api/management/ea/documents?year=${year}`, { headers });
        expect(documentsResponse.ok(), await documentsResponse.text()).toBe(true);
        const documentsBody = await documentsResponse.json() as {
            documents: Array<{ receipt_no: string | null; original_name: string }>;
        };
        const wechsel = documentsBody.documents.find((document) =>
            document.receipt_no?.startsWith(`WECHSEL-${year}-`) === true);
        expect(wechsel?.receipt_no).toMatch(new RegExp(`^WECHSEL-${year}-\\d{3}$`));
        expect(wechsel?.original_name).toMatch(new RegExp(`^Verzeichniswechsel-Beleg-${year}-\\d{2}\\.pdf$`));
    });

    // AN-26: die Gegenrichtung — von den Nutzungseinlagen (50 %) ins
    // Anlagenverzeichnis — mit derselben Begründungspflicht.
    test('wechselt von den Nutzungseinlagen bei 50 % ins Anlagenverzeichnis',
        { tag: ['@feature:ea-asset-directory-switch', '@regression'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `D131-WechselNE-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    supplier: 'Lieferant',
                    purchase_date: `${year}-01-01`,
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 50,
                    scope: 'nutzungseinlage',
                    method: 'linear',
                },
            });
            expect(created.status(), await created.text()).toBe(201);
            const assetId = ((await created.json()) as { asset: { id: number; scope: string } }).asset.id;

            const main = await openAssets(page, 'Nutzungseinlagen');
            const privatePanel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            const row = visibleAsset(privatePanel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });

            await row.getByTestId('ea-asset-directory-switch-open').click();
            const dialog = main.getByTestId('ea-directory-switch-dialog');
            await expect(dialog).toBeVisible();
            const reason = dialog.getByTestId('ea-directory-switch-reason');
            const confirm = dialog.getByTestId('ea-directory-switch-confirm');
            await expect(confirm).toBeDisabled();
            await reason.fill('Die Nutzung wechselt dauerhaft in den Betrieb.');
            await expect(confirm).toBeEnabled();

            const switchResponse = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith(`/api/management/ea/assets/${assetId}/switch-directory`)
                && response.status() === 200);
            await confirm.click();
            expect((await switchResponse).ok()).toBe(true);
            await expect(dialog).toHaveCount(0);

            const body = await (await switchResponse).json() as { asset: { scope: string } };
            expect(body.asset.scope).toBe('business');

            await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
            const businessPanel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
            await expect(main.getByRole('heading', { name: 'Anlagenverzeichnis', exact: true })).toBeVisible();
            await expect(visibleAsset(businessPanel, name)).toContainText('Verzeichnis wechseln');

            const list = await page.request.get('/api/management/ea/assets', { headers });
            const assets = (await list.json()) as { assets: Array<{ id: number; scope: string }> };
            expect(assets.assets.find((candidate) => candidate.id === assetId)?.scope).toBe('business');
        });
});
