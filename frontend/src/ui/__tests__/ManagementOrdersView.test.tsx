import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import ManagementOrdersView from '../management/ManagementOrdersView';

vi.mock('swr', () => ({
    default: vi.fn(),
    mutate: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(),
}));

import useSWR from 'swr';
import { apiMutate } from '../../api';
import { useUI } from '../components/UIContext';

const mockOrders = [
    {
        id: 'o1',
        status: 'pending',
        is_quote_request: true,
        total_net: '10000',
        total_gross: '11900',
        tax_rate: 19,
        created_at: '2025-06-01T10:00:00Z',
        user: { id: 'u1', name: 'Max Mustermann', email: 'max@example.com' },
        invoice_snapshot: {
            invoice_number: 'R-2025-001',
            customer_details: JSON.stringify({
                quote_message: 'Bitte um Angebot',
                items: [{ filename: 'bild1.jpg', notes: 'Nur Druckrechte' }],
            }),
        },
    },
    {
        id: 'o2',
        status: 'paid',
        is_quote_request: false,
        total_net: '50000',
        total_gross: '59500',
        tax_rate: 19,
        created_at: '2025-05-15T08:00:00Z',
        user: { id: 'u2', name: 'Erika Musterfrau', email: 'erika@example.com' },
        invoice_snapshot: { invoice_number: 'R-2025-002', customer_details: '' },
    },
];

function renderView() {
    return renderWithProviders(
        <MemoryRouter>
            <ManagementOrdersView />
        </MemoryRouter>,
    );
}

function mockOrdersAndBoardProjects(orders: unknown[], projects: Array<{ id: string; name: string }>) {
    vi.mocked(useSWR).mockImplementation(((key: unknown) => {
        if (key === '/api/management/workflow/projects') {
            return { data: { projects }, error: undefined, isLoading: false, mutate: vi.fn() };
        }
        return { data: orders, error: undefined, isLoading: false, mutate: vi.fn() };
    }) as never);
}

