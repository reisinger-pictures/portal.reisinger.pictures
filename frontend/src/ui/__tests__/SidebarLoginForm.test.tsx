import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import SidebarLoginForm from '../components/SidebarLoginForm';
import UIProvider from '../components/UIProvider';
import { useBrand } from '../../logic/useBrand';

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
            <UIProvider>
                <SidebarLoginForm />
            </UIProvider>
        </MemoryRouter>,
    );
}

describe('SidebarLoginForm', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({}));
    });

    it('offers only the SSO button when the effective brand feature is enabled', () => {
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({ sso_oidc: true }));
        renderForm();

        expect(screen.getByTestId('sso-login-button')).toHaveAttribute('href', '/api/auth/oidc/redirect');
        // SSO-only: there is no password form and no recovery link, not even
        // as a fallback - the password login has been removed completely.
        expect(screen.queryByLabelText('E-Mail Adresse')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Passwort vergessen?' })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Anmelden' })).not.toBeInTheDocument();
    });

    it('shows an unavailable notice while the feature is off', () => {
        renderForm();

        expect(screen.queryByTestId('sso-login-button')).not.toBeInTheDocument();
        expect(screen.getByText('Die Anmeldung ist derzeit nicht verfügbar.')).toBeInTheDocument();
        expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
    });

    it('still offers the SSO button when SSO reports an existing account', () => {
        vi.mocked(useBrand).mockReturnValue(brandWithFeatures({ sso_oidc: true }));
        renderForm(['/?sso_error=account_exists']);

        expect(screen.getByText(/existiert bereits ein Konto/, { selector: '#sidebar-sso-error' })).toBeInTheDocument();
        expect(screen.getByTestId('sso-login-button')).toBeInTheDocument();
        expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
    });

    it('shows a mapped SSO error from the callback query', () => {
        renderForm(['/?sso_error=account_exists']);

        expect(screen.getByText(/Für diese E-Mail-Adresse existiert bereits ein Konto/, { selector: '#sidebar-sso-error' })).toBeInTheDocument();
        expect(screen.getByText(/Für diese E-Mail-Adresse existiert bereits ein Konto/, { selector: '#sidebar-sso-error' })).toHaveAttribute('role', 'alert');
    });

    it('shows a mapped SSO error for an expired flow', () => {
        renderForm(['/?sso_error=invalid_state']);

        expect(screen.getByText('Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.', { selector: '#sidebar-sso-error' })).toBeInTheDocument();
        expect(screen.getByText('Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.', { selector: '#sidebar-sso-error' })).toHaveAttribute('role', 'alert');
    });

    it.each(['discovery_failed', 'token_exchange_failed'])(
        'names an unreachable identity provider (%s) instead of a generic failure',
        (code) => {
            renderForm([`/?sso_error=${code}`]);

            expect(screen.getByText(/Der Identity-Provider ist nicht erreichbar/, { selector: '#sidebar-sso-error' })).toBeInTheDocument();
            expect(screen.queryByText('SSO-Anmeldung fehlgeschlagen. Bitte erneut versuchen.')).not.toBeInTheDocument();
        },
    );

    it('announces the SSO error once as a toast, not on every re-render', () => {
        const { rerender } = renderForm(['/?sso_error=invalid_state']);

        // Inline alert in the login form and the toast in the UI provider.
        expect(screen.getAllByRole('alert')).toHaveLength(2);
        expect(screen.getAllByText('Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.')).toHaveLength(2);

        rerender(
            <MemoryRouter initialEntries={['/?sso_error=invalid_state']}>
                <UIProvider>
                    <SidebarLoginForm />
                </UIProvider>
            </MemoryRouter>,
        );

        expect(screen.getAllByText('Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.')).toHaveLength(2);
    });
});
