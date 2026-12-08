import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { completeActionDraft, fetchActionDraft, type ActionDraftDetail } from '../../api';
import { useActionDraftPrefill } from '../useActionDraftPrefill';

vi.mock('../../api', async importOriginal => ({
    ...(await importOriginal<typeof import('../../api')>()),
    fetchActionDraft: vi.fn(),
    completeActionDraft: vi.fn(),
}));

const ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const ID2 = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0aa';

function draftWith(action = 'invite'): ActionDraftDetail {
    return {
        id: ID,
        action,
        status: 'draft',
        summary: 'Einladung',
        created_at: '2026-01-01T00:00:00Z',
        created_by: 'user-1',
        sent_at: null,
        payload: { name: 'Anna', email: 'anna@example.de' },
    };
}

function apiError(status: number): Error & { status: number } {
    return Object.assign(new Error('server rejected'), { status });
}

function Probe() {
    const { draft, payload, error, isLoading, completeDraft, clearParam } = useActionDraftPrefill('inviteDraft');
    const { search } = useLocation();
    const navigate = useNavigate();

    return (
        <div>
            <span data-testid="draft-action">{draft?.action ?? 'none'}</span>
            <span data-testid="payload-name">{typeof payload.name === 'string' ? payload.name : ''}</span>
            <span data-testid="error">{error?.message ?? ''}</span>
            <span data-testid="loading">{String(isLoading)}</span>
            <span data-testid="search">{search}</span>
            <button type="button" onClick={() => void completeDraft()}>Abschließen</button>
            <button type="button" onClick={clearParam}>Parameter entfernen</button>
            <button type="button" onClick={() => void navigate(`/admin-models?inviteDraft=${ID2}`)}>Neuer Link</button>
        </div>
    );
}

function renderAt(path: string) {
    return render(
        <MemoryRouter initialEntries={[path]}>
            <Probe />
        </MemoryRouter>,
    );
}

