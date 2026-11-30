import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * N1 (#202): the first switch to „Private Anlagen" briefly showed the empty
 * state although the API delivered assets. The panel mounts with SWR data
 * undefined, so `shown.length === 0` was true before the request resolved.
 *
 * The request is held by a route handler to make the intermediate state
 * deterministic instead of relying on a race. All assertions stay scoped to
 * <main> and the private panel (D-10) and follow the viewport's rendered
 * markup (table from md, cards below).
 */
test.describe('EAR Private Anlagen — kein leerer Zwischenzustand (#202)', () => {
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

    async function createPrivateAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
    ): Promise<void> {
        const response = await page.request.post('/api/management/ea/assets', {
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
        expect(response.status(), await response.text()).toBe(201);
    }

    test('zeigt beim ersten Tab-Wechsel erst den Ladezustand und dann die Güter',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);
            const stamp = Date.now();
            const names = [0, 1, 2].map((index) => `E2E-Ladezustand-${stamp}-${index}`);
            for (const name of names) await createPrivateAsset(page, headers, name);

            const main = page.getByRole('main');
            await new SidebarHelper(page).navigateTo('EA Rechnung');

            // Der Live-Weg: Einstellungen → Buchungen → Private Anlagen.
            await page.getByRole('tab', {name: 'Einstellungen', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Unternehmensdaten', exact: true}))
                .toBeVisible({timeout: 30_000});
            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Buchungen', exact: true}))
                .toBeVisible({timeout: 30_000});

            const assetRoute = '**/api/management/ea/assets*';
            let release = () => {};
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            await page.route(assetRoute, async (route) => {
                await gate;
                await route.continue();
            });

            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="private"]');
            try {
                await page.getByRole('tab', {name: 'Private Anlagen', exact: true}).click();
                await expect(panel.getByTestId('ea-assets-loading')).toBeVisible({timeout: 20_000});
                await expect(panel.getByText(/keine Anlagen erfasst/)).toHaveCount(0);
                await expect(panel.getByRole('heading', {name: 'Private Anlagen', exact: true}))
                    .toBeVisible();
            } finally {
                release();
                await page.unroute(assetRoute);
            }

            await expect(panel.getByTestId('ea-assets-loading')).toHaveCount(0);
            await expect(panel.getByText(/keine Anlagen erfasst/)).toHaveCount(0);
            for (const name of names) {
                const asset = panel.locator('article:visible, tr:visible')
                    .filter({hasText: name}).first();
                await expect(asset).toBeVisible({timeout: 20_000});
            }
        });
});
