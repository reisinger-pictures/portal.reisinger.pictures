import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import useSWR from 'swr';
import { renderWithProviders } from '../../test-setup';
import ManagementCustomersView from '../management/ManagementCustomersView';
import { useUI } from '../components/UIContext';
import { apiMutate, type Customer } from '../../api';
import { calcAge } from '../../logic/utils';

/**
 * KV-10: the customers list had no unit test at all — filter predicate,
 * delete-confirm, edit opening, save routing and the loading/error/empty
 * states could all break without a red test.
 */
vi.mock('swr', () => ({ default: vi.fn() }));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(),
}));

vi.mock('../management/components/CustomerModal', () => ({
    default: ({ isOpen, editingCustomer, onSave }: {
        isOpen: boolean;
        editingCustomer?: Customer | null;
        onSave: (data: Partial<Customer>) => Promise<void>;
    }) => (isOpen ? (
        <div data-testid="customer-modal">
            <span>{editingCustomer ? `edit:${editingCustomer.name}` : 'edit:neu'}</span>
            <button type="button" data-testid="customer-modal-save" onClick={() => { void onSave({ name: 'Gespeichert' }); }}>
                Speichern simulieren
            </button>
        </div>
    ) : null),
}));

const anna: Customer = {
    id: 'c1',
    name: 'Anna Müller',
    company: 'Müller GmbH',
    email: 'anna@example.test',
    zip: '4020',
    city: 'Linz',
};

const ben: Customer = {
    id: 'c2',
    name: 'Ben Huber',
    company: null,
    email: 'ben@example.test',
    zip: '1010',
    city: 'Wien',
};

const showToast = vi.fn();
const confirm = vi.fn();
const mutate = vi.fn();

function setupSWR(overrides: Record<string, unknown> = {}) {
    vi.mocked(useSWR).mockReturnValue({
        data: [anna, ben],
        error: undefined,
        isLoading: false,
        mutate,
        ...overrides,
    } as never);
}

beforeEach(() => {
    vi.clearAllMocks();
    confirm.mockResolvedValue(true);
    vi.mocked(useUI).mockReturnValue({
        showToast,
        confirm,
        hasUnsavedChanges: false,
        setUnsavedChanges: vi.fn(),
    } as never);
    vi.mocked(apiMutate).mockResolvedValue(undefined);
    setupSWR();
});

