import {expect, test} from '@playwright/test';
import {AuthHelper} from '../helpers/AuthHelper';
import {E2ESessionHelper} from '../helpers/E2ESessionHelper';
import {GalleryHelper} from '../helpers/GalleryHelper';
import {UploadHelper} from '../helpers/UploadHelper';

// NOTE: Tests that fundamentally require control over AI service responses
// (e.g. generation flows, error scenarios) have been removed because they
// depend on mocking /api/ai/* endpoints, which violates the internal-API
// mocking ban in 04-testing-guidelines.md. Those scenarios cannot run against
// a real backend without a live AI service.
//
// The tests below exercise real backend integration only.

test.describe('AI Batch Edit Modal (Server-Side)', () => {
    let helper: E2ESessionHelper;
    let testUser = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('shows AI Batch-Edit button for photographer in delivery gallery', { tag: ['@feature:photographer:ai'] }, async ({page}) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(`AI Test ${Math.random().toString(36).substring(2, 8)}`);

        const aiButton = page.getByRole('button', {name: 'KI Beschriftung'});
        // This test validates real backend integration — AI must be enabled
        // in the test environment for the button to appear.
        await expect(aiButton).toBeVisible();
    });

    test('opens AI Batch-Edit modal when button is clicked', { tag: ['@feature:photographer:ai'] }, async ({page}) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(`AI Test ${Math.random().toString(36).substring(2, 8)}`);

        const aiButton = page.getByRole('button', {name: 'KI Beschriftung'});
        await aiButton.click();

        await expect(page.getByRole('heading', {name: 'KI Beschriftung'})).toBeVisible();

        // FS-05/FS-11: the global context field is reachable by its label and
        // "Alle speichern" starts disabled (nothing dirty to save yet).
        await expect(page.getByLabel('Globaler Kontext (Für alle Bilder)')).toBeVisible();
        await expect(page.getByRole('button', {name: 'Alle speichern'})).toBeDisabled();
    });

    // FS-21: without a live AI service the manual path still proves the real
    // contract — upload a photo, edit its title in the modal, save against
    // the real backend, reopen and read the persisted value back.
    test('saves a manual title edit and shows it after reopening', { tag: ['@feature:photographer:ai'] }, async ({page}) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(`AI Test ${Math.random().toString(36).substring(2, 8)}`);
        await new UploadHelper(page).uploadSampleImage();

        const uniqueTitle = `E2E Titel ${Math.random().toString(36).substring(2, 8)}`;
        const dialog = page.getByRole('dialog', {name: 'KI Beschriftung'});

        await page.getByRole('button', {name: 'KI Beschriftung'}).click();
        await expect(dialog).toBeVisible({timeout: 15000});

        const titleField = dialog.getByRole('textbox', {name: /^Titel für /});
        await expect(titleField).toBeVisible();
        await titleField.fill(uniqueTitle);

        const saveAll = dialog.getByRole('button', {name: 'Alle speichern'});
        await expect(saveAll).toBeEnabled();
        await saveAll.click();
        await expect(page.locator('.toast').filter({hasText: 'Alle Bilder gespeichert.'})).toBeVisible({timeout: 15000});

        await dialog.getByRole('button', {name: 'Schließen'}).click();
        await expect(dialog).toBeHidden({timeout: 15000});

        await page.getByRole('button', {name: 'KI Beschriftung'}).click();
        await expect(dialog).toBeVisible({timeout: 15000});
        await expect(dialog.getByRole('textbox', {name: /^Titel für /})).toHaveValue(uniqueTitle, {timeout: 15000});
    });

    // Test 'hides AI button when AI is unconfigured' was removed because it
    // requires mocking /api/ai/status to return disabled state — forbidden by
    // testing guidelines.
});

// Generation Flow tests (AT-03-E1 through AT-03-E3c) were removed because
// they mock /api/ai/generate-metadata, /api/search/locations*,
// /api/management/galleries/*, /api/photos/*/meta, and /api/galleries/*.
// These endpoints are internal and must not be mocked per testing guidelines.
// Without a live AI service these tests cannot validate real backend behavior.
