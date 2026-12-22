import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { UploadHelper } from '../helpers/UploadHelper';
import { GalleryHelper } from '../helpers/GalleryHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';

test.describe('Metadata & Detail View Workflow', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser( 'photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    let auth: AuthHelper;

    const uniqueId = () => Math.random().toString(36).substring(2, 10);
    const galleryName = `Metadata Test ${uniqueId()}`;

    const openMetadataEditor = async (page: Page) => {
        const main = page.getByRole('main');
        await main.getByRole('button', { name: 'Details & Metadaten' }).click();
        await expect(main.getByRole('heading', { name: 'IPTC Metadaten' })).toBeVisible();
    };

    test.beforeEach(async ({ page }) => {
        auth = new AuthHelper(page);
        await auth.login(testUser.email);
    });

    test('Photographer can view and edit metadata in detail view', { tag: ['@feature:delivery:metadata'] }, async ({ page }) => {
        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);

        const upload = new UploadHelper(page);
        await upload.uploadSampleImage();

        await openMetadataEditor(page);

        const titleInput = page.getByRole('main').locator('div.form-control').filter({ hasText: 'Titel' }).locator('input');
        await titleInput.fill('Playwright Test Title');

        const cityInput = page.getByRole('main').locator('.form-control').filter({ hasText: 'Stadt' }).locator('input[type="text"]');
        await cityInput.click();
        // The visible autocomplete result is the synchronization point; the
        // test does not assert or stub the background request.
        await cityInput.pressSequentially('Salzburg', { delay: 100 });

        const dropdownItem = page.getByRole('main').getByRole('option').filter({ hasText: 'Salzburg' }).first();
        await expect(dropdownItem).toBeVisible({ timeout: 15000 });
        await dropdownItem.click();

        await expect(page.getByRole('main').locator('div.form-control').filter({ hasText: 'Bundesland' }).locator('input[type="text"]')).toHaveValue('Salzburg');
        await page.getByRole('main').getByRole('button', { name: 'Speichern' }).click();
        await expect(page.getByRole('main').getByRole('button', { name: 'Speichern' })).toBeEnabled();
    });

    // captured_at is immutable EXIF data and cannot be seeded through a
    // metadata mutation. Its read-only formatting is covered by the
    // IptcMetadataEditor component regression test.

    // One case per editable metadata field, each with the same persistence
    // oracle: fill, save, leave the detail view, re-open and read it back.
    const metadataFields = [
        {
            label: 'Beschreibung',
            value: 'Eine ausführliche Beschreibung für den E2E Test.',
            fill: async (page: Page, value: string) => {
                await page.getByRole('main').locator('div.form-control')
                    .filter({ hasText: 'Beschreibung' }).locator('textarea').fill(value);
            },
            expectPersisted: async (page: Page, value: string) => {
                await expect(page.getByRole('main').locator('div.form-control')
                    .filter({ hasText: 'Beschreibung' }).locator('textarea')).toHaveValue(value);
            },
        },
        {
            label: 'Schlagwörter',
            value: 'e2e-persist',
            fill: async (page: Page, value: string) => {
                const input = page.getByRole('main').locator('.form-control')
                    .filter({ hasText: 'Schlagwörter' }).locator('input[type="text"]').first();
                await input.fill(value);
                await input.press('Enter');
            },
            expectPersisted: async (page: Page, value: string) => {
                // A committed keyword renders as a badge with its remove action.
                await expect(page.getByRole('main').locator('.form-control')
                    .filter({ hasText: 'Schlagwörter' })
                    .getByRole('button', { name: `Schlagwort ${value} entfernen` })).toBeVisible();
            },
        },
    ];

    for (const field of metadataFields) {
        test(`Photographer can add and persist ${field.label}`, { tag: ['@feature:delivery:metadata'] }, async ({ page }) => {
            const galleryHelper = new GalleryHelper(page, helper);
            await galleryHelper.createAndOpenDeliveryGallery(`${galleryName} ${field.label}`);
            const upload = new UploadHelper(page);
            await upload.uploadSampleImage();

            await openMetadataEditor(page);

            await field.fill(page, field.value);

            await page.getByRole('main').getByRole('button', { name: 'Speichern' }).click();
            await expect(page.getByRole('main').getByRole('button', { name: 'Speichern' })).toBeEnabled();

            // Navigate back and re-open to verify persistence
            await page.locator('main button:has(span.mdi--arrow-left)').click();
            await openMetadataEditor(page);
            await field.expectPersisted(page, field.value);
        });
    }

    test('Photographer can add copyright', { tag: ['@feature:delivery:metadata'] }, async ({ page }) => {
        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(galleryName + ' Copyright');
        const upload = new UploadHelper(page);
        await upload.uploadSampleImage();

        // Set copyright via profile page
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('Profil');
        await page.getByRole('main').locator('.form-control').filter({ hasText: 'Standard-Urheber' }).locator('input').fill('© Test Photographer');
        await page.getByRole('main').getByRole('button', { name: 'Speichern' }).click();
        await expect(page.locator('.toast')).toBeVisible({ timeout: 5000 });

        // Navigate back to gallery and open detail view
        await sidebar.navigateTo('Galerien & Ordner');
        const galLink = page.locator('main').locator('a').filter({ hasText: galleryName + ' Copyright' }).first();
        await expect(galLink).toBeVisible();
        await galLink.scrollIntoViewIfNeeded();
        await galLink.click();
        await expect(page.getByRole('heading', { name: galleryName + ' Copyright' })).toBeVisible();

        await openMetadataEditor(page);

        const copyrightField = page.getByRole('main').locator('.form-control').filter({ hasText: 'Urheber / Copyright' }).locator('input');
        await expect(copyrightField).toHaveValue('© Test Photographer');
    });
});
