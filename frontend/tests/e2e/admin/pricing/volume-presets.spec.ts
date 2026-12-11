import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

test.describe('Volume-Licensing Presets Admin Workflow', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Super Admin can create, edit, set default and delete a preset', { tag: ['@feature:admin:volume-pricing', '@smoke'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(testUser.email, testUser.password);
        await sidebar.navigateTo('Einstellungen');
        await expect(page.locator('h1:has-text("System-Einstellungen")')).toBeVisible();

        // Lizenz-Katalog ist Default-Tab → zu Volume-Pricing wechseln
        await page.getByRole('radio', { name: 'Mengenpreise' }).check();

        const uniqueSuffix = Math.random().toString(36).substring(2, 8);
        const presetName = `E2E Preset ${uniqueSuffix}`;

        // 1. Create preset with two tiers
        await page.getByRole('button', { name: 'Neues Preset' }).click();
        const modal = page.locator('.modal-open').last();
        await expect(modal).toBeVisible();
        await modal.getByPlaceholder('z.B. Werbung, Standard, Event').fill(presetName);

        // Basispreis (ab 0 Bildern) → 50,00 € (ES-06: German euro text)
        await modal.getByLabel('Basispreis pro Bild in Euro').fill('50,00');

        // Staffel hinzufügen: ab 5 Bildern → 40,00 €
        await modal.getByRole('button', { name: 'Staffel hinzufügen' }).click();
        await modal.locator('input[type="number"]').first().fill('5');
        await modal.getByLabel(/Preis pro Bild ab/).fill('40,00');

        await modal.getByRole('button', { name: 'Speichern' }).click();
        await expect(page.locator('.toast')).toContainText('Preset gespeichert');
        await expect(page.locator('tr').filter({ hasText: presetName })).toBeVisible();

        // 2. Create a second preset and promote it to default
        await page.getByRole('button', { name: 'Neues Preset' }).click();
        const modal2 = page.locator('.modal-open').last();
        await modal2.getByPlaceholder('z.B. Werbung, Standard, Event').fill(`${presetName} 2`);
        await modal2.getByRole('button', { name: 'Speichern' }).click();
        await expect(page.locator('.toast')).toContainText('Preset gespeichert');

        const secondRow = page.locator('tr').filter({ hasText: `${presetName} 2` });
        await secondRow.getByRole('button', { name: 'Als Standard' }).click();
        await expect(page.locator('.toast')).toContainText('Als Standard gesetzt');
        await expect(secondRow.locator('.badge-primary')).toContainText('Standard');

        // 3. Edit the first preset (now non-default)
        const firstRow2 = page.locator('tr').filter({ has: page.getByText(presetName, { exact: true }) }).first();
        await firstRow2.getByRole('button', { name: 'Bearbeiten' }).click();
        const modal3 = page.locator('.modal-open').last();
        await expect(modal3.getByPlaceholder('z.B. Werbung, Standard, Event')).toHaveValue(presetName);
        await modal3.getByRole('button', { name: 'Speichern' }).click();
        await expect(page.locator('.toast')).toContainText('Preset gespeichert');

        // 4. Delete the first preset (non-default)
        await firstRow2.getByRole('button').filter({ has: page.locator('span.mdi--delete') }).click();
        const confirmModal = page.locator('.modal-global');
        await expect(confirmModal).toBeVisible();
        await confirmModal.getByRole('button', { name: 'Bestätigen' }).click();
        await expect(page.locator('.toast')).toContainText('Preset gelöscht');
        await expect(firstRow2).toBeHidden();
    });

    test('Management gallery resolves both gallery override directions with its displayed ID', { tag: ['@feature:admin:volume-pricing', '@regression'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const photographer = await helper.createIsolatedUser('photographer');
        await auth.login(photographer.email, photographer.password);

        const suffix = Math.random().toString(36).substring(2, 8);
        const createGallery = async (name: string, licensingMode: 'scope_licensing' | 'volume_licensing') => {
            const response = await page.request.post('/api/management/galleries', {
                data: {
                    name,
                    slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${suffix}`,
                    type: 'delivery',
                    is_public: true,
                    licensing_mode: licensingMode,
                },
                headers: {
                    Accept: 'application/json',
                    Referer: 'http://localhost:4321/',
                    ...await browserAuthHeadersFromPage(page),
                },
            });
            expect(response.ok(), await response.text()).toBeTruthy();
            const body = await response.json() as {
                gallery?: {
                    id?: string;
                    name?: string;
                    effective_licensing_mode?: string;
                };
            };
            expect(body.gallery?.name).toBe(name);
            expect(body.gallery?.effective_licensing_mode).toBe(licensingMode);
            const id = body.gallery?.id;
            if (!id) throw new Error(`Gallery ${name} was created without an id`);
            helper.trackGallery(id);
            return id;
        };

        const volumeGalleryId = await createGallery(`E2E Volume Override ${suffix}`, 'volume_licensing');
        const scopeGalleryId = await createGallery(`E2E Scope Override ${suffix}`, 'scope_licensing');

        // DashboardLayout has already populated the SWR gallery tree before
        // the API fixtures were created. Reload so the fresh brand-scoped tree
        // is fetched before looking for the gallery link.
        await page.reload();
        await expect(page.getByRole('main')).toBeVisible();
        await sidebar.navigateTo('Galerien');
        const main = page.getByRole('main');
        let termsRequest = page.waitForRequest(request => {
            const url = new URL(request.url());
            return url.pathname === '/api/settings/license-pricing'
                && url.searchParams.get('gallery_id') === volumeGalleryId;
        });
        const volumeGalleryLink = main.getByRole('link', {
            name: new RegExp(`E2E Volume Override ${suffix}`),
        });
        await expect(volumeGalleryLink).toBeVisible();
        await volumeGalleryLink.click();
        await termsRequest;
        await expect(main.getByRole('tab', { name: 'Gutscheine' })).toBeVisible();

        // Reload clears the SPA cache before the second explicit gallery
        // override is resolved. Both responses come from the real backend.
        await page.reload();
        await expect(main.getByRole('tab', { name: 'Gutscheine' })).toBeVisible();
        await sidebar.navigateTo('Galerien');

        termsRequest = page.waitForRequest(request => {
            const url = new URL(request.url());
            return url.pathname === '/api/settings/license-pricing'
                && url.searchParams.get('gallery_id') === scopeGalleryId;
        });
        const scopeGalleryLink = main.getByRole('link', {
            name: new RegExp(`E2E Scope Override ${suffix}`),
        });
        await expect(scopeGalleryLink).toBeVisible();
        await scopeGalleryLink.click();
        await termsRequest;
        await expect(main.getByRole('tab', { name: 'Gutscheine' })).toHaveCount(0);
    });

    test('Gallery modal offers preset selection in volume mode and persists it', { tag: ['@feature:admin:volume-pricing'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        testUser = await helper.createIsolatedUser('photographer');

        // Create a preset via API for deterministic assignment
        const preset = await helper.createVolumePreset({
            name: `E2E Gallery Preset ${Math.random().toString(36).substring(2, 8)}`,
            tiers: [
                { min_quantity: 0, price_cents: 6000 },
                { min_quantity: 6, price_cents: 4500 },
            ],
        });
        helper.trackPreset(String(preset.id));

        await auth.login(testUser.email, testUser.password);
        await sidebar.navigateTo('Galerien');

        const uniqueName = `E2E Volume Gallery ${Math.random().toString(36).substring(2, 8)}`;

        // Create gallery with volume licensing + preset
        await page.getByRole('button', { name: 'Neue Galerie' }).click();
        const galleryModal = page.locator('.modal-open').last();
        await expect(galleryModal).toBeVisible();
        await galleryModal.locator('input[name="name"]').fill(uniqueName);
        await galleryModal.locator('select[name="licensing_mode"]').selectOption('volume_licensing');

        const presetSelect = galleryModal.locator('select[name="volume_preset_id"]');
        await expect(presetSelect).toBeVisible();
        await presetSelect.selectOption({ label: preset.name });

        await galleryModal.getByRole('button', { name: 'Speichern' }).click();
        await expect(page.locator('.toast')).toContainText('Galerie erfolgreich erstellt');

        // Re-open the gallery edit modal and verify the preset is persisted
        await page.locator('a').filter({ hasText: uniqueName }).locator('..').locator('button[data-tip="Bearbeiten"]').click();
        const editModal = page.locator('.modal-open').last();
        await expect(editModal).toBeVisible();
        await expect(editModal.locator('select[name="licensing_mode"]')).toHaveValue('volume_licensing');
        await expect(editModal.locator('select[name="volume_preset_id"]')).toHaveValue(String(preset.id));
    });
});
