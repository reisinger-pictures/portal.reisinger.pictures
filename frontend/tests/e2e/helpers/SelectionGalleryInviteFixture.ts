import { expect, type Page } from '@playwright/test';
import { AuthHelper } from './AuthHelper';
import { E2ESessionHelper } from './E2ESessionHelper';
import { FormHelper } from './FormHelper';
import { ModalHelper } from './ModalHelper';
import { SidebarHelper } from './SidebarHelper';
import { tapOrClick } from './TapOrClick';
import { UploadHelper } from './UploadHelper';

export interface SelectionGalleryInviteOptions {
    galleryName: string;
    /**
     * Name of the personal invite. Omitted means the invite modal is submitted
     * with its defaults, as the anonymous magic-link flow does it.
     */
    inviteName?: string;
    /** Password for the gallery modal; omitted = no password protection. */
    galleryPassword?: string;
    /**
     * Opens the just-created gallery. Each spec keeps its own locator strategy
     * (plain link filter, retrying `toPass`, regex) because that is the
     * navigation under its own conditions, not the shared setup.
     */
    openGallery: () => Promise<void>;
}

/**
 * Create a selection gallery with one sample photo and one invite link.
 *
 * This is the common prologue of the selection/rating flows (client, PhotoSwipe,
 * rating regression, both magic-link variants): the gallery is created through
 * the real gallery modal, the sample image is uploaded and the invite link is
 * generated and read before the modal closes. What happens after the link
 * (anonymous redeem, named guest, password gate, lightbox) differs per spec and
 * stays there.
 */
export async function createSelectionGalleryInvite(
    page: Page,
    helper: E2ESessionHelper,
    photographer: { email: string },
    options: SelectionGalleryInviteOptions,
): Promise<string> {
    const modal = new ModalHelper(page);
    const form = new FormHelper(page, modal);

    await new AuthHelper(page).login(photographer.email);
    await new SidebarHelper(page).openNewGalleryModal();
    await form.fillGalleryModal({ name: options.galleryName, type: 'Auswahl (Ratings)' });
    if (options.galleryPassword !== undefined) {
        await modal.fillInputByLabel('Passwort', options.galleryPassword);
    }
    const created = await modal.submitModal('Speichern');
    if (created?.gallery?.id) helper.trackGallery(created.gallery.id);

    await options.openGallery();
    await new UploadHelper(page).uploadSampleImage();

    await page.getByRole('button', { name: 'Einladungslink...' }).click();
    if (options.inviteName !== undefined) {
        await form.fillInviteModal({ type: 'personal', name: options.inviteName });
    }
    await modal.clickButton('Generieren');

    await expect(page.locator('text=Erfolgreich generiert!')).toBeVisible();
    const inviteLink = await modal.activeModal.locator('input[readonly]').inputValue();

    // The header close and the footer's "Schließen" share a name, so scope to
    // the footer — see the InviteModal footer note.
    await tapOrClick(page, page.getByRole('dialog').getByTestId('modal-actions').getByRole('button', { name: 'Schließen', exact: true }));

    return inviteLink;
}
