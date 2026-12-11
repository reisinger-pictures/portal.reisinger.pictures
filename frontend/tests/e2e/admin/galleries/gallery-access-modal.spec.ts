import {expect, test} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {GalleryHelper} from '../../helpers/GalleryHelper';

test.describe('Gallery access modal', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        // Two roles are required to reach the button: the management gallery
        // action row only renders for a photographer, and "Zugriff..." exists
        // only when `onOpenAccess` is passed, i.e. for an admin. A single-role
        // user never sees the control.
        testUser = await helper.createIsolatedUser('photographer', { additionalRoles: ['admin'] });
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('opens the user-access dialog from a gallery', { tag: ['@feature:admin:galleries'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        const galleryName = `Access Modal ${Math.random().toString(36).substring(2, 8)}`;
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);

        const accessButton = page.getByRole('button', { name: 'Zugriff...' });
        await expect(accessButton).toBeVisible({ timeout: 15000 });
        await accessButton.click();

        // The dialog is rendered only once /api/management/users has resolved,
        // so this wait is also the loading boundary.
        const dialog = page.getByRole('dialog', { name: 'Nutzer-Zugriff verwalten' });
        await expect(dialog).toBeVisible({ timeout: 15000 });
        // The dialog names the gallery it manages...
        await expect(dialog.getByText(galleryName, { exact: true })).toBeVisible();
        // ...and offers the user search field that scopes the list.
        await expect(dialog.getByRole('textbox')).toBeVisible();
    });

    // GA-08: the dialog's core action is now exercised end to end — assign a
    // client, close, reopen and prove the grant persisted ("Entfernen"
    // instead of "Hinzufügen"), then remove it again and prove that too.
    test('assigns a client and the grant survives a reopen', { tag: ['@feature:admin:galleries'] }, async ({ page }) => {
        const client = await helper.createIsolatedUser('client');

        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const galleryHelper = new GalleryHelper(page, helper);
        const galleryName = `Access Flow ${Math.random().toString(36).substring(2, 8)}`;
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);

        const main = page.getByRole('main');
        const openDialog = async () => {
            await main.getByRole('button', { name: 'Zugriff...' }).click();
            const dialog = page.getByRole('dialog', { name: 'Nutzer-Zugriff verwalten' });
            await expect(dialog).toBeVisible({ timeout: 15000 });
            return dialog;
        };

        let dialog = await openDialog();
        await dialog.getByRole('textbox').fill(client.email);
        await dialog.getByRole('button', { name: 'Hinzufügen' }).click();
        await expect(dialog.getByRole('button', { name: 'Entfernen' })).toBeVisible({ timeout: 15000 });
        await dialog.getByRole('button', { name: 'Schließen' }).click();
        await expect(dialog).toBeHidden();

        // Reopen after a full close: persistence, not just local state.
        dialog = await openDialog();
        await dialog.getByRole('textbox').fill(client.email);
        await expect(dialog.getByRole('button', { name: 'Entfernen' })).toBeVisible({ timeout: 15000 });
        await dialog.getByRole('button', { name: 'Entfernen' }).click();
        await expect(dialog.getByRole('button', { name: 'Hinzufügen' })).toBeVisible({ timeout: 15000 });
    });
});
