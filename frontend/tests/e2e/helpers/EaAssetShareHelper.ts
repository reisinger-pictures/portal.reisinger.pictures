import { expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from './AuthHelper';
import { browserAuthHeadersFromPage } from './BrowserAuthHeaders';
import { SidebarHelper } from './SidebarHelper';

/** Shared year for the EA asset-share specs (ea-asset-share*.spec.ts). */
export const EA_ASSET_SHARE_YEAR = 2026;

export async function login(page: Page, credentials: { email: string; password: string }) {
    await new AuthHelper(page).login(credentials.email, credentials.password);
    return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
}

export async function openAssets(page: Page): Promise<Locator> {
    const sidebar = new SidebarHelper(page);
    await sidebar.navigateTo('EA Rechnung');
    await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
    const main = page.getByRole('main');
    await expect(main.getByRole('heading', { name: 'Anlagenverzeichnis', exact: true })).toBeVisible();
    return main;
}

/** #387: cards only at every width — the asset's card is its `<article>`. */
export function visibleAsset(panel: Locator, name: string): Locator {
    return panel.locator('article:visible').filter({ hasText: name }).first();
}

export async function createAsset(
    page: Page,
    headers: Record<string, string>,
    name: string,
    businessShare: number,
    year: number,
): Promise<{ id: number; scope: string }> {
    const response = await page.request.post('/api/management/ea/assets', {
        headers,
        data: {
            name,
            invoice_no: `R-${name}`,
            supplier: 'Lieferant',
            purchase_date: `${year}-01-15`,
            cost_cents: 240000,
            useful_life_years: 3,
            business_share: businessShare,
            method: 'linear',
        },
    });
    expect(response.status()).toBe(201);
    return (await response.json() as { asset: { id: number; scope: string } }).asset;
}

export async function businessUseCents(page: Page, headers: Record<string, string>, assetId: number, year: number): Promise<number> {
    const response = await page.request.get(`/api/management/ea/assets/${assetId}/plan`, { headers });
    expect(response.ok(), `asset plan failed: ${await response.text()}`).toBe(true);
    const body = await response.json() as {
        asset: { years: Array<{ year: number; business_use_cents: number }> };
    };
    const row = body.asset.years.find((candidate) => candidate.year === year);
    expect(row).toBeDefined();
    return row?.business_use_cents ?? -1;
}

export function assetUpdate(page: Page, assetId: number) {
    return page.waitForResponse((response) =>
        response.request().method() === 'PUT'
        && response.url().endsWith(`/api/management/ea/assets/${assetId}`));
}
