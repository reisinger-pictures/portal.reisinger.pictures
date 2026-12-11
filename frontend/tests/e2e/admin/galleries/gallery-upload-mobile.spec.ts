import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { GalleryHelper } from '../../helpers/GalleryHelper';

const sampleImagePath = path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg');
const sampleImage = readFileSync(sampleImagePath);

// GA-10: the whole gallery/upload flow had no @mobile proof — whether the
// upload entry is a tappable ≥44px button on a phone, whether the gallery
// page and the FTP card fit the viewport without sideways scrolling, was
// only asserted as CSS classes in jsdom. These tests measure the real
// layout in the Mobile Chrome project.
test.describe('Gallery upload on mobile (GA-10)', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('upload entry is a ≥44px button and uploads through the picker', { tag: ['@feature:admin:galleries', '@mobile'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        const galleryName = `Upload Mobile ${Math.random().toString(36).substring(2, 8)}`;
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);

        const main = page.getByRole('main');
        // The visually-hidden file input and its visible trigger share an
        // accessible name; scope to the actual button so the picker is unique.
        const pickerButton = main.locator('button').filter({ hasText: 'Dateien auswählen' });
        await expect(pickerButton).toHaveCount(1);
        await expect(pickerButton).toBeVisible({ timeout: 15000 });

        const box = await pickerButton.boundingBox();
        expect(box, 'picker button must be measurable').not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);

        // The gallery page itself must not scroll sideways on a phone.
        const overflow = await main.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);

        // Tapping the button opens the real picker; the chosen file uploads
        // and is reported in the per-file result list.
        const fileChooserPromise = page.waitForEvent('filechooser');
        await pickerButton.click();
        const fileChooser = await fileChooserPromise;
        await fileChooser.setFiles([{
            name: 'mobil-foto.jpg',
            mimeType: 'image/jpeg',
            buffer: sampleImage,
        }]);

        const results = main.getByTestId('gallery-upload-results');
        await expect(results).toContainText('mobil-foto.jpg', { timeout: 20000 });
    });

    test('FTP inbox card fits the phone viewport without sideways scrolling', { tag: ['@feature:admin:ftp', '@mobile'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        // The photographer lands on the dashboard, which embeds the FTP inbox.
        const main = page.getByRole('main');
        const connectionButton = main.getByRole('button', { name: 'Verbindungsinformationen anzeigen' });
        await expect(connectionButton).toBeVisible({ timeout: 20000 });

        const box = await connectionButton.boundingBox();
        expect(box, 'FTP connection button must be measurable').not.toBeNull();
        expect(box!.height).toBeGreaterThanOrEqual(44);

        const overflow = await main.evaluate((el) => el.scrollWidth - el.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
    });
});
