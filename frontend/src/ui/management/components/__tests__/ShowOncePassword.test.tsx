import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../../../../test-setup';
import ShowOncePassword from '../ShowOncePassword';

afterEach(() => {
    vi.unstubAllGlobals();
});

describe('ShowOncePassword', () => {
    it('copies the password and confirms success', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });

        renderWithProviders(
            <ShowOncePassword password="abc123def456ghi7" notice="Speichere das Passwort sofort." onDismiss={vi.fn()} />,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Passwort kopieren' }));

        expect(writeText).toHaveBeenCalledWith('abc123def456ghi7');
        expect(await screen.findByText('Passwort kopiert')).toBeInTheDocument();
    });

    it('explains how to copy manually when clipboard access fails', async () => {
        vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Permission denied')) } });

        renderWithProviders(
            <ShowOncePassword password="abc123def456ghi7" notice="Speichere das Passwort sofort." onDismiss={vi.fn()} />,
        );

        fireEvent.click(screen.getByRole('button', { name: 'Passwort kopieren' }));

        expect(await screen.findByText('Kopieren nicht möglich. Bitte markiere das Passwort und kopiere es manuell.')).toBeInTheDocument();
    });
});
