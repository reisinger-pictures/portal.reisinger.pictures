import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-93 / EUE-051: the GWG hint is shown only for a business asset in its
 * acquisition year. Both low-cost assets are created via the API (the SPA has
 * no asset dialog) before the panel mounts, because SWR does not revalidate on
 * focus. Navigation is SPA-only and all locators are scoped to <main> and the
 * `ea-assets-panel` testid (D-10). Playwright cannot run on the development
 * host (RAM policy), so CI is the gate for this spec.
 */
test.describe('EAR · GWG nur im Erwerbsjahr (D-93)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const year = 2026;
    // AN-16: die Karte nennt dieselbe dynamisch formatierte Grenze wie der
    // GWG-Bereich (de-DE mit NO-BREAK SPACE vor dem €), keinen Festwert.
    const hint = '• Unter GWG-Grenze (1.000,00 €) - evtl. sofort im A-Blatt erfassen';

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function createLowCostAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
        businessShare: number,
        costCents = 80000,
    ): Promise<void> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: `${year}-01-15`,
                cost_cents: costCents,
                useful_life_years: 3,
                business_share: businessShare,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    test('GWG-Badge und Hinweis nur beim Betriebsgut im Erwerbsjahr', { tag: ['@feature:ea-gwg-rule'] }, async ({ page }) => {
        const headers = await login(page);
        const suffix = Date.now();
        const privateName = `D93-Privat-${suffix}`;
        const businessName = `D93-Betrieb-${suffix}`;
        // AN-26: die Grenze selbst ist nicht mehr „unter" der Grenze.
        const atLimitName = `D93-Grenze-${suffix}`;

        await createLowCostAsset(page, headers, privateName, 30);
        await createLowCostAsset(page, headers, businessName, 100);
        await createLowCostAsset(page, headers, atLimitName, 100, 100000);

        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
        // Seit 2026-11-28 sind die beiden Verzeichnisse eigene Tabs; jedes Gut
        // erscheint nur in seinem eigenen (D-10: Scope über <main>).
        const main = page.getByRole('main');
        const businessPanel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await expect(businessPanel.getByRole('heading', { name: 'Anlagenverzeichnis' })).toBeVisible();

        // #387: cards only — `:visible` names the asset's card.
        const businessRow = businessPanel.locator('article:visible')
            .filter({ hasText: businessName }).first();
        await expect(businessRow).toBeVisible();

        // Betriebsgut im Erwerbsjahr unter der Grenze: Hinweis mit der dynamisch formatierten Grenze.
        await expect(businessRow.getByText('GWG', { exact: true })).toBeVisible();
        await expect(businessRow.getByTestId('ea-gwg-hint')).toHaveText(hint);

        // AN-26/Grenze: exakt 1.000,00 € ist nicht GWG (strikt unter der Grenze).
        const atLimitRow = businessPanel.locator('article:visible')
            .filter({ hasText: atLimitName }).first();
        await expect(atLimitRow).toBeVisible();
        await expect(atLimitRow.getByText('GWG', { exact: true })).toHaveCount(0);
        await expect(atLimitRow.getByTestId('ea-gwg-hint')).toHaveCount(0);

        await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
        const privatePanel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
        const privateRow = privatePanel.locator('article:visible')
            .filter({ hasText: privateName }).first();
        await expect(privateRow).toBeVisible();

        // Privatanlagen sind immer linear: kein GWG-Badge, kein GWG-Hinweis.
        // Das per-Zeilen-„Privat"-Badge entfällt seit der eigenen Privat-Ansicht.
        await expect(privateRow.getByText('GWG', { exact: true })).toHaveCount(0);
        await expect(privateRow.getByTestId('ea-gwg-hint')).toHaveCount(0);
        await expect(privateRow.getByText('Privat', { exact: true })).toHaveCount(0);
    });
});
