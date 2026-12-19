import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import SidebarLoginForm from '../components/SidebarLoginForm';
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
            <SidebarLoginForm />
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

        expect(screen.getByText(/existiert bereits ein Konto/)).toBeInTheDocument();
        expect(screen.getByTestId('sso-login-button')).toBeInTheDocument();
        expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
    });

    it('shows a mapped SSO error from the callback query', () => {
        renderForm(['/?sso_error=account_exists']);

        expect(screen.getByRole('alert')).toHaveTextContent('Für diese E-Mail-Adresse existiert bereits ein Konto.');
    });

    it('shows a mapped SSO error for an expired flow', () => {
        renderForm(['/?sso_error=invalid_state']);

        expect(screen.getByRole('alert')).toHaveTextContent('Die SSO-Anmeldung ist abgelaufen. Bitte erneut versuchen.');
    });
});