describe('useActionDraftPrefill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(fetchActionDraft).mockResolvedValue({ draft: draftWith(), confirmation_url: '' });
        vi.mocked(completeActionDraft).mockResolvedValue({ draft: draftWith(), confirmation_url: '' });
    });

    it('loads a valid draft, exposes its payload and consumes the link after completion', async () => {
        renderAt(`/admin-models?inviteDraft=${ID}`);

        expect(screen.getByTestId('loading')).toHaveTextContent('true');
        await waitFor(() => expect(screen.getByTestId('draft-action')).toHaveTextContent('invite'));
        expect(screen.getByTestId('payload-name')).toHaveTextContent('Anna');
        expect(fetchActionDraft).toHaveBeenCalledWith(ID);

        fireEvent.click(screen.getByRole('button', { name: 'Abschließen' }));
        await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(''));
        expect(completeActionDraft).toHaveBeenCalledWith(ID);
        // The completed draft stops driving the surface, so a prefilled modal
        // that derives its open state from it closes instead of staying open.
        expect(screen.getByTestId('draft-action')).toHaveTextContent('none');
        expect(screen.getByTestId('payload-name')).toHaveTextContent('');
    });

    it('reports a missing draft without opening anything', async () => {
        vi.mocked(fetchActionDraft).mockRejectedValue(apiError(404));

        renderAt(`/admin-models?inviteDraft=${ID}`);

        await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('Entwurf nicht gefunden.'));
        expect(screen.getByTestId('draft-action')).toHaveTextContent('none');
        expect(screen.getByTestId('loading')).toHaveTextContent('false');
    });

    it('shows a fetch error for a server failure without opening anything', async () => {
        vi.mocked(fetchActionDraft).mockRejectedValue(apiError(500));

        renderAt(`/admin-models?inviteDraft=${ID}`);

        await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('server rejected'));
        expect(screen.getByTestId('draft-action')).toHaveTextContent('none');
        expect(screen.getByTestId('loading')).toHaveTextContent('false');
    });

    it('does not set state after unmount while the draft is still loading', async () => {
        let resolveFetch!: (value: { draft: ActionDraftDetail; confirmation_url: string }) => void;
        vi.mocked(fetchActionDraft).mockImplementation(() => new Promise(resolve => {
            resolveFetch = resolve;
        }));
        let renders = 0;
        function CountingProbe() {
            renders += 1;
            return <Probe />;
        }

        const view = render(
            <MemoryRouter initialEntries={[`/admin-models?inviteDraft=${ID}`]}>
                <CountingProbe />
            </MemoryRouter>,
        );
        view.unmount();
        const rendersAfterUnmount = renders;

        await act(async () => {
            resolveFetch({ draft: draftWith(), confirmation_url: '' });
        });

        expect(renders).toBe(rendersAfterUnmount);
        expect(fetchActionDraft).toHaveBeenCalledOnce();
    });

    it('does not fetch twice when rerendered with the same draft id', async () => {
        const path = `/admin-models?inviteDraft=${ID}`;
        const view = renderAt(path);
        await waitFor(() => expect(screen.getByTestId('draft-action')).toHaveTextContent('invite'));

        view.rerender(
            <MemoryRouter initialEntries={[path]}>
                <Probe />
            </MemoryRouter>,
        );
        await act(async () => {});

        expect(fetchActionDraft).toHaveBeenCalledOnce();
    });

    it('still loads the draft when StrictMode runs the mount effect twice', async () => {
        // The app mounts under <StrictMode> (main.tsx), where React runs an
        // effect, cleans it up and runs it again. A "requested" ref would make
        // the second run return early while the first response was already
        // cancelled — the draft never arrives and the surface stays silent.
        render(
            <StrictMode>
                <MemoryRouter initialEntries={[`/admin-models?inviteDraft=${ID}`]}>
                    <Probe />
                </MemoryRouter>
            </StrictMode>,
        );

        await waitFor(() => expect(screen.getByTestId('draft-action')).toHaveTextContent('invite'));
        expect(screen.getByTestId('loading')).toHaveTextContent('false');
        expect(screen.getByTestId('error')).toHaveTextContent('');
    });

    it('tolerates a concurrent completion and still removes the parameter', async () => {
        vi.mocked(completeActionDraft).mockRejectedValue(apiError(409));

        renderAt(`/admin-models?inviteDraft=${ID}`);
        await waitFor(() => expect(screen.getByTestId('draft-action')).toHaveTextContent('invite'));

        fireEvent.click(screen.getByRole('button', { name: 'Abschließen' }));
        await waitFor(() => {
            expect(screen.getByTestId('error')).toHaveTextContent('bereits abgeschlossen');
            expect(screen.getByTestId('search')).toHaveTextContent('');
        });
        expect(screen.getByTestId('draft-action')).toHaveTextContent('none');
    });

    it('hides the tolerated 409 hint as soon as a new draft link arrives', async () => {
        vi.mocked(completeActionDraft).mockRejectedValue(apiError(409));

        renderAt(`/admin-models?inviteDraft=${ID}`);
        await waitFor(() => expect(screen.getByTestId('draft-action')).toHaveTextContent('invite'));

        fireEvent.click(screen.getByRole('button', { name: 'Abschließen' }));
        await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('bereits abgeschlossen'));

        // The next confirmation link must not inherit the previous draft's
        // hint while it loads: the hint belongs to the link it consumed.
        let resolveSecond!: (value: { draft: ActionDraftDetail; confirmation_url: string }) => void;
        vi.mocked(fetchActionDraft).mockImplementation(() => new Promise(resolve => {
            resolveSecond = resolve;
        }));

        fireEvent.click(screen.getByRole('button', { name: 'Neuer Link' }));

        await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(ID2));
        expect(screen.getByTestId('loading')).toHaveTextContent('true');
        expect(screen.getByTestId('error')).toHaveTextContent('');

        await act(async () => {
            resolveSecond({ draft: draftWith('mail'), confirmation_url: '' });
        });

        expect(screen.getByTestId('draft-action')).toHaveTextContent('mail');
        expect(screen.getByTestId('error')).toHaveTextContent('');
    });

    it('rejects a malformed id without a request', () => {
        renderAt('/admin-models?inviteDraft=not-a-uuid');

        expect(screen.getByTestId('error')).toHaveTextContent('Ungültige Entwurfskennung.');
        expect(fetchActionDraft).not.toHaveBeenCalled();
    });

    it('clears the parameter on demand', () => {
        renderAt(`/admin-models?inviteDraft=${ID}&q=anna`);

        fireEvent.click(screen.getByRole('button', { name: 'Parameter entfernen' }));

        expect(screen.getByTestId('search')).toHaveTextContent('?q=anna');
    });

    it('clears the draft and the hint together with the parameter', async () => {
        vi.mocked(completeActionDraft).mockRejectedValue(apiError(500));

        renderAt(`/admin-models?inviteDraft=${ID}`);
        await waitFor(() => expect(screen.getByTestId('draft-action')).toHaveTextContent('invite'));

        fireEvent.click(screen.getByRole('button', { name: 'Abschließen' }));
        await waitFor(() => expect(screen.getByTestId('error')).toHaveTextContent('server rejected'));
        // A non-409 failure keeps both hint sources active until the link is cleared.
        expect(screen.getByTestId('draft-action')).toHaveTextContent('invite');
        expect(screen.getByTestId('search')).toHaveTextContent(`?inviteDraft=${ID}`);

        fireEvent.click(screen.getByRole('button', { name: 'Parameter entfernen' }));

        await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(''));
        expect(screen.getByTestId('draft-action')).toHaveTextContent('none');
        expect(screen.getByTestId('error')).toHaveTextContent('');
    });
});
