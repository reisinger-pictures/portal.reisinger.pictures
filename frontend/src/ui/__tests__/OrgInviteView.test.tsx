import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {renderWithProviders} from '../../test-setup';
import OrgInviteView from '../OrgInviteView';
import {useAuth} from '../../logic/useAuth';
import {apiMutate} from '../../api';

const {mockToken, mockNavigate, mockMutate} = vi.hoisted(() => ({
    mockToken: {value: 'org-token'},
    mockNavigate: vi.fn(),
    mockMutate: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useNavigate: () => mockNavigate,
        useParams: () => ({token: mockToken.value}),
    };
});

vi.mock('swr', () => ({
    useSWRConfig: () => ({mutate: mockMutate}),
}));

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../api', () => ({
    apiMutate: vi.fn(),
}));

vi.mock('../components/PageLayout', () => ({
    default: ({children}: {children: React.ReactNode}) => <div data-testid="page-layout">{children}</div>,
}));

function renderOrgInvite() {
    return renderWithProviders(
        <MemoryRouter>
            <OrgInviteView/>
        </MemoryRouter>,
    );
}

function deferredResponse() {
    let resolve: (response: Response) => void = () => undefined;
    const promise = new Promise<Response>((settle) => {
        resolve = settle;
    });
    return {promise, resolve};
}

