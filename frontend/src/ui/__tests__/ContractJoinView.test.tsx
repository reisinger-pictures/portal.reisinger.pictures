import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import ContractJoinView from '../ContractJoinView';
import { fetchJoinContract, submitJoin, type JoinContractResponse, type JoinResult } from '../../logic/useContractJoin';

const routerState = vi.hoisted(() => ({
    token: 'join-token-1',
    navigate: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
    useParams: () => ({ token: routerState.token }),
    useNavigate: () => routerState.navigate,
}));

vi.mock('../../logic/useContractJoin', () => ({
    fetchJoinContract: vi.fn(),
    submitJoin: vi.fn(),
}));

vi.mock('../components/PublicPageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div data-testid="page-layout">{children}</div>,
}));

vi.mock('../components/ErrorMessage', () => ({
    default: ({ message }: { message: string }) => <div data-testid="error-message">{message}</div>,
}));

const firstContract: JoinContractResponse = {
    contract_id: 'contract-1',
    status: 'open',
    available_roles: ['Model', 'Fotograf'],
    allow_multiple_roles: false,
    terms_html: '<p>Erster Vertrag</p>',
};

const secondContract: JoinContractResponse = {
    contract_id: 'contract-2',
    status: 'open',
    available_roles: ['Model', 'Fotograf'],
    allow_multiple_roles: false,
    terms_html: '<p>Zweiter Vertrag</p>',
};

function createDeferred<T>() {
    let resolve!: (value: T | PromiseLike<T>) => void;
    const promise = new Promise<T>((resolvePromise) => {
        resolve = resolvePromise;
    });
    return { promise, resolve };
}

