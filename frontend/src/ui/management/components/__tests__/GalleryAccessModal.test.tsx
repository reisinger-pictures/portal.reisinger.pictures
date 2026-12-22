import {describe, it, expect, vi, beforeEach} from 'vitest';
import {screen, waitFor} from '@testing-library/react';
import {renderWithProviders} from '../../../../test-setup';
import userEvent from '@testing-library/user-event';
import GalleryAccessModal from '../GalleryAccessModal';
import useSWR from 'swr';

const { apiMutateMock, showToastMock, mutateMock } = vi.hoisted(() => ({
    apiMutateMock: vi.fn(),
    showToastMock: vi.fn(),
    mutateMock: vi.fn(),
}));

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../../../api', () => ({
    apiMutate: apiMutateMock,
    fetcher: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: showToastMock }),
}));

const USERS = [
    {id: 'u1', name: 'Mrs. Eloise Dickinson', email: 'prohaska.jalon@example.org', galleries: [{id: 'g1'}]},
    {id: 'u2', name: 'E2E photographer', email: 'e2e-photographer-0t4nlatx@example.com', galleries: []},
    {id: 'u3', name: 'E2E photographer', email: 'e2e-photographer-zxxo5jq6@example.com', galleries: [{id: 'other'}]},
    {id: 'u4', name: 'Admin Root', email: 'root@example.com', is_super_admin: true, galleries: []},
];

function setup() {
    apiMutateMock.mockResolvedValue({});
    vi.mocked(useSWR).mockImplementation((() => ({
        data: USERS,
        isLoading: false,
        mutate: mutateMock,
    })) as never);
}

function renderModal(galleryType: 'selection' | 'delivery' = 'delivery') {
    return renderWithProviders(
        <GalleryAccessModal
            galleryId="g1"
            galleryName="UI Review Galerie"
            galleryType={galleryType}
            isOpen
            onClose={vi.fn()}
        />,
    );
}

