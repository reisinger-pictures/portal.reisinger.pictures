import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useSWR from 'swr';
import { apiMutate } from '../../api';
import { renderWithProviders } from '../../test-setup';
import ApiTokensCard from '../components/ApiTokensCard';

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(),
}));

import { useUI } from '../components/UIContext';

const tokens = [
    {
        id: 'tok-1',
        name: 'Lightroom Plugin',
        created_at: '2026-01-15T10:00:00.000000Z',
        last_used_at: '2026-02-01T08:30:00.000000Z',
        expires_at: null,
    },
    {
        id: 'tok-2',
        name: 'Backup',
        created_at: '2025-12-01T10:00:00.000000Z',
        last_used_at: null,
        expires_at: '2027-01-01T00:00:00.000000Z',
    },
];

const errorWithStatus = (message: string, status: number): Error =>
    Object.assign(new Error(message), { status });

describe('ApiTokensCard', () => {
    const mutateMock = vi.fn();
    const confirmMock = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        mutateMock.mockReset().mockResolvedValue(undefined);
        confirmMock.mockReset().mockResolvedValue(true);

        vi.mocked(useSWR).mockReturnValue({
            data: { tokens, default_name: 'Lightroom Plugin' },
            error: undefined,
            isLoading: false,
            mutate: mutateMock,
        } as never);
        vi.mocked(useUI).mockReturnValue({
            showToast: vi.fn(),
            confirm: confirmMock,
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        });
        vi.mocked(apiMutate).mockResolvedValue({} as never);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('renders the tokens with creation date, last use and expiry', () => {
        renderWithProviders(<ApiTokensCard />);

        expect(screen.getByText('Lightroom Plugin')).toBeInTheDocument();
        expect(screen.getByText('Backup')).toBeInTheDocument();
        expect(screen.getByText('15.01.2026')).toBeInTheDocument();
        expect(screen.getByText('01.02.2026')).toBeInTheDocument();
        expect(screen.getByText('Noch nie')).toBeInTheDocument();
        expect(screen.getByText('Unbegrenzt')).toBeInTheDocument();
    });

    it('shows the empty state when no token exists', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: { tokens: [] },
            error: undefined,
            isLoading: false,
            mutate: mutateMock,
        } as never);

        renderWithProviders(<ApiTokensCard />);

        expect(screen.getByText('Noch keine API-Tokens erstellt.')).toBeInTheDocument();
        expect(screen.queryByText('Lightroom Plugin')).not.toBeInTheDocument();
    });

    it('announces the loading state on the table', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: true,
            mutate: mutateMock,
        } as never);

        renderWithProviders(<ApiTokensCard />);

        expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
        expect(screen.getByText('API-Tokens werden geladen…')).toBeInTheDocument();
        expect(document.querySelector('.loading-spinner')).toBeInTheDocument();
    });

    it('makes the scrollable token table keyboard reachable', () => {
        renderWithProviders(<ApiTokensCard />);

        expect(screen.getByRole('region', { name: 'API-Tokens-Tabelle' })).toHaveAttribute('tabindex', '0');
    });

    it('shows a load error with a retry action', async () => {
        const user = userEvent.setup();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: new Error('boom'),
            isLoading: false,
            mutate: mutateMock,
        } as never);

        renderWithProviders(<ApiTokensCard />);

        expect(screen.getByText('API-Tokens konnten nicht geladen werden.')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
        expect(mutateMock).toHaveBeenCalledTimes(1);
    });

    it('creates a token, shows the plaintext once, focuses it and copies it', async () => {
        const user = userEvent.setup();
        vi.mocked(apiMutate).mockResolvedValue({
            token: 'tok-3|super-secret',
            name: 'Mein Plugin',
            expires_at: null,
        } as never);

        renderWithProviders(<ApiTokensCard />);
        expect(screen.queryByText('tok-3|super-secret')).not.toBeInTheDocument();

        const nameInput = screen.getByRole('textbox', { name: 'Name' });
        await user.clear(nameInput);
        await user.type(nameInput, 'Mein Plugin');
        await user.click(screen.getByRole('button', { name: 'Token erstellen' }));

        expect(apiMutate).toHaveBeenCalledWith('/api/auth/tokens', 'POST', { name: 'Mein Plugin' });
        expect(await screen.findByText('tok-3|super-secret')).toBeInTheDocument();
        expect(screen.getByText(/wird nur einmal angezeigt/)).toBeInTheDocument();
        expect(mutateMock).toHaveBeenCalledTimes(1);

        const copyButton = screen.getByRole('button', { name: 'Token kopieren' });
        // Focus moves to the one-time secret heading, not the copy button:
        // moving focus onto the button would race its polite announcement.
        expect(screen.getByRole('heading', { name: 'Neuer API-Token' })).toHaveFocus();

        const liveRegion = screen.getByTestId('api-token-status');
        expect(liveRegion).toHaveAttribute('role', 'status');
        expect(liveRegion).toBeEmptyDOMElement();
        const alert = screen.getByText('Neuer API-Token').closest('[role="status"]');
        expect(alert).not.toBeNull();
        expect(alert).not.toContainElement(liveRegion);

        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        fireEvent.click(copyButton);

        expect(writeText).toHaveBeenCalledWith('tok-3|super-secret');
        expect(await screen.findByText('Token kopiert')).toBeInTheDocument();
        expect(liveRegion).toHaveTextContent('Token kopiert');

        // Dismissing unmounts the focused button: focus returns to the name input.
        fireEvent.click(screen.getByRole('button', { name: 'Verstanden, ausblenden' }));
        expect(screen.queryByText('tok-3|super-secret')).not.toBeInTheDocument();
        expect(nameInput).toHaveFocus();
    });

    it('keeps the submit button named and marks it busy while creating', async () => {
        const user = userEvent.setup();
        let resolveCreate: (value: unknown) => void = () => undefined;
        vi.mocked(apiMutate).mockImplementation(() => new Promise(resolve => {
            resolveCreate = resolve;
        }) as never);

        renderWithProviders(<ApiTokensCard />);
        await user.click(screen.getByRole('button', { name: 'Token erstellen' }));

        const submit = screen.getByRole('button', { name: 'Token erstellen' });
        expect(submit).toHaveAttribute('aria-busy', 'true');
        expect(submit).toBeDisabled();

        await act(async () => {
            resolveCreate({ token: 'tok-5|secret', name: 'Lightroom Plugin', expires_at: null });
        });
    });

    it('clears the create error as soon as the name is edited', async () => {
        const user = userEvent.setup();
        vi.mocked(apiMutate).mockRejectedValue(errorWithStatus('Der Name ist ungültig.', 422));

        renderWithProviders(<ApiTokensCard />);
        const nameInput = screen.getByRole('textbox', { name: 'Name' });
        await user.click(screen.getByRole('button', { name: 'Token erstellen' }));

        expect(await screen.findByText('Der Name ist ungültig.')).toBeInTheDocument();
        expect(nameInput).toHaveAttribute('aria-invalid', 'true');

        await user.type(nameInput, 'x');

        expect(screen.queryByText('Der Name ist ungültig.')).not.toBeInTheDocument();
        expect(nameInput).not.toHaveAttribute('aria-invalid');
    });

    it('keeps the created token visible when the list revalidation fails', async () => {
        const user = userEvent.setup();
        mutateMock.mockRejectedValue(new Error('refresh failed'));
        vi.mocked(apiMutate).mockResolvedValue({
            token: 'tok-4|secret',
            name: 'Mein Plugin',
            expires_at: null,
        } as never);

        renderWithProviders(<ApiTokensCard />);
        await user.click(screen.getByRole('button', { name: 'Token erstellen' }));

        expect(await screen.findByText('tok-4|secret')).toBeInTheDocument();
        expect(screen.queryByText('Token konnte nicht erstellt werden.')).not.toBeInTheDocument();
    });

    it('revokes a token after confirmation and refreshes the list', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ApiTokensCard />);

        const row = screen.getByText('Lightroom Plugin').closest('tr') as HTMLElement;
        await user.click(within(row).getByRole('button', { name: /widerrufen/i }));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'API-Token widerrufen?',
            confirmColor: 'error',
        }));
        expect(apiMutate).toHaveBeenCalledWith('/api/auth/tokens/tok-1', 'DELETE');
        expect(mutateMock).toHaveBeenCalledTimes(1);
        // The focused trigger was disabled and the row may unmount: focus is
        // parked on the card heading and the result is announced politely.
        expect(screen.getByRole('heading', { name: 'API-Tokens' })).toHaveFocus();
        expect(screen.getByTestId('api-token-status')).toHaveTextContent('Token "Lightroom Plugin" wurde widerrufen.');
    });

    it('keeps the revoke result when the list revalidation fails', async () => {
        const user = userEvent.setup();
        mutateMock.mockRejectedValue(new Error('refresh failed'));
        renderWithProviders(<ApiTokensCard />);

        const row = screen.getByText('Lightroom Plugin').closest('tr') as HTMLElement;
        await user.click(within(row).getByRole('button', { name: /widerrufen/i }));

        expect(apiMutate).toHaveBeenCalledWith('/api/auth/tokens/tok-1', 'DELETE');
        expect(screen.queryByText('Token konnte nicht widerrufen werden.')).not.toBeInTheDocument();
    });

    it('keeps the token when the revocation is cancelled', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        renderWithProviders(<ApiTokensCard />);

        const row = screen.getByText('Lightroom Plugin').closest('tr') as HTMLElement;
        await user.click(within(row).getByRole('button', { name: /widerrufen/i }));

        expect(apiMutate).not.toHaveBeenCalled();
    });

    it('shows the server message when creation is rejected with 422', async () => {
        const user = userEvent.setup();
        vi.mocked(apiMutate).mockRejectedValue(errorWithStatus('Der Name ist ungültig.', 422));

        renderWithProviders(<ApiTokensCard />);
        await user.click(screen.getByRole('button', { name: 'Token erstellen' }));

        expect(await screen.findByText('Der Name ist ungültig.')).toBeInTheDocument();
        // The disabled submit button dropped focus: it returns to the input.
        expect(screen.getByRole('textbox', { name: 'Name' })).toHaveFocus();
    });

    it('explains an expired session when revocation fails with 401', async () => {
        const user = userEvent.setup();
        vi.mocked(apiMutate).mockRejectedValue(errorWithStatus('Unauthenticated.', 401));

        renderWithProviders(<ApiTokensCard />);
        const row = screen.getByText('Lightroom Plugin').closest('tr') as HTMLElement;
        await user.click(within(row).getByRole('button', { name: /widerrufen/i }));

        expect(await screen.findByText('Deine Sitzung ist abgelaufen. Bitte melde dich neu an.')).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'API-Tokens' })).toHaveFocus();
    });
});
