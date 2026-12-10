import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ForgotPassword from '../ForgotPassword';
import { useAuth } from '../../logic/useAuth';

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

const GENERIC_SUCCESS = 'Wenn ein Konto mit dieser Adresse existiert, haben wir dir einen Link zum Zurücksetzen geschickt.';

function renderForm() {
    return renderWithProviders(
        <MemoryRouter>
            <ForgotPassword />
        </MemoryRouter>,
    );
}

describe('ForgotPassword', () => {
    const mockForgotPassword = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        mockForgotPassword.mockResolvedValue(GENERIC_SUCCESS);
        vi.mocked(useAuth).mockReturnValue({
            user: undefined,
            isLoading: false,
            isError: undefined,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
            mutate: vi.fn(),
            forgotPassword: mockForgotPassword,
        });
    });

    it('renders a labelled, required email field with a 44px submit target', () => {
        renderForm();

        const email = screen.getByLabelText('E-Mail Adresse');
        expect(email).toBeRequired();
        expect(email).toHaveAttribute('id', 'forgot-password-email');
        expect(email).toHaveAttribute('type', 'email');
        expect(email).toHaveClass('min-h-11');
        expect(screen.getByRole('button', { name: 'Link zum Zurücksetzen senden' })).toHaveClass('min-h-11');
    });

    it.each(['known@example.com', 'unknown@example.com'])(
        'shows the generic success text for any address (%s)',
        async (address) => {
            const user = userEvent.setup();
            renderForm();

            await user.type(screen.getByLabelText('E-Mail Adresse'), address);
            await user.click(screen.getByRole('button', { name: 'Link zum Zurücksetzen senden' }));

            await waitFor(() => {
                expect(screen.getByRole('status')).toHaveTextContent(GENERIC_SUCCESS);
            });
            expect(mockForgotPassword).toHaveBeenCalledWith(address);
        },
    );

    it('shows the generic success without keeping the form, and offers a tappable way back to the login', async () => {
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByLabelText('E-Mail Adresse'), 'someone@example.com');
        await user.click(screen.getByRole('button', { name: 'Link zum Zurücksetzen senden' }));

        await waitFor(() => {
            expect(screen.getByRole('status')).toBeVisible();
        });
        expect(screen.queryByLabelText('E-Mail Adresse')).not.toBeInTheDocument();
        const backToLogin = screen.getByRole('link', { name: 'Zum Login' });
        expect(backToLogin).toHaveAttribute('href', '/');
        expect(backToLogin).toHaveClass('min-h-11');
    });

    it('shows a validation alert wired to the field for an invalid address and does not call the API', async () => {
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByLabelText('E-Mail Adresse'), 'not-an-email');
        await user.click(screen.getByRole('button', { name: 'Link zum Zurücksetzen senden' }));

        await waitFor(() => {
            expect(screen.getByText('Ungültige E-Mail-Adresse')).toBeInTheDocument();
        });
        const email = screen.getByLabelText('E-Mail Adresse');
        expect(email).toHaveAttribute('aria-invalid', 'true');
        expect(email).toHaveAttribute('aria-describedby', 'forgot-password-email-error');
        const alert = screen.getByRole('alert');
        expect(alert).toHaveAttribute('id', 'forgot-password-email-error');
        expect(alert).toHaveTextContent('Ungültige E-Mail-Adresse');
        expect(mockForgotPassword).not.toHaveBeenCalled();
    });

    it('shows the server error as an alert when the request fails', async () => {
        mockForgotPassword.mockRejectedValue(new Error('Passwort-Reset konnte nicht angefordert werden.'));
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByLabelText('E-Mail Adresse'), 'someone@example.com');
        await user.click(screen.getByRole('button', { name: 'Link zum Zurücksetzen senden' }));

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('Passwort-Reset konnte nicht angefordert werden.');
        });
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });
});