describe('OrgInviteView invite lookup', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockToken.value = 'org-token';
        vi.mocked(useAuth).mockReturnValue({
            user: undefined,
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        vi.mocked(apiMutate).mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('ignores an older organization lookup after the token changes', async () => {
        const oldLookup = deferredResponse();
        const newLookup = deferredResponse();
        const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
            void init;
            return input.toString().includes('old-token') ? oldLookup.promise : newLookup.promise;
        });
        vi.stubGlobal('fetch', fetchMock);

        mockToken.value = 'old-token';
        const view = renderOrgInvite();
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

        mockToken.value = 'new-token';
        view.rerender(
            <MemoryRouter>
                <OrgInviteView/>
            </MemoryRouter>,
        );
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));

        newLookup.resolve(new Response(JSON.stringify({
            org_name: 'Neue Organisation',
            email: 'new@example.com',
            expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        }), {status: 200, headers: {'Content-Type': 'application/json'}}));
        await waitFor(() => expect(screen.getAllByText('Neue Organisation')).not.toHaveLength(0));

        oldLookup.resolve(new Response(JSON.stringify({
            org_name: 'Alte Organisation',
            email: 'old@example.com',
            expires_at: new Date(Date.now() + 86_400_000).toISOString(),
        }), {status: 200, headers: {'Content-Type': 'application/json'}}));
        await waitFor(() => expect(screen.queryByText('Alte Organisation')).not.toBeInTheDocument());

        expect(screen.getAllByText('Neue Organisation')).not.toHaveLength(0);
        expect(fetchMock.mock.calls[0][1]?.signal).toMatchObject({aborted: true});
        expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/refresh', expect.anything());
    });

    it('announces the loading state while the invitation is resolved', async () => {
        const lookup = deferredResponse();
        vi.stubGlobal('fetch', vi.fn(() => lookup.promise));

        renderOrgInvite();

        expect(screen.getByRole('status')).toHaveTextContent('Einladung wird geladen…');

        lookup.resolve(new Response(JSON.stringify({
            org_name: 'Lade-Organisation',
            email: 'laden@example.com',
            expires_at: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

        await waitFor(() => expect(screen.getByRole('button', { name: 'Beitreten & Fortfahren' })).toBeInTheDocument());
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('does not attempt centralized refresh for a public organization lookup error', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(null, {status: 401}));
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByText('Dieser Einladungslink ist ungültig.')).toBeInTheDocument());
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalledWith('/api/auth/refresh', expect.anything());
    });

    it('distinguishes an expired invitation from an invalid link', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            expired: true,
            expires_at: new Date(Date.now() - 60_000).toISOString(),
        }), {status: 410, headers: {'Content-Type': 'application/json'}}));
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByText('Diese Einladung ist abgelaufen.')).toBeInTheDocument());
        expect(screen.queryByText('Dieser Einladungslink ist ungültig.')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Beitreten & Fortfahren'})).not.toBeInTheDocument();
        expect(screen.queryByText('Abgelaufene Organisation')).not.toBeInTheDocument();
        expect(screen.queryByDisplayValue('expired@example.com')).not.toBeInTheDocument();
    });

    it('warns a logged-in user about the organization switch and sends no redeem request on cancel (OR-01)', async () => {
        vi.mocked(useAuth).mockReturnValue({
            user: {
                id: 'u-logged-in',
                guest_id: null,
                name: 'Eingeloggt',
                email: 'eingeloggt@example.com',
                billing_name: null,
                billing_company: null,
                billing_street: null,
                billing_zip: null,
                billing_city: null,
                brand: 'rp',
                ftp_slug: null,
                metadata_copyright: null,
                is_cross_brand: false,
                is_super_admin: false,
                is_admin: false,
                is_photographer: false,
                is_org_admin: true,
                is_power_user: false,
                is_pending: false,
                can_edit_metadata: false,
                can_purchase_upgrades: false,
                roles: ['org_admin'],
                transient_galleries: [],
                transient_meta_galleries: [],
                photographer_gallery_groups: [],
                org_scope: { org_id: 'org-alt', gallery_ids: [], gallery_group_ids: [] },
            },
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        const fetchMock = vi.fn((input: RequestInfo | URL) => {
            const url = input.toString();
            if (url.includes('/api/management/orgs/')) {
                return Promise.resolve(new Response(JSON.stringify({ name: 'Alte Organisation' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                org_name: 'Neue Organisation',
                email: 'eingeladen@example.com',
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        });
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByRole('button', { name: 'Beitreten & Fortfahren' })).toBeInTheDocument());
        expect(screen.getByTestId('org-invite-logged-in-account')).toHaveTextContent('eingeloggt@example.com');

        fireEvent.click(screen.getByRole('button', { name: 'Beitreten & Fortfahren' }));

        const confirmation = await screen.findByTestId('org-switch-confirmation');
        await waitFor(() => expect(confirmation).toHaveTextContent('Alte Organisation'));
        expect(confirmation).toHaveTextContent('Neue Organisation');
        expect(confirmation).toHaveTextContent('eingeloggt@example.com');
        expect(confirmation).toHaveTextContent('verlässt du Alte Organisation');
        expect(vi.mocked(apiMutate)).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

        expect(screen.queryByTestId('org-switch-confirmation')).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Beitreten & Fortfahren' })).toBeInTheDocument();
        expect(vi.mocked(apiMutate)).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Beitreten & Fortfahren' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Organisation wechseln und beitreten' }));

        await waitFor(() => expect(vi.mocked(apiMutate)).toHaveBeenCalledTimes(1));
        expect(vi.mocked(apiMutate)).toHaveBeenCalledWith('/api/org-invites/redeem', 'POST', {
            token: 'org-token',
            accept_privacy: true,
        });
    });

    // #429: a plain member (no org_scope) still gets their current org named
    // in the switch warning, from the session's own org context alone.
    it('names the current organization for a non-admin member from the session (#429)', async () => {
        vi.mocked(useAuth).mockReturnValue({
            user: {
                id: 'u-member',
                guest_id: null,
                name: 'Mitglied',
                email: 'mitglied@example.com',
                billing_name: null,
                billing_company: null,
                billing_street: null,
                billing_zip: null,
                billing_city: null,
                brand: 'rp',
                ftp_slug: null,
                metadata_copyright: null,
                is_cross_brand: false,
                is_super_admin: false,
                is_admin: false,
                is_photographer: false,
                is_org_admin: false,
                org_id: 'org-alt',
                org_name: 'Alte Organisation',
                is_power_user: false,
                is_pending: false,
                can_edit_metadata: false,
                can_purchase_upgrades: false,
                roles: ['client'],
                transient_galleries: [],
                transient_meta_galleries: [],
                photographer_gallery_groups: [],
            },
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        const fetchMock = vi.fn((input: RequestInfo | URL) => {
            const url = input.toString();
            if (url.includes('/api/management/orgs/')) {
                return Promise.resolve(new Response(JSON.stringify({ name: 'Alte Organisation' }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            return Promise.resolve(new Response(JSON.stringify({
                org_name: 'Neue Organisation',
                email: 'eingeladen@example.com',
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        });
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByRole('button', { name: 'Beitreten & Fortfahren' })).toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: 'Beitreten & Fortfahren' }));

        const confirmation = await screen.findByTestId('org-switch-confirmation');
        expect(confirmation).toHaveTextContent('verlässt du Alte Organisation');
        expect(confirmation).toHaveTextContent('Neue Organisation');
        expect(fetchMock).not.toHaveBeenCalledWith('/api/management/orgs/org-alt', expect.anything());
        expect(vi.mocked(apiMutate)).not.toHaveBeenCalled();
    });

    // #491: a guest session is not a registered account. `useAuth` also returns
    // a user object for guests (`guest_id` set), but the backend requires a
    // `name` from them and there is no organization to switch.
    it('treats a guest session like an anonymous redeemer, not a logged-in user', async () => {
        vi.mocked(useAuth).mockReturnValue({
            user: {
                id: 'guest-1',
                guest_id: 'guest-1',
                name: 'Gast',
                email: '',
                billing_name: null,
                billing_company: null,
                billing_street: null,
                billing_zip: null,
                billing_city: null,
                brand: null,
                ftp_slug: null,
                metadata_copyright: null,
                is_cross_brand: false,
                is_super_admin: false,
                is_admin: false,
                is_photographer: false,
                is_org_admin: false,
                is_power_user: false,
                is_pending: false,
                can_edit_metadata: false,
                can_purchase_upgrades: false,
                roles: [],
                transient_galleries: [],
                transient_meta_galleries: [],
                photographer_gallery_groups: [],
            },
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            org_name: 'Gast-Organisation',
            email: 'eingeladen@example.com',
            expires_at: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByRole('button', { name: 'Beitreten & Fortfahren' })).toBeInTheDocument());
        // No "Du bist als … angemeldet" badge with an empty guest e-mail.
        expect(screen.queryByTestId('org-invite-logged-in-account')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Beitreten & Fortfahren' }));

        // No org-switch confirmation; the guest gets the account-creation card.
        expect(screen.queryByTestId('org-switch-confirmation')).not.toBeInTheDocument();
        expect(await screen.findByRole('heading', { name: 'Account erstellen' })).toBeInTheDocument();

        fireEvent.change(screen.getByPlaceholderText('z.B. Maria Muster'), { target: { value: 'Gast Nutzer' } });
        fireEvent.click(screen.getByRole('checkbox'));
        let resolveRedeem: (value: unknown) => void = () => undefined;
        vi.mocked(apiMutate).mockImplementation(() => new Promise(resolve => {
            resolveRedeem = resolve;
        }) as never);
        fireEvent.click(screen.getByRole('button', { name: 'Account aktivieren & Beitreten' }));

        // The busy button keeps its accessible name and exposes the state.
        const submit = screen.getByRole('button', { name: 'Account aktivieren & Beitreten' });
        expect(submit).toHaveAttribute('aria-busy', 'true');
        expect(submit).toBeDisabled();

        await act(async () => {
            resolveRedeem(undefined);
        });

        await waitFor(() => expect(vi.mocked(apiMutate)).toHaveBeenCalledTimes(1));
        expect(vi.mocked(apiMutate)).toHaveBeenCalledWith('/api/org-invites/redeem', 'POST', {
            token: 'org-token',
            accept_privacy: true,
            name: 'Gast Nutzer',
        });
    });

    it('restores focus to the submit action when redeeming fails', async () => {
        vi.mocked(apiMutate).mockRejectedValue(new Error('Beitritt fehlgeschlagen.'));
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            org_name: 'Fokus-Organisation',
            email: 'fokus@example.com',
            expires_at: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByRole('button', { name: 'Beitreten & Fortfahren' })).toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', { name: 'Beitreten & Fortfahren' }));
        fireEvent.change(screen.getByPlaceholderText('z.B. Maria Muster'), { target: { value: 'Fokus Nutzer' } });
        fireEvent.click(screen.getByRole('checkbox'));

        const submit = screen.getByRole('button', { name: 'Account aktivieren & Beitreten' });
        fireEvent.click(submit);

        expect(await screen.findByText('Beitritt fehlgeschlagen.')).toBeInTheDocument();
        await waitFor(() => expect(submit).toHaveFocus());
    });

    it('opens the privacy policy with opener isolation', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
            org_name: 'Sicherheitsorganisation',
            email: 'member@example.com',
        }), {status: 200, headers: {'Content-Type': 'application/json'}}));
        vi.stubGlobal('fetch', fetchMock);

        renderOrgInvite();

        await waitFor(() => expect(screen.getByRole('button', {name: 'Beitreten & Fortfahren'})).toBeInTheDocument());
        fireEvent.click(screen.getByRole('button', {name: 'Beitreten & Fortfahren'}));

        const privacyLink = screen.getByRole('link', {name: 'Datenschutzerklärung'});
        expect(privacyLink).toHaveAttribute('target', '_blank');
        expect(privacyLink).toHaveAttribute('rel', 'noopener noreferrer');
    });
});
