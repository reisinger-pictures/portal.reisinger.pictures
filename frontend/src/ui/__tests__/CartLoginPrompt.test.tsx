import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';
import CartLoginPrompt from '../CartLoginPrompt';

vi.mock('../../logic/useAuth', () => ({
    useAuth: () => ({
        login: vi.fn(),
    }),
}));

describe('CartLoginPrompt', () => {
    it('explains the guest restriction and provides the existing login form', () => {
        renderWithProviders(
            <MemoryRouter>
                <CartLoginPrompt />
            </MemoryRouter>,
        );

        expect(screen.getByRole('main')).toBeInTheDocument();
        expect(screen.getByRole('heading', { level: 1, name: 'Warenkorb' })).toBeInTheDocument();
        expect(screen.getByText('Für den Zugriff auf den Warenkorb müssen Sie sich anmelden.')).toBeInTheDocument();
        expect(screen.getByLabelText('E-Mail Adresse')).toBeInTheDocument();
        expect(screen.getByLabelText('Passwort')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Anmelden' })).toBeInTheDocument();
    });
});
