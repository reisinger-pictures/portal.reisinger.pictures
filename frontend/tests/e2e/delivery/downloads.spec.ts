import {readFileSync} from 'node:fs';
import path from 'path';
import {APIRequestContext, expect, Page, test} from '@playwright/test';
import {AuthHelper} from '../helpers/AuthHelper';
import {E2ESessionHelper} from '../helpers/E2ESessionHelper';
import {SidebarHelper} from '../helpers/SidebarHelper';
import {ModalHelper} from '../helpers/ModalHelper';
import {UploadHelper} from '../helpers/UploadHelper';
import {FormHelper} from '../helpers/FormHelper';
import {PRICING_STRATEGY_SETTINGS_LOCK, withGlobalSettingsLock} from '../helpers/GlobalSettingsLock';
import {browserAuthHeaders} from '../helpers/BrowserAuthHeaders';

const watermarkAsset = readFileSync(path.resolve(process.cwd(), 'public/brands/rp/logo-email-64.png'));

async function ensureDeliveryWatermarkAsset(request: APIRequestContext, adminToken: string): Promise<void> {
    // Non-staff ZIP downloads intentionally require a watermark raster. The
    // fresh CI photos volume is empty, so install a checked-in PNG through the
    // real management API instead of weakening the fail-closed download path.
    const response = await request.post('/api/management/settings/watermark', {
        multipart: {
            bucket_500: {
                name: 'master_500.png',
                mimeType: 'image/png',
                buffer: watermarkAsset,
            },
        },
        headers: {
            Accept: 'application/json',
            Cookie: adminToken, ...browserAuthHeaders(adminToken),
        },
    });
    const body = await response.text();
    expect(response.ok(), body).toBeTruthy();
}