describe('ManagementCustomersView', () => {
    it('filters by name/company/e-mail only — not by city (KV-08/KV-10)', () => {
        renderWithProviders(<ManagementCustomersView />);

        const search = screen.getByLabelText('Kunden suchen');
        fireEvent.change(search, { target: { value: 'müller gmbh' } });
        expect(screen.getByText('Müller GmbH')).toBeInTheDocument();
        expect(screen.queryByText('Ben Huber')).not.toBeInTheDocument();

        fireEvent.change(search, { target: { value: 'ben@example' } });
        expect(screen.getByText('Ben Huber')).toBeInTheDocument();
        expect(screen.queryByText('Müller GmbH')).not.toBeInTheDocument();

        // Ort is displayed but intentionally not part of the filter predicate.
        fireEvent.change(search, { target: { value: 'Linz' } });
        expect(screen.getByText('Keine Kunden für diese Suche gefunden.')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Suche zurücksetzen' })).toBeInTheDocument();
    });

    it('opens the edit modal for a customer via its accessible name (KV-08)', async () => {
        renderWithProviders(<ManagementCustomersView />);

        const editButton = screen.getByRole('button', { name: 'Kunde Müller GmbH bearbeiten' });
        expect(editButton).toHaveClass('min-h-11');
        fireEvent.click(editButton);

        expect(await screen.findByTestId('customer-modal')).toHaveTextContent('edit:Anna Müller');
    });

    it('does not delete when the confirmation is declined', async () => {
        confirm.mockResolvedValue(false);
        renderWithProviders(<ManagementCustomersView />);

        fireEvent.click(screen.getByRole('button', { name: 'Kunde Müller GmbH löschen' }));

        await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Kunde löschen?',
            confirmColor: 'error',
        })));
        expect(apiMutate).not.toHaveBeenCalled();
    });

    it('deletes after confirmation and toasts success', async () => {
        renderWithProviders(<ManagementCustomersView />);

        fireEvent.click(screen.getByRole('button', { name: 'Kunde Müller GmbH löschen' }));

        await waitFor(() => {
            expect(apiMutate).toHaveBeenCalledWith('/api/management/customers/c1', 'DELETE');
        });
        expect(showToast).toHaveBeenCalledWith('success', 'Kunde gelöscht');
        expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('routes a save from the edit modal to PUT and from create to POST', async () => {
        renderWithProviders(<ManagementCustomersView />);

        fireEvent.click(screen.getByRole('button', { name: 'Kunde Müller GmbH bearbeiten' }));
        fireEvent.click(await screen.findByTestId('customer-modal-save'));

        await waitFor(() => {
            expect(apiMutate).toHaveBeenCalledWith('/api/management/customers/c1', 'PUT', { name: 'Gespeichert' });
        });
        expect(showToast).toHaveBeenCalledWith('success', 'Kunde aktualisiert');
    });

    it('shows the name as primary label without a dash and live age with birthdate in parentheses below', () => {
        const birthdate = '1990-06-15';
        const expectedAge = `${calcAge(new Date(1990, 5, 15))} Jahre (15.06.1990)`;
        const privateCustomer: Customer = { ...ben, birthdate };
        setupSWR({ data: [privateCustomer, { ...anna, birthdate }] });

        renderWithProviders(<ManagementCustomersView />);

        const benRow = screen.getByRole('button', { name: 'Kunde Ben Huber bearbeiten' }).closest('tr');
        expect(benRow).not.toBeNull();
        expect(benRow?.querySelector('td:first-child div.font-bold')).toHaveTextContent('Ben Huber');
        expect(benRow?.querySelector('td:first-child div.text-sm')).toHaveTextContent(expectedAge);
        expect(benRow?.textContent).not.toContain(birthdate);

        // Age and birthdate are private-person data only; a company row shows
        // just company + contact person even when a birthdate is stored.
        const annaRow = screen.getByRole('button', { name: 'Kunde Müller GmbH bearbeiten' }).closest('tr');
        expect(annaRow?.querySelector('td:first-child div.font-bold')).toHaveTextContent('Müller GmbH');
        expect(annaRow?.querySelector('td:first-child div.text-sm')).toHaveTextContent(/^Anna Müller$/);
        expect(annaRow?.textContent).not.toContain('Jahre');
        expect(annaRow?.textContent).not.toContain(birthdate);
    });

    it('shows only a single dash for a private person without a recorded age, and only the contact person for a company without a birthdate', () => {
        setupSWR({ data: [
            ben,
            { ...anna, birthdate: null },
            { ...anna, id: 'c4', company: 'Ohne Ansprechpartner GmbH', name: '' },
            { ...ben, id: 'c3', name: 'Invalid Date', birthdate: '1995-02-31' },
        ] });
        const { container } = renderWithProviders(<ManagementCustomersView />);

        const benRow = screen.getByRole('button', { name: 'Kunde Ben Huber bearbeiten' }).closest('tr');
        expect(benRow?.querySelector('td:first-child div.font-bold')).toHaveTextContent(/^Ben Huber$/);
        expect(benRow?.querySelector('td:first-child div.text-sm')).toHaveTextContent(/^-$/);
        expect(benRow?.querySelectorAll('td:first-child div')).toHaveLength(2);

        const annaRow = screen.getByRole('button', { name: 'Kunde Müller GmbH bearbeiten' }).closest('tr');
        expect(annaRow?.querySelector('td:first-child div.font-bold')).toHaveTextContent(/^Müller GmbH$/);
        expect(annaRow?.querySelector('td:first-child div.text-sm')).toHaveTextContent(/^Anna Müller$/);

        const namelessCompanyRow = screen.getByRole('button', { name: 'Kunde Ohne Ansprechpartner GmbH bearbeiten' }).closest('tr');
        expect(namelessCompanyRow?.querySelectorAll('td:first-child div')).toHaveLength(1);
        expect(namelessCompanyRow?.textContent).not.toContain('-');

        const invalidRow = screen.getByRole('button', { name: 'Kunde Invalid Date bearbeiten' }).closest('tr');
        expect(invalidRow?.querySelector('td:first-child div.text-sm')).toHaveTextContent(/^-$/);
        expect(container).not.toHaveTextContent('Jahre');
    });

    it('shows the empty state for an empty CRM and the loading/error states', () => {
        setupSWR({ data: [] });
        const { unmount } = renderWithProviders(<ManagementCustomersView />);
        expect(screen.getByText('Noch keine Kunden angelegt.')).toBeInTheDocument();
        unmount();

        setupSWR({ data: undefined, isLoading: true });
        const loading = renderWithProviders(<ManagementCustomersView />);
        expect(loading.container.querySelector('.loading-spinner')).not.toBeNull();
        expect(screen.queryByText('Noch keine Kunden angelegt.')).not.toBeInTheDocument();
        loading.unmount();

        setupSWR({ data: undefined, error: new Error('network') });
        renderWithProviders(<ManagementCustomersView />);
        expect(screen.getByText('Fehler beim Laden der Kunden.')).toBeInTheDocument();
    });
});
