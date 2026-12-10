import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ResetPassword from '../ResetPassword';
import { apiMutate } from '../../api';

const mockSetSearchParams = vi.fn();
let mockSearchParams = new URLSearchParams('token=abc123&email=user@example.com');

vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useNavigate: () => vi.fn(),
        useSearchParams: () => [mockSearchParams, mockSetSearchParams],
    };
});

vi.mock('../../api', () => ({
    apiMutate: vi.fn(),
    csrfHeaders: () => ({}),
}));

function renderResetPassword() {
    return renderWithProviders(
        <MemoryRouter>
            <ResetPassword />
        </MemoryRouter>,
    );
}

describe('ResetPassword', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockSearchParams = new URLSearchParams('token=abc123&email=user@example.com');
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
    });

    it('shows error when token or email is missing', () => {
        mockSearchParams = new URLSearchParams('');

        renderResetPassword();
        expect(screen.getByText('Ungültiger Link. Token oder E-Mail fehlen.')).toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('Ungültiger Link. Token oder E-Mail fehlen.');
        // The no-token entry point must not dead-end: it explains the
        // mailed-link requirement and offers both a tappable way back to the
        // login and the forgot-password page that mails a new link.
        // RT-14: consistent Sie address instead of the mixed du form.
        expect(screen.getByText(/persönlichen Link aus Ihrer E-Mail/)).toBeVisible();
        expect(screen.queryByText(/deiner E-Mail/)).not.toBeInTheDocument();
        const backToLogin = screen.getByRole('link', { name: 'Zum Login' });
        expect(backToLogin).toHaveAttribute('href', '/');
        expect(backToLogin).toHaveClass('min-h-11');
        const forgot = screen.getByRole('link', { name: /Neuen Link anfordern/ });
        expect(forgot).toHaveAttribute('href', '/passwort-vergessen');
        expect(forgot).toHaveClass('min-h-11');
    });

    it('renders password reset form with email address', () => {
        renderResetPassword();
        // RT-10: the heading names the actual action — a pure reset, not a
        // generic "Konto einrichten".
        expect(screen.getByRole('heading', { level: 1, name: 'Passwort zurücksetzen' })).toBeInTheDocument();
        expect(document.title).toContain('Passwort zurücksetzen');
        expect(screen.getByText('user@example.com')).toBeInTheDocument();
        expect(screen.getByText('Passwort speichern & Anmelden')).toBeInTheDocument();
    });

    // RT-10/RT-14: the form lives in a <main> landmark, labels are
    // programmatically associated (getByLabelText only resolves then), and
    // field errors are announced and wired via aria-describedby.
    it('associates labels and announces field errors accessibly in Sie form (RT-10)', async () => {
        const user = userEvent.setup();
        renderResetPassword();

        expect(screen.getByRole('main')).toBeInTheDocument();
        const passwordInput = screen.getByLabelText('Neues Passwort');
        const confirmInput = screen.getByLabelText('Passwort bestätigen');
        expect(passwordInput).toHaveAttribute('id', 'reset-password');
        expect(confirmInput).toHaveAttribute('id', 'reset-password-confirm');
        expect(screen.getByText(/Setzen Sie ein neues Passwort für das Konto/)).toBeInTheDocument();

        await user.type(passwordInput, 'short');
        await user.type(confirmInput, 'short');
        await user.click(screen.getByText('Passwort speichern & Anmelden'));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Das Passwort muss mindestens 8 Zeichen lang sein.');
        expect(passwordInput).toHaveAttribute('aria-invalid', 'true');
        expect(passwordInput).toHaveAttribute('aria-describedby', alert.id);
        expect(alert.id).toBe('reset-password-error');
    });

    it('shows validation error for short password', async () => {
        const user = userEvent.setup();
        const { container } = renderWithProviders(<MemoryRouter><ResetPassword /></MemoryRouter>);

        const passwordInput = container.querySelector('input[name="password"]')!;
        await user.type(passwordInput, 'short');
        await user.click(screen.getByText('Passwort speichern & Anmelden'));

        await waitFor(() => {
            expect(screen.getByText('Das Passwort muss mindestens 8 Zeichen lang sein.')).toBeInTheDocument();
        });
    });

    it('shows validation error for mismatched passwords', async () => {
        const user = userEvent.setup();
        const { container } = renderWithProviders(<MemoryRouter><ResetPassword /></MemoryRouter>);

        await user.type(container.querySelector('input[name="password"]')!, 'password123');
        await user.type(container.querySelector('input[name="passwordConfirm"]')!, 'different456');
        await user.click(screen.getByText('Passwort speichern & Anmelden'));

        await waitFor(() => {
            expect(screen.getByText('Die Passwörter stimmen nicht überein.')).toBeInTheDocument();
        });
    });

    it('calls API on submit and navigates on success', async () => {
        vi.mocked(apiMutate).mockResolvedValue(undefined);
        const user = userEvent.setup();
        const { container } = renderWithProviders(<MemoryRouter><ResetPassword /></MemoryRouter>);

        await user.type(container.querySelector('input[name="password"]')!, 'newpassword123');
        await user.type(container.querySelector('input[name="passwordConfirm"]')!, 'newpassword123');
        await user.click(screen.getByText('Passwort speichern & Anmelden'));

        await waitFor(() => {
            expect(apiMutate).toHaveBeenCalledWith('/api/auth/reset-password', 'POST', {
                email: 'user@example.com',
                token: 'abc123',
                password: 'newpassword123',
            });
        });
    });

    it('surfaces a non-OK best-effort logout without blocking the reset form', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, {status: 500})));

        renderResetPassword();

        await waitFor(() => {
            expect(screen.getByText('Session konnte nicht zurückgesetzt werden.')).toBeInTheDocument();
        });
        expect(screen.getByRole('button', {name: 'Passwort speichern & Anmelden'})).toBeEnabled();
    });

    // KZ-03: a guest arriving from the mailed link has no session, so the
    // mount logout answers 401. That is the target state ("already logged
    // out"), not an error — the guest must see a calm reset form, and the
    // logout POST itself must carry an empty JSON body (no 415).
    it('treats a 401 mount logout as already-logged-out without an error banner (KZ-03)', async () => {
        const fetchMock = vi.fn().mockResolvedValue(new Response(null, {status: 401}));
        vi.stubGlobal('fetch', fetchMock);

        renderResetPassword();

        await waitFor(() => {
            expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({
                method: 'POST',
                body: '{}',
                headers: expect.objectContaining({'Content-Type': 'application/json'}),
            }));
        });
        expect(screen.queryByText('Session konnte nicht zurückgesetzt werden.')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Passwort speichern & Anmelden'})).toBeEnabled();
    });
});
