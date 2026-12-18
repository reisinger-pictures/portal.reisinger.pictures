import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import SidebarLoginForm from '../components/SidebarLoginForm';
import { useAuth } from '../../logic/useAuth';
import { useBrand } from '../../logic/useBrand';

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/useBrand', () => ({
    useBrand: vi.fn(),
}));

function brandWithFeatures(features: Record<string, boolean>) {
    return {
        brand: 'rp',
        config: null,
        logoSrc: '/brands/rp/android-chrome-192x192.png',
        svgUrl: '/brands/rp/safari-pinned-tab.svg',
        portalName: 'Reisinger Foto Portal',
        impressumUrl: null,
        features,
        theme: { light: 'rp-light', dark: 'rp-dark' },
        primaryColor: '#1E5631',
        secondaryColor: '#A4B494',
    };
}

function renderForm(initialEntries: string[] = ['/']) {
    return renderWithProviders(
        <MemoryRouter initialEntries={initialEntries}>
            <SidebarLoginForm />
        </MemoryRouter>,
    );
}

describe('SidebarLoginForm', () => {
    const mockLogin = vi.fn();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({}));
        vi.mocked(useAuth).mockReturnValue({
            user: undefined,
            isLoading: false,
            isError: undefined,
            login: mockLogin,
            register: vi.fn(),
            logout: vi.fn(),
            mutate: vi.fn(),
            forgotPassword: vi.fn(),
        });
    });

    it('renders login form with programmatically labelled email and password fields', () => {
        renderForm();
        const email = screen.getByLabelText('E-Mail Adresse');
        const password = screen.getByLabelText('Passwort');
        expect(email).toHaveAttribute('placeholder', 'E-Mail Adresse');
        expect(password).toHaveAttribute('placeholder', 'Passwort');
        expect(email).toHaveAttribute('id', 'sidebar-login-email');
        expect(password).toHaveAttribute('id', 'sidebar-login-password');
        expect(screen.getByRole('button', { name: 'Anmelden' })).toBeInTheDocument();
    });

    it('marks email and password as required', () => {
        renderForm();
        expect(screen.getByLabelText('E-Mail Adresse')).toBeRequired();
        expect(screen.getByLabelText('Passwort')).toBeRequired();
    });

    it('shows validation error for empty email', async () => {
        const user = userEvent.setup();
        renderForm();

        await user.click(screen.getByRole('button', { name: 'Anmelden' }));

        await waitFor(() => {
            expect(screen.getByText('Ungültige E-Mail-Adresse')).toBeInTheDocument();
        });
        const email = screen.getByLabelText('E-Mail Adresse');
        expect(email).toHaveAttribute('aria-invalid', 'true');
        expect(email).toHaveAttribute('aria-describedby', 'sidebar-login-email-error');
        const emailAlert = screen.getByText('Ungültige E-Mail-Adresse');
        expect(emailAlert).toHaveAttribute('id', 'sidebar-login-email-error');
        expect(emailAlert).toHaveAttribute('role', 'alert');
        expect(mockLogin).not.toHaveBeenCalled();
    });

    it('shows validation error for empty password', async () => {
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByPlaceholderText('E-Mail Adresse'), 'test@example.com');
        await user.click(screen.getByRole('button', { name: 'Anmelden' }));

        await waitFor(() => {
            expect(screen.getByPlaceholderText('Passwort')).toHaveClass('input-error');
        });
        const password = screen.getByLabelText('Passwort');
        expect(password).toHaveAttribute('aria-invalid', 'true');
        expect(password).toHaveAttribute('aria-describedby', 'sidebar-login-password-error');
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Passwort erforderlich');
        expect(alert).toBeVisible();
        expect(mockLogin).not.toHaveBeenCalled();
    });

    it('calls login API on submit with valid data', async () => {
        mockLogin.mockResolvedValue(undefined);
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByPlaceholderText('E-Mail Adresse'), 'test@example.com');
        await user.type(screen.getByPlaceholderText('Passwort'), 'secret123');
        await user.click(screen.getByRole('button', { name: 'Anmelden' }));

        await waitFor(() => {
            expect(mockLogin).toHaveBeenCalledWith('test@example.com', 'secret123');
        });
    });

    it('shows loading state during submission', async () => {
        mockLogin.mockImplementation(() => new Promise(() => {}));
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByPlaceholderText('E-Mail Adresse'), 'test@example.com');
        await user.type(screen.getByPlaceholderText('Passwort'), 'secret123');
        const submitButton = screen.getByRole('button', { name: 'Anmelden' });
        await user.click(submitButton);

        await waitFor(() => {
            expect(submitButton).toBeDisabled();
        });
    });

    it('shows the backend error message on failed login as a visible alert, not collapsed to a generic text', async () => {
        mockLogin.mockRejectedValue(new Error('Ungültige Zugangsdaten.'));
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByPlaceholderText('E-Mail Adresse'), 'test@example.com');
        await user.type(screen.getByPlaceholderText('Passwort'), 'secret123');
        await user.click(screen.getByRole('button', { name: 'Anmelden' }));

        await waitFor(() => {
            expect(screen.getByText('Ungültige Zugangsdaten.')).toBeInTheDocument();
        });
        const alert = screen.getByRole('alert');
        expect(alert).toHaveTextContent('Ungültige Zugangsdaten.');
        expect(alert).toBeVisible();
        expect(screen.queryByText('Login fehlgeschlagen.')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Passwort')).toHaveAttribute('aria-describedby', 'sidebar-login-auth-error');
    });

    it('shows a distinct backend message for an account registered on another portal', async () => {
        mockLogin.mockRejectedValue(new Error('Dieser Account ist für ein anderes Portal registriert.'));
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByPlaceholderText('E-Mail Adresse'), 'test@example.com');
        await user.type(screen.getByPlaceholderText('Passwort'), 'secret123');
        await user.click(screen.getByRole('button', { name: 'Anmelden' }));

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('Dieser Account ist für ein anderes Portal registriert.');
        });
        expect(screen.queryByText('Ungültige Zugangsdaten.')).not.toBeInTheDocument();
        expect(screen.queryByText('Login fehlgeschlagen.')).not.toBeInTheDocument();
    });

    it('shows a tappable Passwort vergessen link below the password field', () => {
        renderForm();

        const link = screen.getByRole('link', { name: 'Passwort vergessen?' });
        expect(link).toHaveAttribute('href', '/passwort-vergessen');
        expect(link).toBeVisible();
        // 44px tap target on mobile (min-h-11 = 2.75rem).
        expect(link).toHaveClass('min-h-11');
        // Requested placement: under the password input, not in the label row.
        expect(screen.getByLabelText('Passwort').compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('shows the server lockout message with the remaining minutes on a 423', async () => {
        // The 423 body comes from the backend (login lockout); the form only
        // renders it — there is no client-side lockout counter.
        mockLogin.mockRejectedValue(new Error('Zu viele fehlgeschlagene Anmeldeversuche. Bitte in 12 Minuten erneut versuchen.'));
        const user = userEvent.setup();
        renderForm();

        await user.type(screen.getByPlaceholderText('E-Mail Adresse'), 'test@example.com');
        await user.type(screen.getByPlaceholderText('Passwort'), 'secret123');
        await user.click(screen.getByRole('button', { name: 'Anmelden' }));

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('Zu viele fehlgeschlagene Anmeldeversuche. Bitte in 12 Minuten erneut versuchen.');
        });
        expect(screen.getByRole('alert')).toBeVisible();
    });

    it('offers only the SSO button when the effective brand feature is enabled', () => {
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({ sso_oidc: true }));
        renderForm();

        expect(screen.getByTestId('sso-login-button')).toHaveAttribute('href', '/api/auth/oidc/redirect');
        // SSO-only: the password form and its recovery link are gone.
        expect(screen.queryByLabelText('E-Mail Adresse')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Passwort vergessen?' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Anmelden' })).not.toBeInTheDocument();
    });

    it('hides the SSO button while the feature is off', () => {
        renderForm();

        expect(screen.queryByTestId('sso-login-button')).not.toBeInTheDocument();
        // Rollback path: OIDC_ENABLED=false must bring the password form back.
        expect(screen.getByLabelText('E-Mail Adresse')).toBeInTheDocument();
    });

    it('offers the password form when SSO reports an existing account', () => {
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({ sso_oidc: true }));
        renderForm(['/?sso_error=account_exists']);

        // Existing accounts must authenticate once before linking the identity.
        expect(screen.getByText(/existiert bereits ein Konto/)).toBeInTheDocument();
        expect(screen.getByTestId('sso-login-button')).toBeInTheDocument();
        expect(screen.getByLabelText('E-Mail Adresse')).toBeInTheDocument();
        expect(screen.getByLabelText('Passwort')).toBeInTheDocument();
    });

    it('offers the password form when the IdP is unavailable', () => {
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({ sso_oidc: true }));
        renderForm(['/?sso_error=sso_disabled']);

        expect(screen.getByTestId('sso-login-button')).toBeInTheDocument();
        expect(screen.getByLabelText('Passwort')).toBeInTheDocument();
    });

    it('shows the mapped SSO error from the callback query', () => {
        renderWithProviders(
            <MemoryRouter initialEntries={['/?sso_error=account_exists']}>
                <SidebarLoginForm />
            </MemoryRouter>,
        );

        expect(screen.getByRole('alert')).toHaveTextContent('Für diese E-Mail-Adresse existiert bereits ein Konto.');
    });
});
