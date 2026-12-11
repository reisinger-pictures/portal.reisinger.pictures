import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';
import { ModalHelper } from '../helpers/ModalHelper';
import { FormHelper } from '../helpers/FormHelper';
import { UploadHelper } from '../helpers/UploadHelper';

test.describe('Global Search Workflow', () => {
    let helper: E2ESessionHelper;
    let photographer = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        photographer = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    // Carries @smoke since 2026-09-26: guest.spec.ts was deleted as a duplicate
    // of this test, and deleting it would otherwise have removed the only
    // @smoke coverage of the guest search path.
    test('Guest can use global sidebar search to find and open a real gallery hit', { tag: ['@smoke', '@feature:guest'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const modal = new ModalHelper(page);
        const galleryName = `GlobalSearch${Math.random().toString(36).substring(2, 10)}`;

        await auth.login(photographer.email, photographer.password);
        await sidebar.openNewGalleryModal();
        const form = new FormHelper(page, modal);
        await form.fillGalleryModal({
            name: galleryName,
            type: 'Delivery (Downloads)',
            visibility: 'Öffentlich (Für alle sichtbar)',
        });
        const response = await modal.submitModal('Speichern', '/api/management/galleries');
        if (response?.gallery?.id) helper.trackGallery(response.gallery.id);

        const galleryLink = page.getByRole('main').getByRole('link').filter({hasText: galleryName}).first();
        await expect(galleryLink).toBeVisible({timeout: 15000});
        await galleryLink.click();
        await expect(page.getByRole('main').getByRole('heading', {
            level: 1,
            name: galleryName,
            exact: true,
        })).toBeVisible();
        await new UploadHelper(page).uploadSampleImage();
        const galleryUrl = page.url();

        await auth.logout();
        await page.goto('/');

        const main = page.getByRole('main');
        const searchInput = main.locator('input[placeholder="Suche in allen Galerien..."]');
        await expect(searchInput).toBeVisible();
        await searchInput.fill(galleryName);
        await searchInput.press('Enter');

        await expect(page).toHaveURL(new RegExp(`/search\\?q=${encodeURIComponent(galleryName)}`));
        // The results heading echoes the query and the gallery card carries
        // the name as its own heading — scope to the first (page) heading.
        await expect(main.getByRole('heading', {name: new RegExp(galleryName)}).first()).toBeVisible();
        const resultTile = main.getByRole('link').filter({hasText: galleryName}).first();
        await expect(resultTile).toBeVisible({timeout: 15000});
        await resultTile.click();

        await expect(page).toHaveURL(galleryUrl);
        await expect(page.getByRole('main').getByRole('heading', {
            level: 1,
            name: galleryName,
            exact: true,
        })).toBeVisible();
    });
});
