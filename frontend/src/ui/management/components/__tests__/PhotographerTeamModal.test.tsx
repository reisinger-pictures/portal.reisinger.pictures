import {describe, it, expect, vi, beforeEach} from 'vitest';
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {renderWithProviders} from '../../../../test-setup';
import PhotographerTeamModal from '../PhotographerTeamModal';
import type {GalleryGroup} from '../../../../logic/useGalleries';
import useSWR from 'swr';

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: vi.fn() }),
}));
vi.mock('../../../../api', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../../api')>()),
    apiMutate: vi.fn(),
}));
import {apiMutate} from '../../../../api';

// One assignable photographer and one super-admin (always filtered out).
const USERS = [
    {id: 'p1', name: 'Anna Fotografin', email: 'anna@example.com', is_photographer: true, is_super_admin: false, photographer_galleries: [], photographer_gallery_groups: []},
    {id: 'p2', name: 'Admin Root', email: 'root@example.com', is_photographer: true, is_super_admin: true, photographer_galleries: [], photographer_gallery_groups: []},
];

const item: GalleryGroup = {
    id: 'g1',
    name: 'Team Galerie',
    parent_id: null,
    restricted_photographers: true,
    effective_restricted_photographers: true,
};

function renderModal() {
    return renderWithProviders(
        <PhotographerTeamModal isOpen onClose={vi.fn()} item={item} isGroup={false} onUpdateState={vi.fn()} />,
    );
}

describe('PhotographerTeamModal bounded layout', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useSWR).mockImplementation((() => ({
            data: USERS,
            isLoading: false,
            mutate: vi.fn(),
        })) as never);
    });

    // The migration onto the shell's bounded layout. The gallery line and the
    // access-status select are the head, pinned above the photographer list.
    // This pins the wiring: dropping `bodyHead` would move the select into the
    // scroll region, where it could scroll out of reach — and the functional
    // E2E (`tests/e2e/photographer/team-access.spec.ts`) selects it without
    // scrolling, so it would stay green.
    it('keeps the status head out of the scroll region and bounds the box at 80vh', () => {
        renderModal();

        const box = screen.getByRole('dialog').firstElementChild as HTMLElement;
        expect(box).toHaveClass('max-h-80vh', 'flex', 'flex-col');
        expect(box).not.toHaveClass('max-h-90vh');

        const scroller = box.querySelector('.overflow-y-auto') as HTMLElement;
        expect(scroller).not.toBeNull();
        // A select that scrolls away is a select you cannot change.
        expect(scroller).not.toContainElement(screen.getByRole('combobox'));
        expect(scroller).not.toContainElement(screen.getByText('Team Galerie', {exact: true}));
        expect(scroller).toContainElement(screen.getByText('anna@example.com'));
    });

    it('disables the status while saving and restores it when the save fails', async () => {
        const eventUser = userEvent.setup();
        let rejectSave: ((error: Error) => void) | null = null;
        vi.mocked(apiMutate).mockImplementation(() => new Promise<never>((_resolve, reject) => {
            rejectSave = reject;
        }));

        renderModal();

        const status = screen.getByRole('combobox', { name: 'Zugriffs-Status (Fotografen)' });
        await eventUser.selectOptions(status, 'false');
        expect(status).toBeDisabled();
        expect(status).toHaveAttribute('aria-busy', 'true');

        if (!rejectSave) throw new Error('Expected the save request to be pending');
        (rejectSave as (error: Error) => void)(new Error('Speichern fehlgeschlagen'));
        await waitFor(() => expect(status).toHaveValue('true'));
        expect(status).toBeEnabled();
        expect(status).toHaveAttribute('aria-busy', 'false');
    });
});
