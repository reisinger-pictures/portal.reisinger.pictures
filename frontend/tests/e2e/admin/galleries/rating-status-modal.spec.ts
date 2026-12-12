import {expect, test} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {GalleryHelper} from '../../helpers/GalleryHelper';
import {FormHelper} from '../../helpers/FormHelper';
import {ModalHelper} from '../../helpers/ModalHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';
import {UploadHelper} from '../../helpers/UploadHelper';
import {tapOrClick} from '../../helpers/TapOrClick';

test.describe('Rating status modal', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('opens the ratings & status dialog for a selection gallery', { tag: ['@feature:admin:galleries'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        const galleryName = `Ratings Modal ${Math.random().toString(36).substring(2, 8)}`;
        // "Bewertungen..." only renders for `type === 'selection'`, so the
        // gallery must be created as a selection gallery through the real modal.
        await galleryHelper.createAndOpenSelectionGallery(galleryName);

        const main = page.getByRole('main');
        const ratingsButton = main.getByRole('button', { name: 'Bewertungen...' });
        await expect(ratingsButton).toBeVisible({ timeout: 15000 });
        await ratingsButton.click();

        const dialog = main.getByRole('dialog', { name: 'Bewertungen & Status' });
        await expect(dialog).toBeVisible({ timeout: 5000 });
        // Both sections are fed by the real rating endpoints for an empty
        // gallery, so their headings are the proof that the modal rendered its
        // content rather than only its shell.
        await expect(dialog.getByRole('heading', { name: 'Beteiligte Personen' })).toBeVisible({ timeout: 15000 });
        await expect(dialog.getByRole('heading', { name: 'Detaillierte Auswertungen (Bild-Bewertungen)' })).toBeVisible();
        // FS-21: the empty states are content, not shell — a broken status
        // endpoint must not pass on headings alone.
        await expect(dialog.getByText(/keine Personen für diese Galerie freigeschaltet/)).toBeVisible();
        await expect(dialog.getByText('Noch keine Bewertungen vorhanden.')).toBeVisible();
    });

    // Selection galleries are private and cannot be assigned directly. An
    // invited guest becomes visible in rating status after their first rating.
    test('shows an invited guest and their rating progress', { tag: ['@feature:admin:galleries'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        const galleryName = `Ratings Data ${Math.random().toString(36).substring(2, 8)}`;
        const galleryId = await galleryHelper.createAndOpenSelectionGallery(galleryName);
        expect(galleryId).toBeTruthy();

        await new UploadHelper(page).uploadSampleImage();

        const guestName = `Rating Guest ${Math.random().toString(36).substring(2, 8)}`;
        const modal = new ModalHelper(page);
        const form = new FormHelper(page, modal);
        const main = page.getByRole('main');
        await main.getByRole('button', { name: 'Einladungslink...' }).click();
        await form.fillInviteModal({type: 'personal', name: guestName});
        await modal.clickButton('Generieren');
        await expect(main.getByText('Erfolgreich generiert!')).toBeVisible();
        const inviteLink = await modal.activeModal.locator('input[readonly]').inputValue();
        await tapOrClick(page, main.getByRole('dialog').getByTestId('modal-actions')
            .getByRole('button', {name: 'Schließen', exact: true}));

        await auth.logout();
        await page.goto(inviteLink);
        await expect(main.getByRole('heading', {name: 'Willkommen zur Fotoauswahl'})).toBeVisible();
        await main.getByRole('checkbox', {name: /datenschutzerklärung/i}).check();
        await main.getByRole('button', {name: `Weiter als ${guestName}`}).click();
        await expect(main.getByRole('heading', {name: galleryName})).toBeVisible();

        const photoLink = main.locator('a[data-photo-id]').first();
        await expect(photoLink).toBeVisible({timeout: 15000});
        await photoLink.click();
        const lightbox = page.locator('.pswp');
        await expect(lightbox.getByRole('button', {name: /close/i})).toBeVisible();
        const ratingResponse = page.waitForResponse(response =>
            /\/api\/photos\/[^/]+\/rate(?:\?|$)/.test(response.url())
            && response.request().method() === 'POST',
        );
        await page.keyboard.press('5');
        expect((await ratingResponse).ok()).toBe(true);
        await lightbox.getByRole('button', {name: /close/i}).click();

        await auth.logout();
        await auth.login(testUser.email, testUser.password);
        await new SidebarHelper(page).navigateTo('Galerien');
        await galleryHelper.openGallery(galleryName);

        const ratingsButton = main.getByRole('button', { name: 'Bewertungen...' });
        await expect(ratingsButton).toBeVisible({ timeout: 15000 });
        await ratingsButton.click();

        const dialog = main.getByRole('dialog', { name: 'Bewertungen & Status' });
        await expect(dialog).toBeVisible({ timeout: 15000 });
        // The second table contains per-photo ratings and may also mention
        // this guest. Progress belongs to the first, "Beteiligte Personen" table.
        const guestRow = dialog.getByRole('table').first().getByRole('row').filter({ hasText: guestName });
        await expect(guestRow).toHaveCount(1, { timeout: 15000 });
        await expect(guestRow).toContainText(/1 von 1 Bildern bewertet/);
        // The export's `filename` is the photo title (`RatingService`), and
        // the browser upload derives that title from the original name
        // without its extension (`ImageController`: PATHINFO_FILENAME) — the
        // fixture carries no IPTC title, so the cell reads `sample`, never
        // `sample.jpg` (CI 48720670311, Desktop + Mobile Admin 2/2).
        await expect(dialog.getByRole('table').nth(1).getByText('sample', {exact: true})).toBeVisible();
    });
});