test.describe('Download Triggers UI & Flatrate Restrictions', () => {
    let helper: E2ESessionHelper;
    let photogUser = {email: '', password: '', id: ''};
    let clientUser = {email: '', password: '', id: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        photogUser = await helper.createIsolatedUser('photographer');
        clientUser = await helper.createIsolatedUser('client');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    // --- Zentrale Setup-Funktion für alle isolierten Tests ---
    async function setupGalleryAndAssign(page: Page, request: APIRequestContext, flatrateLevel: 'print' | 'original') {
        const adminToken = helper.getAdminToken();

        // Kunden auf das gewünschte Flatrate-Level hochstufen
        // role_ids und brand nicht mitsenden — createIsolatedUser hat das bereits gesetzt
        const putRes = await request.put(`/api/management/users/${clientUser.id}`, {
            data: {
                gallery_group_ids: [],
                gallery_ids: [],
                can_edit_metadata: false,
                flatrate_level: flatrateLevel
            },
            headers: {'Cookie': adminToken, ...browserAuthHeaders(adminToken), 'Accept': 'application/json'}
        });
        if (!putRes.ok()) {
            console.error('PUT /api/management/users failed:', putRes.status(), await putRes.text());
        }
        expect(putRes.ok(), `Failed to update user flatrate_level to ${flatrateLevel}`).toBeTruthy();

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const modal = new ModalHelper(page);
        const form = new FormHelper(page, modal);

        const galleryName = `Flatrate Test ${Math.random().toString(36).substring(2, 10)}`;

        await auth.login(photogUser.email, photogUser.password);

        await sidebar.openNewGalleryModal();
        await form.fillGalleryModal({
            name: galleryName,
            type: 'Delivery (Downloads)',
            visibility: 'Privat (Nur mit Link / Passwort)',
            freeDownload: false
        });

        const resData = await modal.submitModal('Speichern');
        const galleryId = resData?.gallery?.id;
        if (!galleryId) throw new Error('Delivery gallery was created without an id');
        helper.trackGallery(galleryId);

        const link = page.locator('main').locator('a').filter({hasText: galleryName}).first();
        await expect(link).toBeVisible({timeout: 15000});
        await link.click();

        const upload = new UploadHelper(page);
        await upload.uploadSampleImage();
        await expect(page.locator('a.pswp-item img').first()).toBeVisible({ timeout: 10000 });

        const syncAccessResponse = await request.post(`/api/management/galleries/${galleryId}/sync-access`, {
            data: {user_id: clientUser.id, action: 'attach'},
            headers: {'Cookie': adminToken, ...browserAuthHeaders(adminToken), 'Accept': 'application/json'}
        });
        const syncAccessBody = await syncAccessResponse.text();
        expect(syncAccessResponse.ok(), syncAccessBody).toBeTruthy();

        await auth.logout();
        return galleryName;
    }

    test('Test 1: ZIP Download dropdown restricts options and downloads correctly', { tag: ['@feature:delivery:download'] }, async ({page, request}) => {
        await ensureDeliveryWatermarkAsset(request, helper.getAdminToken());
        const galleryName = await setupGalleryAndAssign(page, request, 'print');
        const auth = new AuthHelper(page);

        await auth.login(clientUser.email, clientUser.password);

        // Verify flatrate_level is applied in the frontend
        await expect(async () => {
            const meRes = await page.request.get('/api/auth/me', { headers: { 'Accept': 'application/json' } });
            const userData = await meRes.json();
            expect(userData.flatrate_level).toBe('print');
        }).toPass({ timeout: 10000 });

        await page.locator('main').locator('.card').filter({hasText: galleryName}).first().click();
        
        // Requirement: Sicherstellen, dass das Bild für den Kunden korrekt geladen und angezeigt wird
        const image = page.locator('a.pswp-item img').first();
        await expect(image).toBeVisible({timeout: 15000});
        await image.scrollIntoViewIfNeeded();

        const zipDropdownBtn = page.getByRole('button', { name: /Alle herunterladen/ });
        await expect(zipDropdownBtn).toBeVisible({timeout: 10000});
        await zipDropdownBtn.click();

        // ASSERTION: Darf nur Web und Print sehen
        await expect(page.getByRole('menuitem', {name: 'Web & Social'})).toBeVisible();
        await expect(page.getByRole('menuitem', {name: 'Print (A4)'})).toBeVisible();
        await expect(page.getByRole('menuitem', {name: 'Original'})).toBeHidden();

        const zipLink = page.getByRole('menuitem', {name: 'Print (A4)'});

        // target="_blank" entfernen, damit das Playwright Download-Event nativ fängt
        await zipLink.evaluate(node => node.removeAttribute('target'));

        const downloadPromise = page.waitForEvent('download', {timeout: 30000}).catch(() => null);
        const responsePromise = page.waitForResponse(response =>
            response.url().includes('/api/galleries/') &&
            response.url().includes('/download-zip') &&
            response.request().method() === 'GET',
        );
        await zipLink.click();

        const response = await responsePromise;
        if (!response.ok()) {
            throw new Error(`ZIP download failed with ${response.status()}: ${await response.text()}`);
        }
        expect(response.headers()['content-disposition']).toContain('attachment');

        const download = await downloadPromise;
        if (!download) throw new Error('ZIP response succeeded without a browser download event');
        expect(download.suggestedFilename()).toMatch(/\.zip$/i);
    });

    test('Test 2: Normal client does not see upgrade options and cart button', { tag: ['@feature:delivery:download'] }, async ({page, request}) => {
        const galleryName = await setupGalleryAndAssign(page, request, 'print');
        const auth = new AuthHelper(page);

        // The gallery carries no own `licensing_mode`, so the brand default decides
        // how it is priced (scope licence vs. volume tier). The brand-settings spec
        // writes that mode, so this spec takes the same lock and cannot observe a
        // foreign one.
        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            await auth.login(clientUser.email, clientUser.password);
            await page.locator('main').locator('.card').filter({hasText: galleryName}).first().click();

            // Requirement: Sicherstellen, dass das Bild für den Kunden korrekt geladen und angezeigt wird
            const image = page.locator('a.pswp-item img').first();
            await expect(image).toBeVisible({timeout: 15000});
            await image.scrollIntoViewIfNeeded();

            await page.getByRole('button', {name: 'Bild öffnen'}).first().click();
            await expect(page.getByRole('main').getByRole('heading', { name: /Lizenz wählen/ })).toBeVisible({timeout: 10000});

            // Werbung/Kampagne erfordert Original -> Der Kunde hat aber nur Print
            // Da es ein normaler Kunde ist, darf er keine Upsells kaufen, daher ist die Option versteckt.
            await expect(page.locator('label').filter({hasText: 'Werbung / Kampagne'})).toBeHidden({timeout: 10000});

            const cartButton = page.getByRole('button', {name: /In den Warenkorb/i});
            await expect(cartButton).toBeHidden();
        });
    });

    test('Test 3: Single Download executes successfully when covered by flatrate', { tag: ['@feature:delivery:download'] }, async ({page, request}) => {
        const galleryName = await setupGalleryAndAssign(page, request, 'original');
        const auth = new AuthHelper(page);

        // The gallery carries no own `licensing_mode`, so the brand default decides
        // how it is priced (scope licence vs. volume tier). The brand-settings spec
        // writes that mode, so this spec takes the same lock and cannot observe a
        // foreign one.
        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            await auth.login(clientUser.email, clientUser.password);

            // Verify flatrate_level is applied in the frontend
            await expect(async () => {
                const meRes = await page.request.get('/api/auth/me', { headers: { 'Accept': 'application/json' } });
                const userData = await meRes.json();
                expect(userData.flatrate_level).toBe('original');
            }).toPass({ timeout: 10000 });

            await page.locator('main').locator('.card').filter({hasText: galleryName}).first().click();

            // Requirement: Sicherstellen, dass das Bild für den Kunden korrekt geladen und angezeigt wird
            const image = page.locator('a.pswp-item img').first();
            await expect(image).toBeVisible({timeout: 15000});
            await image.scrollIntoViewIfNeeded();

            await page.getByRole('button', {name: 'Bild öffnen'}).first().click();
            await expect(page.getByRole('main').getByRole('heading', { name: /Lizenz wählen/ })).toBeVisible({timeout: 10000});

            const werbungLabel = page.getByText(/Werbung.*Kampagne|Kampagne.*Werbung/).first();
            await expect(werbungLabel).toBeVisible({timeout: 10000});
            await werbungLabel.click();

            const downloadLink = page.getByRole('link', {name: 'Download', exact: true}).first();
            await expect(downloadLink).toBeVisible();

            // target="_blank" entfernen, damit der Download zuverlässig gefangen wird
            await downloadLink.evaluate(node => node.removeAttribute('target'));

            const [download] = await Promise.all([
                page.waitForEvent('download', {timeout: 30000}),
                downloadLink.click()
            ]);

            expect(download.suggestedFilename()).toMatch(/\.jpg$/i);
        });
    });

    test('Test 4: Admin and Photographer see the Admin Download button in PhotoDetailView', { tag: ['@feature:delivery:download'] }, async ({page, request}) => {
        const galleryName = await setupGalleryAndAssign(page, request, 'original');
        const auth = new AuthHelper(page);

        // Login als Fotograf
        await auth.login(photogUser.email, photogUser.password);
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('Galerien');
        await page.locator('main').locator('a').filter({hasText: galleryName}).first().click();

        const image = page.locator('a.pswp-item img').first();
        await expect(image).toBeVisible({timeout: 15000});

        await page.getByRole('main').getByRole('button', { name: /Details & Metadaten/ }).first().click();
        await expect(page.getByRole('main').getByRole('heading', { name: /IPTC Metadaten/ })).toBeVisible();

        const adminDownloadBtn = page.getByRole('link', { name: 'Admin Download' });
        await expect(adminDownloadBtn).toBeVisible();

        // target="_blank" entfernen, um den Download im gleichen Tab zu catchen
        await adminDownloadBtn.evaluate(node => node.removeAttribute('target'));

        const [download] = await Promise.all([
            page.waitForEvent('download', {timeout: 30000}),
            adminDownloadBtn.click()
        ]);

        expect(download.suggestedFilename()).toMatch(/\.jpg$/i);
    });

});
