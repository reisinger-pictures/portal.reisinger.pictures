import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useSWR from 'swr';
import { renderWithProviders } from '../../../../test-setup';
import CustomerModal from '../CustomerModal';
import type { Customer } from '../../../../api';

vi.mock('swr', () => ({ default: vi.fn() }));

const customer: Customer = {
    id: 'customer-anna',
    name: 'Anna Müller',
    birthdate: '1995-05-15',
};

describe('CustomerModal birthdate presentation', () => {
    beforeEach(() => {
        vi.mocked(useSWR).mockReturnValue({
            data: [],
            error: undefined,
            isValidating: false,
            mutate: vi.fn(),
        } as never);
    });

    it('shows the stored ISO date as German text and submits ISO', async () => {
        const user = userEvent.setup();
        const saved: Array<Partial<Customer>> = [];
        const onSave = vi.fn(async (data: Partial<Customer>) => { saved.push(data); });

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={onSave} editingCustomer={customer} />,
        );

        const birthdateInput = screen.getByLabelText('Geburtsdatum');
        expect(birthdateInput).toHaveAttribute('type', 'text');
        expect(birthdateInput).toHaveValue('15.05.1995');

        await user.clear(birthdateInput);
        await user.type(birthdateInput, '01.01.1990');
        expect(birthdateInput).toHaveValue('01.01.1990');

        await user.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(saved[0]?.birthdate).toBe('1990-01-01');
    });

    // KV-15: a future/under-16 birthdate is rejected at the field with a
    // German message instead of reaching the server as a 422.
    it('rejects a future birthdate locally before saving', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn(async () => {});

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={onSave} editingCustomer={customer} />,
        );

        const birthdateInput = screen.getByLabelText('Geburtsdatum');
        await user.clear(birthdateInput);
        await user.type(birthdateInput, '01.01.2099');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(await screen.findByText(/mindestens 16 Jahre alt/)).toBeInTheDocument();
        expect(onSave).not.toHaveBeenCalled();
    });

    it('restores the persisted date when the same customer dialog is reopened', async () => {
        const user = userEvent.setup();
        const saved: Array<Partial<Customer>> = [];
        const onSave = vi.fn(async (data: Partial<Customer>) => { saved.push(data); });
        const modal = (isOpen: boolean) => (
            <CustomerModal isOpen={isOpen} onClose={vi.fn()} onSave={onSave} editingCustomer={customer} />
        );

        const { rerender } = renderWithProviders(modal(true));
        const birthdateInput = screen.getByLabelText('Geburtsdatum');
        await user.clear(birthdateInput);
        await user.type(birthdateInput, '01.01.2099');
        expect(birthdateInput).toHaveValue('01.01.2099');

        rerender(modal(false));
        rerender(modal(true));

        expect(screen.getByLabelText('Geburtsdatum')).toHaveValue('15.05.1995');
        expect(onSave).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(saved[0]?.birthdate).toBe('1995-05-15');
    });

    it('rejects an impossible German date locally with a German message', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn(async (_data: Partial<Customer>) => {});

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={onSave} />,
        );

        await user.type(screen.getByLabelText('Name / Ansprechpartner'), 'Anna');
        await user.type(screen.getByLabelText('Geburtsdatum'), '31.02.1995');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(await screen.findByText('Bitte ein gültiges Geburtsdatum im Format TT.MM.JJJJ eingeben.')).toBeInTheDocument();
        expect(onSave).not.toHaveBeenCalled();
    });
});
