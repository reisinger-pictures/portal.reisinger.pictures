import { test, expect } from '@playwright/test';
import { NetworkHelper } from '../helpers/NetworkHelper';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { LightboxHelper } from '../helpers/LightboxHelper';
import { createSelectionGalleryInvite } from '../helpers/SelectionGalleryInviteFixture';

test.describe('PhotoSwipe in Selection Gallery', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Photographer creates gallery and client interacts with PhotoSwipe', { tag: ['@feature:selection:ui'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const network = new NetworkHelper(page);
        
        const galleryName = `Selection Lightbox ${Math.random().toString(36).substring(2, 10)}`;

        // 1. Setup by Photographer
        const inviteLink = await createSelectionGalleryInvite(page, helper, testUser, {
            galleryName,
            inviteName: 'Lightbox Tester',
            openGallery: async () => {
                const link = page.locator('main').locator('a').filter({ hasText: galleryName }).first();
                await expect(link).toBeVisible({ timeout: 15000 });
                await link.click();
            },
        });
        await auth.logout();

        // 2. Client Interaction
        await page.goto(inviteLink);
        await page.getByRole('checkbox', { name: /datenschutzerklärung/i }).check();
        await page.getByRole('button', { name: 'Weiter als Lightbox Tester' }).click();
        await expect(page.locator(`h1:has-text("${galleryName}")`)).toBeVisible();

        const lightbox = new LightboxHelper(page);
        await lightbox.imageLink.click();
        await expect(lightbox.lightbox).toBeVisible();
        await expect(page.locator('#rating-portal-anchor')).toBeVisible();

        const commentInput = page.locator('#rating-portal-anchor input[type="text"]');
        await commentInput.fill('Episches Bild im Fullscreen!');
        
        const commentResp = network.waitForRating();
        await commentInput.press('Enter');
        await commentResp;
        const ratingBar = page.locator('#rating-portal-anchor .rating');
        await expect(ratingBar).toBeVisible({ timeout: 5000 });
        const star5 = ratingBar.locator('input[type="radio"]').nth(4);
        const rateResponse = network.waitForRating();
        await star5.click();
        await rateResponse;

        await expect(page.locator('#rating-portal-anchor .rating input[type="radio"]').nth(4)).toBeChecked({ timeout: 5000 });
        await lightbox.close();

        await expect(page.locator('.card-body input[type="radio"]').nth(4)).toBeChecked({ timeout: 5000 });
    });
});