import { expect, test } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { GalleryHelper } from '../../helpers/GalleryHelper';
import { UploadHelper } from '../../helpers/UploadHelper';

// The controlled disabled/unconfigured/available states are covered by the
// useAI and ManagementDashboard Vitest regressions. They cannot be selected
// reliably through the production backend without changing the deployed AI
// configuration, so they are not E2E route fixtures.
test.describe('AI Generate Button', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Photographer sees the AI generate control in a real delivery photo detail flow', { tag: ['@feature:admin:ai'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('photographer');
        const auth = new AuthHelper(page);
        await auth.login(user.email);

        const galleryName = `AI Detail ${Math.random().toString(36).substring(2, 10)}`;
        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);
        await new UploadHelper(page).uploadSampleImage();

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: galleryName })).toBeVisible({ timeout: 15000 });
        await main.getByRole('button', { name: 'Details & Metadaten' }).click();
        await expect(main.getByRole('heading', { name: 'IPTC Metadaten' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'KI generieren' })).toBeVisible();
    });
});
