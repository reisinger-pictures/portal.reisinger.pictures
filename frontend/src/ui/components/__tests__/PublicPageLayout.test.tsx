import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../test-setup';
import PublicPageLayout from '../PublicPageLayout';

// VT-15: the public contract pages (join/sign, token-based, no account)
// render a reduced layout — brand header plus the <main> landmark — and
// never the internal portal chrome (sidebar, global search, navigation).
describe('PublicPageLayout (VT-15)', () => {
    it('renders children inside a single <main> with a slim brand header and no portal chrome', () => {
        const { container } = renderWithProviders(
            <PublicPageLayout>
                <p>Vertragsinhalt</p>
            </PublicPageLayout>,
        );

        const mains = container.querySelectorAll('main');
        expect(mains).toHaveLength(1);
        expect(screen.getByText('Vertragsinhalt').closest('main')).not.toBeNull();
        expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
        expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
        expect(screen.queryByRole('searchbox')).not.toBeInTheDocument();
        expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
    });
});
