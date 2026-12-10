import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import ProductModal from '../ProductModal';

describe('ProductModal', () => {
    it('keeps the entered product data open when saving rejects', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onSave = vi.fn().mockRejectedValue(new Error('Speichern fehlgeschlagen'));

        renderWithProviders(
            <ProductModal isOpen onClose={onClose} onSave={onSave} />,
        );

        // PR-09: fields are found by their associated labels, not by name attr.
        const nameInput = screen.getByLabelText('Titel / Name');
        await user.type(nameInput, 'Hochzeitsreportage');
        await user.type(screen.getByLabelText(/Standard-Wert/), '12,50');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled());

        expect(onClose).not.toHaveBeenCalled();
        expect(nameInput).toHaveValue('Hochzeitsreportage');
        expect(screen.getByText('Neuen Eintrag anlegen')).toBeInTheDocument();
    });

    // PR-11 regression: payload assertions per unit. Without these, dropping
    // the *100 (or the parse) at price 0 would stay green.
    it('sends a German euro amount as whole cents', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);
        renderWithProviders(<ProductModal isOpen onClose={vi.fn()} onSave={onSave} />);

        await user.type(screen.getByLabelText('Titel / Name'), 'Reportage');
        expect(screen.getByLabelText('Standard-Wert (brutto)')).toBeInTheDocument();
        expect(screen.getByText('Betrag in € (brutto)')).toBeInTheDocument();
        await user.type(screen.getByLabelText('Standard-Wert (brutto)'), '1.234,56');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Reportage',
            type: 'item',
            price: 123456,
        }));
    });

    it('sends a percentage as hundredths and blocks values above 100', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);
        const { unmount } = renderWithProviders(<ProductModal isOpen onClose={vi.fn()} onSave={onSave} />);

        await user.type(screen.getByLabelText('Titel / Name'), 'Aktionsrabatt');
        await user.selectOptions(screen.getByLabelText('Typ'), 'discount_percent');
        expect(screen.getByLabelText('Rabatt in Prozent')).toBeInTheDocument();
        await user.type(screen.getByLabelText('Rabatt in Prozent'), '12,50');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
            type: 'discount_percent',
            price: 1250,
        }));
        unmount();

        onSave.mockClear();
        renderWithProviders(<ProductModal isOpen onClose={vi.fn()} onSave={onSave} />);
        await user.type(screen.getByLabelText('Titel / Name'), 'Zu viel');
        await user.selectOptions(screen.getByLabelText('Typ'), 'discount_percent');
        await user.type(screen.getByLabelText('Rabatt in Prozent'), '150');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(screen.getByText('Prozent darf maximal 100 sein')).toBeInTheDocument());
        expect(onSave).not.toHaveBeenCalled();
    });

    // PR-05: an empty/invalid price shows its error instead of silently saving.
    it('shows the price error when no valid value is entered', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);
        renderWithProviders(<ProductModal isOpen onClose={vi.fn()} onSave={onSave} />);

        await user.type(screen.getByLabelText('Titel / Name'), 'Ohne Preis');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(screen.getByText(/gültigen Wert eingeben/)).toBeInTheDocument());
        expect(onSave).not.toHaveBeenCalled();
    });
});
