import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import useSWR from 'swr';
import { renderWithProviders } from '../../test-setup';
import type { Order } from '../../api';
import ManagementOrdersView from '../management/ManagementOrdersView';

const { showToast, apiMutate, prefill } = vi.hoisted(() => ({
    showToast: vi.fn(),
    apiMutate: vi.fn(),
    prefill: {
        draft: null as { id: string; action: string; payload: Record<string, unknown> } | null,
        payload: {} as Record<string, unknown>,
        error: null as Error | null,
        isLoading: false,
        completeDraft: vi.fn(),
        clearParam: vi.fn(),
    },
}));

vi.mock('swr', () => ({ default: vi.fn() }));
vi.mock('../../api', async importOriginal => ({
    ...(await importOriginal<typeof import('../../api')>()),
    fetcher: vi.fn(),
    apiMutate,
}));
vi.mock('../components/UIContext', () => ({
    useUI: () => ({ showToast, confirm: vi.fn() }),
}));
vi.mock('../../logic/useActionDraftPrefill', () => ({
    useActionDraftPrefill: () => prefill,
}));
vi.mock('../components/ModalShell', () => ({
    default: ({ children, footer, onClose }: {
        children: React.ReactNode; footer: React.ReactNode; onClose: () => void;
    }) => (
        <div role="dialog">
            {children}
            {footer}
            <button type="button" onClick={onClose}>Dialog schließen</button>
        </div>
    ),
}));
vi.mock('../components/WysiwygEditor', () => ({
    default: ({ value }: { value: string }) => (
        <textarea data-testid="quote-rights-input" value={value} readOnly />
    ),
}));

const DRAFT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const order: Order = {
    id: 'order-1',
    status: 'pending',
    is_quote_request: true,
    tax_rate: 20,
    created_at: '2026-01-01T10:00:00Z',
    updated_at: '2026-01-01T10:00:00Z',
};

function draft(payload: Record<string, unknown>, action = 'quote') {
    return {
        id: DRAFT_ID,
        action,
        status: 'draft',
        summary: 'Angebot',
        created_at: '2026-01-01T10:00:00Z',
        created_by: 'user-1',
        sent_at: null,
        payload,
    };
}

function renderView() {
    return renderWithProviders(<ManagementOrdersView />);
}

describe('ManagementOrdersView quote prefill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        prefill.draft = null;
        prefill.payload = {};
        prefill.error = null;
        prefill.isLoading = false;
        prefill.completeDraft = vi.fn().mockResolvedValue(true);
        prefill.clearParam = vi.fn();
        apiMutate.mockResolvedValue({});
        vi.mocked(useSWR).mockReturnValue({
            data: { data: [order] }, error: undefined, isLoading: false, mutate: vi.fn(),
        } as never);
    });

    it('opens the quote dialog with euro text, message and rights text from ?draft=', async () => {
        prefill.draft = draft({
            order_id: 'order-1',
            subject: 'Dein Angebot',
            body: '<p>Hallo Kunde, hier ist das Angebot.</p>',
            custom_price_cents: 125000,
            rights_text: '<p>Nur Web, 2 Jahre</p>',
        });
        prefill.payload = prefill.draft.payload as Record<string, unknown>;

        renderView();

        const dialog = within(screen.getByRole('dialog'));
        expect(dialog.getByTestId('quote-custom-price')).toHaveValue('1.250,00');
        expect(dialog.getByTestId('quote-message')).toHaveValue('<p>Hallo Kunde, hier ist das Angebot.</p>');
        expect(dialog.getByTestId('quote-rights-input')).toHaveValue('<p>Nur Web, 2 Jahre</p>');

        fireEvent.click(dialog.getByRole('button', { name: /Kalkulieren & E-Mail senden/ }));
        await waitFor(() => expect(apiMutate).toHaveBeenCalledWith(
            '/api/management/orders/order-1/send-quote', 'POST', {
                custom_price: 125000,
                message: '<p>Hallo Kunde, hier ist das Angebot.</p>',
                rights_text: '<p>Nur Web, 2 Jahre</p>',
            },
        ));
        expect(prefill.completeDraft).toHaveBeenCalledOnce();
    });

    it('reports a foreign action with an alert and does not prefill or consume the link', () => {
        prefill.draft = draft({ order_id: 'order-1' }, 'invite');
        prefill.payload = prefill.draft.payload as Record<string, unknown>;

        renderView();

        expect(screen.getByRole('alert')).toHaveTextContent('anderen Aktion');
        expect(screen.queryByTestId('quote-custom-price')).not.toBeInTheDocument();
        expect(prefill.clearParam).not.toHaveBeenCalled();
    });

    it('reports an unknown order id instead of filling a different order', () => {
        prefill.draft = draft({ order_id: 'order-unknown', custom_price_cents: 1000 });
        prefill.payload = prefill.draft.payload as Record<string, unknown>;

        renderView();

        expect(screen.getByRole('alert')).toHaveTextContent('unbekannten Auftrag');
        expect(screen.queryByTestId('quote-custom-price')).not.toBeInTheDocument();
        expect(prefill.clearParam).not.toHaveBeenCalled();
    });

    it('keeps the draft open when the dialog is closed without sending', () => {
        prefill.draft = draft({ order_id: 'order-1', custom_price_cents: 1000 });
        prefill.payload = prefill.draft.payload as Record<string, unknown>;

        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

        expect(showToast).toHaveBeenCalledWith('info', expect.stringContaining('nicht ausgeführt'));
        expect(prefill.clearParam).toHaveBeenCalled();
        expect(prefill.completeDraft).not.toHaveBeenCalled();
    });

    it('keeps the draft and the link when sending fails and shows the error', async () => {
        apiMutate.mockRejectedValueOnce(new Error('Server lehnt das Angebot ab'));
        prefill.draft = draft({ order_id: 'order-1', custom_price_cents: 125000, body: '<p>Hallo</p>' });
        prefill.payload = prefill.draft.payload as Record<string, unknown>;

        renderView();

        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Kalkulieren & E-Mail senden/ }));

        await waitFor(() => expect(showToast).toHaveBeenCalledWith(
            'error', expect.stringContaining('Server lehnt das Angebot ab'),
        ));
        expect(prefill.completeDraft).not.toHaveBeenCalled();
        expect(prefill.clearParam).not.toHaveBeenCalled();
        expect(within(screen.getByRole('dialog')).getByTestId('quote-custom-price')).toHaveValue('1.250,00');
    });

    it('still sends a manually opened quote with parsed whole cents', async () => {
        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Kalkulieren & Antworten' }));
        const dialog = within(screen.getByRole('dialog'));
        fireEvent.change(dialog.getByTestId('quote-custom-price'), { target: { value: '450,00' } });
        fireEvent.change(dialog.getByTestId('quote-message'), { target: { value: 'Hallo' } });
        fireEvent.click(dialog.getByRole('button', { name: /Kalkulieren & E-Mail senden/ }));

        await waitFor(() => expect(apiMutate).toHaveBeenCalledWith(
            '/api/management/orders/order-1/send-quote', 'POST', {
                custom_price: 45000,
                message: 'Hallo',
                rights_text: null,
            },
        ));
        expect(prefill.completeDraft).not.toHaveBeenCalled();
    });
});
