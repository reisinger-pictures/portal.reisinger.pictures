import { describe, expect, it } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';
import CartLoginPrompt from '../CartLoginPrompt';
import UIProvider from '../components/UIProvider';

describe('CartLoginPrompt', () => {
    it('explains the guest restriction and offers the SSO login area', () => {
        renderWithProviders(
            <MemoryRouter>
                <UIProvider>
                    <CartLoginPrompt />
                </UIProvider>
            </MemoryRouter>,
        );

        expect(screen.getByRole('main')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: 'Warenkorb' })).toBeInTheDocument();
        expect(screen.getByText('Für den Zugriff auf den Warenkorb müssen Sie sich anmelden.')).toBeInTheDocument();
        // The password login is gone: the cart offers the SSO entry only.
        expect(screen.getByRole('heading', { level: 3, name: 'Anmelden' })).toBeInTheDocument();
        expect(screen.queryByLabelText('E-Mail Adresse')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Passwort')).not.toBeInTheDocument();
    });
});