describe('ContractJoinView token state', () => {
    beforeEach(() => {
        routerState.token = 'join-token-1';
        vi.mocked(fetchJoinContract).mockReset();
        vi.mocked(submitJoin).mockReset();
        routerState.navigate.mockReset();
    });

    it('resets identity, role selection, consent, error and data state when a reusable join token changes', async () => {
        const secondTokenFetch = createDeferred<JoinContractResponse>();
        vi.mocked(fetchJoinContract).mockImplementation((token) => {
            return token === 'join-token-1'
                ? Promise.resolve(firstContract)
                : secondTokenFetch.promise;
        });
        vi.mocked(submitJoin).mockRejectedValueOnce(new Error('Token 1 join failed'));

        const { rerender } = renderWithProviders(<ContractJoinView />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Model' })).toBeInTheDocument());

        fireEvent.change(screen.getByPlaceholderText('z.B. Maria Muster'), { target: { value: 'First User' } });
        fireEvent.change(screen.getByPlaceholderText('maria@beispiel.de'), { target: { value: 'first@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Model' }));
        expect(screen.getByRole('button', { name: 'Model' })).toHaveAttribute('aria-pressed', 'true');
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'Vertrag ansehen und unterschreiben' }));

        await waitFor(() => expect(screen.getByText('Token 1 join failed')).toBeInTheDocument());
        expect(submitJoin).toHaveBeenCalledWith('join-token-1', 'First User', 'first@example.com', ['Model']);

        routerState.token = 'join-token-2';
        rerender(<ContractJoinView />);

        expect(screen.queryByText('Token 1 join failed')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Model' })).not.toBeInTheDocument();
        expect(screen.getByTestId('page-layout').querySelector('.loading-spinner.loading-lg')).toBeInTheDocument();

        act(() => { secondTokenFetch.resolve(secondContract); });
        await waitFor(() => expect(screen.getByRole('button', { name: 'Fotograf' })).toBeInTheDocument());

        expect(screen.getByPlaceholderText('z.B. Maria Muster')).toHaveValue('');
        expect(screen.getByPlaceholderText('maria@beispiel.de')).toHaveValue('');
        expect(screen.getByRole('checkbox')).not.toBeChecked();
        expect(screen.getByRole('button', { name: 'Model' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', { name: 'Fotograf' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('button', { name: 'Vertrag ansehen und unterschreiben' })).toBeDisabled();
        expect(screen.queryByText('Token 1 join failed')).not.toBeInTheDocument();
    });

    it('ignores a join result that resolves after the route token changed', async () => {
        const submission = createDeferred<JoinResult>();
        vi.mocked(fetchJoinContract).mockImplementation((token) => {
            return Promise.resolve(token === 'join-token-1' ? firstContract : secondContract);
        });
        vi.mocked(submitJoin).mockReturnValue(submission.promise);

        const { rerender } = renderWithProviders(<ContractJoinView />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Model' })).toBeInTheDocument());

        fireEvent.change(screen.getByPlaceholderText('z.B. Maria Muster'), { target: { value: 'First User' } });
        fireEvent.change(screen.getByPlaceholderText('maria@beispiel.de'), { target: { value: 'first@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Model' }));
        fireEvent.click(screen.getByRole('checkbox'));
        fireEvent.click(screen.getByRole('button', { name: 'Vertrag ansehen und unterschreiben' }));
        expect(submitJoin).toHaveBeenCalledOnce();

        routerState.token = 'join-token-2';
        rerender(<ContractJoinView />);
        await waitFor(() => expect(screen.getByRole('button', { name: 'Fotograf' })).toBeInTheDocument());

        await act(async () => {
            submission.resolve({ personal_token: 'old-personal-token', name: 'First User', roles: ['Model'] });
            await submission.promise;
        });

        expect(routerState.navigate).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'Fotograf' })).toBeInTheDocument();
    });

    // VT-08: labels are programmatically linked (getByLabel works, a label
    // click focuses the field); VT-05: role/submit are 44px targets.
    it('links labels to inputs and gives public controls 44px targets (VT-05/VT-08)', async () => {
        vi.mocked(fetchJoinContract).mockResolvedValue(firstContract);

        renderWithProviders(<ContractJoinView />);

        const nameInput = await screen.findByLabelText('Dein Name');
        expect(nameInput).toHaveAttribute('id', 'contract-join-name');
        expect(screen.getByLabelText('Deine E-Mail')).toHaveAttribute('id', 'contract-join-email');
        expect(screen.getByPlaceholderText('z.B. Maria Muster')).toBe(nameInput);

        // jsdom does not implement label-click focusing; the htmlFor/id pair
        // (plus getByLabelText above) is the programmatic association.
        expect(screen.getByText('Dein Name').closest('label')).toHaveAttribute('for', 'contract-join-name');

        const roleButton = screen.getByRole('button', {name: 'Model'});
        expect(roleButton).toHaveClass('min-h-11');
        expect(roleButton).not.toHaveClass('btn-sm');
        expect(screen.getByRole('button', {name: 'Vertrag ansehen und unterschreiben'})).toHaveClass('min-h-11');

        // VT-11: the join button must not promise confidentiality the flow
        // does not have — clicking it only navigates to the sign page.
        expect(screen.queryByText(/Vertraulich/)).not.toBeInTheDocument();
    });

    // VT-07: an expired/unknown token must explain the next step and offer
    // retry + home instead of a bare backend error line.
    it('classifies an expired token and offers retry and home (VT-07)', async () => {
        const expired = Object.assign(new Error('Link abgelaufen'), { status: 410 });
        vi.mocked(fetchJoinContract).mockRejectedValue(expired);

        renderWithProviders(<ContractJoinView />);

        const hint = await screen.findByTestId('contract-token-load-hint');
        expect(hint).toHaveTextContent(/abgelaufen.*neuen Link anfordern|abgelaufen.*neuen Link/i);
        expect(screen.getByText('Link abgelaufen')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Zur Startseite' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Vertrag ansehen und unterschreiben' })).not.toBeInTheDocument();
    });

    // VT-01: the backend requires a non-empty role selection from
    // `available_roles`, so a contract without roles can never be joined.
    // The public flow must explain that instead of a dead submit button.
    it('shows an explanatory state without a dead submit when no roles are offered', async () => {
        vi.mocked(fetchJoinContract).mockResolvedValue({
            ...firstContract,
            available_roles: [],
        });

        renderWithProviders(<ContractJoinView />);

        expect(await screen.findByText(
            'Diesem Vertrag sind noch keine Rollen zugeordnet. Bitte wende dich an den Anbieter.',
        )).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent(
            'Diesem Vertrag sind noch keine Rollen zugeordnet. Bitte wende dich an den Anbieter.',
        );
        // No misleading role hint and no permanently disabled primary action.
        expect(screen.queryByText('Bitte wähle eine Rolle')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Vertrag ansehen und unterschreiben' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Model' })).not.toBeInTheDocument();
        expect(submitJoin).not.toHaveBeenCalled();

        // Contact/exit path: back to the start page (provider contact there).
        fireEvent.click(screen.getByRole('button', { name: 'Zur Startseite' }));
        expect(routerState.navigate).toHaveBeenCalledWith('/');
        expect(submitJoin).not.toHaveBeenCalled();
    });
});
