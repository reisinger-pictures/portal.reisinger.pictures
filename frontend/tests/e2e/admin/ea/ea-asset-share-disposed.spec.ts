import { test, expect } from '@playwright/test';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import {
    EA_ASSET_SHARE_YEAR,
    assetUpdate,
    createAsset,
    login,
    openAssets,
    visibleAsset,
} from '../../helpers/EaAssetShareHelper';

/**
 * #379: ein ausgeschiedenes Anlagegut lässt sich nur im Ausscheidungsjahr
 * (letzten Jahr) anteilig ändern; im Folgejahr ist die Eingabe gesperrt.
 * Die Ausscheidung selbst antwortet mit 201 (#348, siehe Test).
 *
 * Navigation ist SPA-only; alle Locators sind auf <main> und die Karte des
 * Anlageguts begrenzt (D-10 in features/e2e-test-strategy.md). Playwright
 * läuft auf dem Entwicklungsrechner nicht (RAM-Policy); die CI ist das
 * Gate für diese Spec.
 */
test.describe('EAR · Betriebsanteil ausgeschiedener Anlagegüter (#379)', {lock: ['ea-month-2026-12']}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const year = EA_ASSET_SHARE_YEAR;

    test('allows a disposed business asset share change in its final year only',
        { tag: ['@regression', '@feature:ea-asset-share'] }, async ({ page }) => {
            const headers = await login(page, superAdmin);
            // Future years are selectable only after a booking exists there.
            // Prepare another asset so 2027 is present in `active_years`.
            await createAsset(page, headers, `V379-Aktives-Jahr-${Date.now()}`, 100, year);
            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: {year: year + 1},
            });
            expect(prepared.ok(), await prepared.text()).toBe(true);
            // The E2E brand is shared across the shard and the preparation
            // prepares AfA rows for ALL assets, so an exact count is not
            // isolable here (CI 48877714936: expected 1, received 22). The
            // intent is only that preparation happened and year + 1 is now
            // present in `active_years`, so the year selector offers it.
            expect((await prepared.json() as {prepared: {afa: number}}).prepared.afa)
                .toBeGreaterThanOrEqual(1);
            const yearsResponse = await page.request.get('/api/management/ea/years', { headers });
            expect(yearsResponse.ok(), await yearsResponse.text()).toBe(true);
            const yearsBody = await yearsResponse.json() as {active_years: number[]};
            expect(yearsBody.active_years).toContain(year + 1);

            const name = `V379-Betrieb-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 100, year);
            expect(asset.scope).toBe('business');

            const disposed = await page.request.post(`/api/management/ea/assets/${asset.id}/dispose`, {
                headers,
                data: {disposed_on: `${year}-12-10`, disposal_proceeds_cents: 125000},
            });
            // #348: die erste Ausscheidung antwortet mit 201, nur ein Replay
            // liefert 200 (06-api-contracts.md „Ausscheidung mit Stichtag").
            expect(disposed.status(), await disposed.text()).toBe(201);

            const main = await openAssets(page);
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
            const row = visibleAsset(panel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });
            await expect(row.getByTestId('ea-asset-disposed-badge'))
                .toContainText(`ausgeschieden am 10.12.${year}`);

            const input = row.getByTestId('ea-asset-share-input');
            await expect(input).toBeVisible();
            const update = assetUpdate(page, asset.id);
            await input.fill('80');
            const updateResponse = await update;
            expect(updateResponse.status(), await updateResponse.text()).toBe(200);
            await expect(row.getByTestId('ea-asset-share-state')).toHaveText('Gespeichert');
            await expect(input).toHaveValue('80');

            const planResponse = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, {headers});
            expect(planResponse.ok(), await planResponse.text()).toBe(true);
            const planBody = await planResponse.json() as {
                asset: {years: Array<{year: number}>};
            };
            expect(planBody.asset.years.map((candidate) => candidate.year)).toContain(year);
            expect(planBody.asset.years.map((candidate) => candidate.year)).not.toContain(year + 1);

            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year + 1));
            await expect(yearSelect).toHaveValue(String(year + 1));
            const followingYearRow = visibleAsset(panel, name);
            await expect(followingYearRow).toBeVisible({timeout: 20_000});
            await expect(followingYearRow.getByTestId('ea-asset-share-input')).toHaveCount(0);
            await expect(followingYearRow.getByTestId('ea-asset-share-unavailable'))
                .toHaveText('Ein ausgeschiedenes Anlagegut kann nur bis zum Ausscheidungsjahr geändert werden.');
        });
});
