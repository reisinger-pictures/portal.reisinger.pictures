import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import UIProvider from '../../../components/UIProvider';
import type { Gallery } from '../../../../logic/useGalleries';
import type { ComponentProps } from 'react';
import GalleryMetadataDefaultsModal from '../GalleryMetadataDefaultsModal';

type GalleryUpdateHandler = ComponentProps<typeof GalleryMetadataDefaultsModal>['onUpdate'];

// GA-13: the dialog ships a Zod resolver like every other RHF form and its
// submit payload / dirty guard get a direct component proof instead of
// relying on the single E2E happy path.
vi.mock('../../../components/IptcMetadataEditor', () => ({
    default: ({ data, onChange }: { data: { title?: string }; onChange: (next: { title?: string }) => void }) => (
        <input
            aria-label="Titel"
            value={data.title ?? ''}
            onChange={event => onChange({ ...data, title: event.target.value })}
        />
    ),
}));

vi.mock('../AIGalleryDefaultsModal', () => ({
    default: () => null,
}));

const gallery = {
    id: 'gallery-1',
    name: 'Testgalerie',
    slug: 'testgalerie',
    type: 'delivery',
    is_live: false,
    is_public: false,
    gallery_group_id: null,
    expires_at: '2026-12-31T00:00:00.000000Z',
    allow_client_metadata_edit: false,
    default_title: '',
    default_description: '',
    default_keywords: '',
    default_location: '',
    default_city: '',
    default_state: '',
    default_country: '',
    default_iso_country: '',
} as unknown as Gallery;

function renderModal(onUpdate: GalleryUpdateHandler, confirmResult = false) {
    const onClose = vi.fn();
    const confirm = vi.fn().mockResolvedValue(confirmResult);
    renderWithProviders(
        <UIProvider>
            <ModalConfirmContext.Provider value={{ confirm }}>
                <GalleryMetadataDefaultsModal isOpen onClose={onClose} gallery={gallery} onUpdate={onUpdate} />
            </ModalConfirmContext.Provider>
        </UIProvider>,
    );
    return { onClose, confirm };
}

describe('GalleryMetadataDefaultsModal', () => {
    it('submits the expires_at date part and the metadata options as positional arguments', async () => {
        const user = userEvent.setup();
        const onUpdate = vi.fn().mockResolvedValue(undefined);
        const { onClose } = renderModal(onUpdate);

        await user.click(screen.getByLabelText(/Standard-Metadaten beim Upload anwenden/));
        await user.type(screen.getByLabelText('Titel'), 'Mein Titel');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
        expect(onUpdate).toHaveBeenCalledWith(
            'gallery-1',
            'Testgalerie',
            'testgalerie',
            'delivery',
            false,
            false,
            null,
            undefined,
            '2026-12-31',
            {
                allow_client_metadata_edit: false,
                apply_metadata_to_photos: true,
                default_title: 'Mein Titel',
                default_description: '',
                default_keywords: '',
                default_location: '',
                default_city: '',
                default_state: '',
                default_country: '',
                default_iso_country: '',
            },
        );
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    });

    it('keeps the dialog open with the entered values when saving rejects', async () => {
        const user = userEvent.setup();
        const onUpdate = vi.fn().mockRejectedValue(new Error('Speichern fehlgeschlagen'));
        const { onClose } = renderModal(onUpdate);

        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
        expect(onClose).not.toHaveBeenCalled();
    });

    it('asks before discarding changes via Abbrechen (dirty guard)', async () => {
        const user = userEvent.setup();
        const onUpdate = vi.fn().mockResolvedValue(undefined);
        const { onClose, confirm } = renderModal(onUpdate, false);

        await user.click(screen.getByLabelText(/Standard-Metadaten beim Upload anwenden/));
        await user.type(screen.getByLabelText('Titel'), 'Mein Titel');
        await user.click(screen.getByRole('button', { name: 'Abbrechen' }));

        await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
        expect(onClose).not.toHaveBeenCalled();
    });
});