describe('GalleryAccessModal user list affordances', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setup();
    });

    // The list is a scroll container, so its bottom edge cuts a row in half
    // whenever more users fit than there is room for. The count and the fade at
    // that edge are what make the cut read as "there is more below" instead of
    // as a broken render. This test pins the count, and with it the promise that
    // every user is still listed: a list that stops at the fold without saying
    // so would pass a visual check and still hide users.
    it('lists every user and states how many are listed', () => {
        renderModal();

        // Super-admins are filtered out by design, so three remain.
        expect(screen.getByText('3 Nutzer')).toBeInTheDocument();
        expect(screen.getByText('prohaska.jalon@example.org')).toBeInTheDocument();
        expect(screen.getByText('e2e-photographer-0t4nlatx@example.com')).toBeInTheDocument();
        expect(screen.getByText('e2e-photographer-zxxo5jq6@example.com')).toBeInTheDocument();
        expect(screen.queryByText('root@example.com')).not.toBeInTheDocument();
    });

    it('counts and lists only the users matching the search', async () => {
        const user = userEvent.setup();
        renderModal();

        await user.type(screen.getByPlaceholderText('Nutzer suchen...'), 'zxxo5jq6');

        expect(screen.getByText('1 Nutzer')).toBeInTheDocument();
        expect(screen.getByText('e2e-photographer-zxxo5jq6@example.com')).toBeInTheDocument();
        expect(screen.queryByText('prohaska.jalon@example.org')).not.toBeInTheDocument();
    });

    // An empty list must not leave a frame behind. The body is the scroll
    // region and carries a border, and the fade at its bottom edge is a
    // gradient that covers a row cut in half — with nobody to list, the two
    // together render as one empty white box that reads like an empty input
    // field instead of like "there is nobody here". The count in the pinned
    // head already states the empty state, so the body collapses.
    it('collapses the list frame when no user matches', async () => {
        const user = userEvent.setup();
        renderModal();

        await user.type(screen.getByPlaceholderText('Nutzer suchen...'), 'zzz-kein-treffer');

        expect(screen.getByText('0 Nutzer')).toBeInTheDocument();

        const box = screen.getByRole('dialog').firstElementChild as HTMLElement;
        const scroller = box.querySelector('.overflow-y-auto') as HTMLElement;
        expect(scroller).not.toBeNull();
        expect(scroller).not.toHaveClass('border');
        expect(scroller.querySelector('.sticky.bottom-0')).toBeNull();
    });

    // The migration onto the shell's bounded layout. The search field used to be
    // pinned by a hand-rolled `max-h-80vh` box plus its own scroll list; now the
    // shell owns both. This pins that wiring: the head must stay outside the
    // region that scrolls, and the box must carry the named 80vh bound and not
    // the shell's 90vh default. Without it, dropping `bodyHead` would let the
    // search field scroll away with the list and the behaviour tests above would
    // still be green.
    it('keeps the search head out of the scroll region and bounds the box at 80vh', () => {
        renderModal();

        const box = screen.getByRole('dialog').firstElementChild as HTMLElement;
        expect(box).toHaveClass('max-h-80vh', 'flex', 'flex-col');
        expect(box).not.toHaveClass('max-h-90vh');

        const scroller = box.querySelector('.overflow-y-auto') as HTMLElement;
        expect(scroller).not.toBeNull();
        // The list scrolls; the head that scopes it does not live in that region.
        expect(scroller).not.toContainElement(screen.getByPlaceholderText('Nutzer suchen...'));
        expect(scroller).not.toContainElement(screen.getByText('3 Nutzer'));
        expect(scroller).toContainElement(screen.getByText('prohaska.jalon@example.org'));
        // With users to list, the region carries its frame and the fade that
        // covers a row cut in half at the bottom edge.
        expect(scroller).toHaveClass('border');
        const fade = scroller.querySelector('.sticky.bottom-0');
        expect(fade).not.toBeNull();
        // The fade belongs to the bottom edge of the scroll region: it has to be
        // its last element, otherwise it would cover the first row instead of
        // the cut one.
        expect(scroller.lastElementChild).toBe(fade);
    });

    // D-43: a direct client assignment carries delivery galleries only. The
    // API refuses a selection gallery, so the dialog must not offer what the
    // API refuses — the admin would otherwise only learn the rule from a 403
    // toast after the click. A row that already holds a legacy grant keeps
    // its removal, because the API never blocks a removal.
    // GA-08: the dialog's core action — attach/detach via sync-access with a
    // success toast and a revalidation — is pinned, not only the list render.
    it('teilt einen Nutzer zu (attach) und meldet den Erfolg', async () => {
        const user = userEvent.setup();
        renderModal();

        // u2 (no grant yet) is the second listed row's action.
        const addButtons = screen.getAllByRole('button', { name: 'Hinzufügen' });
        await user.click(addButtons[0]);

        await waitFor(() => expect(apiMutateMock).toHaveBeenCalledWith(
            '/api/management/galleries/g1/sync-access',
            'POST',
            { user_id: 'u2', action: 'attach' },
        ));
        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('success', 'Zugriff erteilt'));
        expect(mutateMock).toHaveBeenCalledTimes(1);
    });

    it('entzieht einen bestehenden Zugriff (detach)', async () => {
        const user = userEvent.setup();
        renderModal();

        await user.click(screen.getByRole('button', { name: 'Entfernen' }));

        await waitFor(() => expect(apiMutateMock).toHaveBeenCalledWith(
            '/api/management/galleries/g1/sync-access',
            'POST',
            { user_id: 'u1', action: 'detach' },
        ));
        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('success', 'Zugriff entzogen'));
        expect(mutateMock).toHaveBeenCalledTimes(1);
    });

    it('offers the client assignment for a delivery gallery only', () => {
        const delivery = renderModal('delivery');
        expect(screen.getAllByRole('button', { name: 'Hinzufügen' }).length).toBeGreaterThan(0);
        delivery.unmount();

        renderModal('selection');
        expect(screen.queryAllByRole('button', { name: 'Hinzufügen' })).toHaveLength(0);
        // The legacy grant of u1 is still removable.
        expect(screen.getByRole('button', { name: 'Entfernen' })).toBeInTheDocument();
    });
});
