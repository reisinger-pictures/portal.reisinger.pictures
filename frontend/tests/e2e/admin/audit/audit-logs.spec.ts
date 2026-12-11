import { test, expect, Page, APIRequestContext } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { UploadHelper } from '../../helpers/UploadHelper';
import { FormHelper } from '../../helpers/FormHelper';
import { PRICING_STRATEGY_SETTINGS_LOCK, withGlobalSettingsLock } from '../../helpers/GlobalSettingsLock';
import { ModalHelper } from '../../helpers/ModalHelper';
import {browserAuthHeaders} from '../../helpers/BrowserAuthHeaders';

test.describe('Audit Logs (Download Logs)', () => {
    let helper: E2ESessionHelper;
    let photogUser = { email: '', password: '', id: '' };
    let clientUser = { email: '', password: '', id: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        photogUser = await helper.createIsolatedUser('photographer');
        clientUser = await helper.createIsolatedUser('client');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function setupGalleryWithDownload(page: Page, request: APIRequestContext): Promise<string> {
        const auth = new AuthHelper(page);
        const modal = new ModalHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(photogUser.email, photogUser.password);

        const galleryName = `Audit Test ${Math.random().toString(36).substring(2, 10)}`;

        await sidebar.openNewGalleryModal();
        const form = new FormHelper(page, modal);
        await form.fillGalleryModal({
            name: galleryName,
            type: 'Delivery (Downloads)',
            visibility: 'Privat (Nur mit Link / Passwort)',
            freeDownload: true
        });
        const resData = await modal.submitModal('Speichern');
        const galleryId = resData?.gallery?.id;
        if (galleryId) helper.trackGallery(galleryId);

        const link = page.locator('main').locator('a').filter({ hasText: galleryName }).first();
        await expect(link).toBeVisible({ timeout: 15000 });
        await link.click();

        const upload = new UploadHelper(page);
        await upload.uploadSampleImage();
        await expect(page.locator('a.pswp-item img').first()).toBeVisible({ timeout: 10000 });

        const adminToken = helper.getAdminToken();
        await request.post(`/api/management/galleries/${galleryId}/sync-access`, {
            data: { user_id: clientUser.id, action: 'attach' },
            headers: { 'Cookie': adminToken, ...browserAuthHeaders(adminToken), 'Accept': 'application/json' }
        });

        await auth.logout();
        // The gallery carries no own `licensing_mode`, so the brand default decides
        // how it is priced (scope licence vs. volume tier). The brand-settings spec
        // writes that mode, so this spec takes the same lock and cannot observe a
        // foreign one.
        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            await auth.login(clientUser.email, clientUser.password);

            await page.locator('main').locator('.card').filter({ hasText: galleryName }).first().click();

            const image = page.locator('a.pswp-item img').first();
            await expect(image).toBeVisible({ timeout: 15000 });
            await image.scrollIntoViewIfNeeded();

            await page.getByRole('button', { name: 'Bild öffnen' }).first().click();
            await expect(page.locator('h4:has-text("Lizenz wählen")')).toBeVisible();
        });

        const downloadLink = page.getByRole('link', { name: 'Download', exact: true }).first();
        await expect(downloadLink).toBeVisible();
        await downloadLink.evaluate(node => node.removeAttribute('target'));
        const [download] = await Promise.all([
            page.waitForEvent('download', { timeout: 30000 }),
            downloadLink.click()
        ]);
        expect(download.suggestedFilename()).toMatch(/\.jpg$/i);

        await auth.logout();

        return galleryName;
    }

    test('Download by client is recorded in audit log, visible to photographer', { tag: ['@feature:admin:audit'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        const galleryName = await setupGalleryWithDownload(page, request);

        await auth.login(photogUser.email, photogUser.password);

        await sidebar.navigateTo('Auswertungen');
        await expect(page.locator('h1:has-text("Statistiken & Audit-Logs")')).toBeVisible({ timeout: 10000 });
        await page.reload();

        const table = page.locator('main table');
        await expect(table).toBeVisible();

        const tableBody = table.locator('tbody');
        await expect(tableBody.locator('tr').first()).toBeVisible({ timeout: 15000 });
        await expect(page.locator('main table td').filter({ hasText: galleryName }).first()).toBeVisible({ timeout: 15000 });
    });

    test('Resolution filter updates audit stats without hiding the matching download', { tag: ['@feature:admin:audit'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        const galleryName = await setupGalleryWithDownload(page, request);

        await auth.login(photogUser.email, photogUser.password);

        await sidebar.navigateTo('Auswertungen');
        await expect(page.locator('h1:has-text("Statistiken & Audit-Logs")')).toBeVisible({ timeout: 10000 });
        await page.reload();

        const table = page.locator('main table');
        await expect(table).toBeVisible();

        await expect(table.locator('td').filter({ hasText: galleryName }).first()).toBeVisible({ timeout: 15000 });
        const statsRequest = page.waitForRequest(requestItem => {
            const url = new URL(requestItem.url());
            return url.pathname === '/api/management/stats' && url.searchParams.get('tier') === 'web';
        });
        const webFilter = page.getByRole('tab', {name: 'Web'});
        await webFilter.click();
        await statsRequest;
        await expect(webFilter).toHaveAttribute('aria-selected', 'true');
        await expect(page).toHaveURL(/tier=web/);
        await expect(table.locator('td').filter({ hasText: galleryName }).first()).toBeVisible();
    });

    test('Pagination changes the audit-log page and renders its records', { tag: ['@feature:admin:audit'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const observedPages: number[] = [];

        await page.route('**/api/management/logs?*', async route => {
            const url = new URL(route.request().url());
            const currentPage = Number(url.searchParams.get('page') ?? '1');
            observedPages.push(currentPage);
            const pageRecord = currentPage === 1
                ? {
                    id: 'audit-page-one',
                    user_name_snapshot: 'Audit Page One',
                    gallery_name_snapshot: 'Audit Gallery One',
                    item_type: 'single_image',
                    item_identifier: 'photo-one',
                    created_at: '2026-01-01T10:00:00.000Z',
                    resolution_tier: 'web',
                }
                : {
                    id: 'audit-page-two',
                    user_name_snapshot: 'Audit Page Two',
                    gallery_name_snapshot: 'Audit Gallery Two',
                    item_type: 'single_image',
                    item_identifier: 'photo-two',
                    created_at: '2026-01-02T10:00:00.000Z',
                    resolution_tier: 'print',
                };
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({data: [pageRecord], current_page: currentPage, last_page: 2}),
            });
        });

        await auth.login(photogUser.email, photogUser.password);
        await sidebar.navigateTo('Auswertungen');

        await expect(page.locator('h1:has-text("Statistiken & Audit-Logs")')).toBeVisible({ timeout: 10000 });

        const table = page.locator('main table');
        await expect(table).toBeVisible();
        const main = page.getByRole('main');
        await expect(main.getByText('Audit Gallery One')).toBeVisible();
        await expect(main.getByText('Seite 1 von 2')).toBeVisible();
        await expect(table.locator('thead th')).toHaveText(['Datum / Zeit', 'Benutzer / Gast', 'Galerie', 'Typ', 'Qualität']);

        await main.getByRole('button', {name: 'Weiter →'}).click();

        await expect(page).toHaveURL(/page=2/);
        await expect(main.getByText('Seite 2 von 2')).toBeVisible();
        await expect(main.getByText('Audit Gallery Two')).toBeVisible();
        expect(observedPages).toContain(2);
        await expect(main.getByText('Audit Gallery One')).toHaveCount(0);
    });

    test('Empty state when no logs', { tag: ['@feature:admin:audit'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(photogUser.email, photogUser.password);
        await sidebar.navigateTo('Auswertungen');

        await expect(page.locator('h1:has-text("Statistiken & Audit-Logs")')).toBeVisible({ timeout: 10000 });

        const table = page.locator('main table');
        await expect(table).toBeVisible();

        await expect(page.locator('main table tbody')).toContainText('Noch keine Downloads aufgezeichnet.');
    });
});