describe('ManagementOrdersView', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: true,
            mutate: vi.fn(),
        } as never);

        vi.mocked(useUI).mockReturnValue({
            showToast: vi.fn(),
            confirm: vi.fn(),
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        });
    });

    it('shows loading spinner while orders are loading', () => {
        renderView();
        const spinner = document.querySelector('.loading.loading-spinner');
        expect(spinner).toBeInTheDocument();
    });

    it('shows error message on fetch error', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: new Error('Network error'),
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();
        expect(screen.getByText('Fehler beim Laden der Bestellungen.')).toBeInTheDocument();
        expect(screen.queryByText('Noch keine Bestellungen im System.')).not.toBeInTheDocument();
    });

    it('shows empty state when no orders exist', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: [],
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();
        expect(screen.getByText('Noch keine Bestellungen im System.')).toBeInTheDocument();
        expect(screen.queryByText('Max Mustermann')).not.toBeInTheDocument();
    });

    it('renders orders table with correct data', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();

        expect(screen.getByText('Bestellungen & Anfragen')).toBeInTheDocument();
        expect(screen.getByText('Max Mustermann')).toBeInTheDocument();
        expect(screen.getByText('max@example.com')).toBeInTheDocument();
        expect(screen.getByText('Erika Musterfrau')).toBeInTheDocument();
        expect(screen.getByText('R-2025-001')).toBeInTheDocument();
        expect(screen.getByText('R-2025-002')).toBeInTheDocument();
        expect(screen.getByText('Angebot')).toBeInTheDocument();
    });

    it('opens quote modal when clicking Kalkulieren & Antworten', async () => {
        const user = userEvent.setup();

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();

        const calcButton = screen.getByText('Kalkulieren & Antworten');
        await user.click(calcButton);

        expect(screen.getByText('Angebot kalkulieren & senden')).toBeInTheDocument();
        expect(screen.getByText('Keine generelle Nachricht')).toBeInTheDocument();
        expect(screen.getByRole('dialog')).toHaveTextContent('Angebot kalkulieren & senden');
        expect(screen.getByRole('button', { name: 'Kalkulieren & E-Mail senden' })).toBeDisabled();
    });

    it('send quote calls apiMutate and shows success toast', async () => {
        const user = userEvent.setup();
        const showToast = vi.fn();
        const mutate = vi.fn();
        const mockApiMutate = vi.fn().mockResolvedValue(undefined);

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);

        vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });
        vi.mocked(apiMutate).mockImplementation(mockApiMutate);

        renderView();

        await user.click(screen.getByText('Kalkulieren & Antworten'));

        const priceInput = screen.getByPlaceholderText('z.B. 450,00');
        await user.type(priceInput, '450,00');

        const messageInput = screen.getByPlaceholderText(/Hallo, hier ist mein Angebot/i);
        await user.type(messageInput, 'Testnachricht');

        await user.click(screen.getByText('Kalkulieren & E-Mail senden'));

        expect(mockApiMutate).toHaveBeenCalledWith(
            '/api/management/orders/o1/send-quote',
            'POST',
            expect.objectContaining({
                custom_price: 45000,
                message: 'Testnachricht',
            }),
        );
        expect(showToast).toHaveBeenCalledWith('success', 'Angebot per E-Mail gesendet!');
        expect(mutate).toHaveBeenCalledTimes(1);
    });

    // The quote dialog used to be a bare `div.modal` + `.modal-box`: no dialog
    // role, no accessible name, no focus trap, no Escape. It is now on
    // ModalShell, so the shared contract applies to it too.
    it('exposes the quote dialog as a named aria-modal dialog and closes it on Escape', async () => {
        const user = userEvent.setup();

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();

        await user.click(screen.getByText('Kalkulieren & Antworten'));

        const dialog = screen.getByRole('dialog', { name: 'Angebot kalkulieren & senden' });
        expect(dialog).toHaveAttribute('aria-modal', 'true');

        // Escape now reaches the dialog and unmounts it. It did nothing before,
        // so this is the assertion that would have failed pre-migration.
        await user.keyboard('{Escape}');
        expect(screen.queryByRole('dialog', { name: 'Angebot kalkulieren & senden' })).not.toBeInTheDocument();
    });

    // Moved with D-12. This test used to pin the opposite: that the price field
    // carries `autoFocus` but the trap's effect runs afterwards and moves focus
    // to the shell's labelled close button. The owner's decision is that
    // `autoFocus` wins, so the expectation is inverted here and the code was not
    // bent to keep the old assertion.
    it('lands initial focus in the autoFocus price field rather than the close button', async () => {
        const user = userEvent.setup();

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();

        await user.click(screen.getByText('Kalkulieren & Antworten'));

        expect(document.activeElement).toBe(screen.getByPlaceholderText('z.B. 450,00'));
        expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Schließen' }));
    });

    it('does not label the rights field as optional', async () => {
        const user = userEvent.setup();

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        renderView();

        await user.click(screen.getByText('Kalkulieren & Antworten'));

        expect(screen.getByText('Nutzungsrechte')).toBeInTheDocument();
        expect(screen.queryByText(/\(optional\)/i)).not.toBeInTheDocument();
    });

    // A refused order cancellation answers 502 with a German `error` in the
    // JSON body while the order keeps its status. The bare `catch` used to
    // swallow it and the admin only saw the generic text, so the same action
    // was retried unchanged.
    it('shows the 502 server message when a status change is refused', async () => {
        const user = userEvent.setup();
        const showToast = vi.fn();
        const mutate = vi.fn();
        const serverMessage = 'Die Bestellung ist bereits bezahlt. Eine Stornierung kann nicht mehr durchgeführt werden; eine Stornierung ist kein Erstattungsweg.';

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);

        vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });
        // The rejection shape `handleApiError` produces for a 502 whose body is
        // `{"error": "…"}`.
        vi.mocked(apiMutate).mockRejectedValue(Object.assign(new Error(serverMessage), { status: 502, info: { error: serverMessage } }));

        renderView();

        await user.selectOptions(screen.getAllByRole('combobox')[0], 'cancelled');

        await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', serverMessage));
        expect(apiMutate).toHaveBeenCalledWith('/api/management/orders/o1/status', 'PUT', { status: 'cancelled' });
        expect(showToast).not.toHaveBeenCalledWith('error', 'Fehler beim Speichern');
        expect(mutate).not.toHaveBeenCalled();
    });

    // A rejection that carries no readable error object has no message to show,
    // so the generic fallback must stay.
    it('falls back to the generic message when a status change rejects without a readable error body', async () => {
        const user = userEvent.setup();
        const showToast = vi.fn();

        vi.mocked(useSWR).mockReturnValue({
            data: mockOrders,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });
        vi.mocked(apiMutate).mockRejectedValue({ status: 502 });

        renderView();

        await user.selectOptions(screen.getAllByRole('combobox')[0], 'cancelled');

        await waitFor(() => expect(showToast).toHaveBeenCalledWith('error', 'Fehler beim Speichern'));
    });

    // PB-15: linking goes through the dedicated endpoint with the project
    // id (or null to unlink); the board name is shown by the select itself.
    it('links the selected board project via the workflow-project endpoint', async () => {
        const user = userEvent.setup();
        const showToast = vi.fn();

        mockOrdersAndBoardProjects(mockOrders, [{ id: 'p1', name: 'Familien-Shooting' }]);
        vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });
        vi.mocked(apiMutate).mockResolvedValue(undefined);

        renderView();

        await user.selectOptions(screen.getAllByTestId('order-workflow-project-select')[0], 'p1');

        await waitFor(() => expect(apiMutate).toHaveBeenCalledWith(
            '/api/management/orders/o1/workflow-project',
            'PUT',
            { workflow_project_id: 'p1' },
        ));
        expect(showToast).toHaveBeenCalledWith('success', 'Board-Projekt gespeichert');
    });

    it('shows the linked board project name and unlinks with null', async () => {
        const user = userEvent.setup();
        const showToast = vi.fn();
        const linkedOrder = {
            ...mockOrders[0],
            workflow_project_id: 'p9',
            workflow_project: { id: 'p9', name: 'Archiv-Projekt' },
        };

        mockOrdersAndBoardProjects([linkedOrder], []);
        vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });
        vi.mocked(apiMutate).mockResolvedValue(undefined);

        renderView();

        const select = screen.getAllByTestId('order-workflow-project-select')[0];
        expect(select).toHaveValue('p9');
        expect(screen.getByRole('option', { name: 'Archiv-Projekt' })).toBeInTheDocument();

        await user.selectOptions(select, '');

        await waitFor(() => expect(apiMutate).toHaveBeenCalledWith(
            '/api/management/orders/o1/workflow-project',
            'PUT',
            { workflow_project_id: null },
        ));
    });
});
