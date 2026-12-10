import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { GalleryHelper } from '../../helpers/GalleryHelper';

const sampleImagePath = path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg');
const sampleImage = readFileSync(sampleImagePath);

// GA-02 regression: a running multi-file upload shows its counter and can
// be aborted; the abort reaches the transport (delayed route below), and
// every file of the batch — the in-flight one and the never-started one —
// is reported as aborted instead of vanishing silently.
test.describe('Gallery web upload progress and cancel (GA-02)', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('photographer can start gallery upload from the labelled picker button (#400)',
        { tag: ['@feature:admin:galleries', '@regression'] }, async ({ page }) => {
            const auth = new AuthHelper(page);
            await auth.login(testUser.email, testUser.password);

            const galleryHelper = new GalleryHelper(page, helper);
            const galleryName = `Visible Picker ${Math.random().toString(36).substring(2, 8)}`;
            await galleryHelper.createAndOpenDeliveryGallery(galleryName);

            const main = page.getByRole('main');
            const picker = main.getByText('Dateien auswählen', {exact: true});
            await expect(picker).toBeVisible();
            const box = await picker.boundingBox();
            expect(box).not.toBeNull();
            expect(box?.height).toBeGreaterThanOrEqual(44);

            const upload = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/upload'));
            await main.locator('input[type="file"]').setInputFiles({
                name: 'visible-picker.jpg',
                mimeType: 'image/jpeg',
                buffer: sampleImage,
            });
            expect((await upload).ok()).toBe(true);
            await expect(main.getByTestId('gallery-upload-result-0'))
                .toContainText('visible-picker.jpg');
            await expect(main.getByTestId('gallery-upload-result-0')).toContainText('hochgeladen');
        });

    test('photographer can abort a running upload and sees every file as aborted', { tag: ['@feature:admin:galleries'] }, async ({ page }) => {
        // Hold the upload request open so the batch is still running when
        // the cancel button is clicked. A client-side abort makes the
        // delayed continuation fail — swallow that here.
        await page.route('**/api/management/upload', async (route) => {
            try {
                await new Promise((resolve) => setTimeout(resolve, 30000));
                await route.continue();
            } catch {
                // The browser aborted the request; nothing to deliver.
            }
        });

        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        const galleryName = `Upload Cancel ${Math.random().toString(36).substring(2, 8)}`;
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);

        const main = page.getByRole('main');
        const fileInput = main.locator('input[type="file"]');
        await fileInput.setInputFiles([
            { name: 'abbruch-eins.jpg', mimeType: 'image/jpeg', buffer: sampleImage },
            { name: 'abbruch-zwei.jpg', mimeType: 'image/jpeg', buffer: sampleImage },
        ]);

        // Counter while the first of two files is in flight …
        await expect(main.getByText(/Bild 1 von 2 wird hochgeladen/)).toBeVisible({ timeout: 15000 });

        // … and the abort button is reachable and actually aborts.
        await main.getByRole('button', { name: 'Upload abbrechen' }).click();

        await expect(main.getByTestId('gallery-upload-result-0')).toContainText('abbruch-eins.jpg');
        await expect(main.getByTestId('gallery-upload-result-0')).toContainText('Upload abgebrochen.');
        await expect(main.getByTestId('gallery-upload-result-1')).toContainText('abbruch-zwei.jpg');
        await expect(main.getByTestId('gallery-upload-result-1')).toContainText('Upload abgebrochen.');
        await expect(main.getByTestId('gallery-upload-summary'))
            .toContainText('0 Bild(er) hochgeladen, 2 fehlgeschlagen.');
        // The aborted files can be retried without re-picking them (GA-01).
        await expect(main.getByRole('button', { name: 'Fehlgeschlagene erneut versuchen' })).toBeVisible();
    });
});
