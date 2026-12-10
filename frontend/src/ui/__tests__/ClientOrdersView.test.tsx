import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import ClientOrdersView from '../client/ClientOrdersView';

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
}));

vi.mock('../../logic/useLicenseTerms', () => ({
    useBillingDetails: vi.fn(),
}));

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="page-layout">{children}</div>
    ),
}));

vi.mock('../components/ErrorMessage', () => ({
    default: ({ message }: { message: string }) => <div role="alert">{message}</div>,
}));

import useSWR from 'swr';
import { useBillingDetails } from '../../logic/useLicenseTerms';

const makeOrder = (id: string, status: string) => ({
    id,
    status,
    is_quote_request: false,
    total_gross: '1500',
    total_net: '1500',
    tax_rate: 0,
    created_at: '2026-09-24T10:00:00Z',
    updated_at: '2026-09-24T10:00:00Z',
    invoice_snapshot: {
        invoice_number: `INV-${id.toUpperCase()}`,
        total_gross: '1500',
        total_net: '1500',
        tax_rate: 0,
        created_at: '2026-09-24T10:00:00Z',
        customer_details: {
            items: [{ filename: 'photo.jpg', tier: 'web', price: 1500 }],
        },
    },
});

function renderView() {
    return renderWithProviders(
        <MemoryRouter>
            <ClientOrdersView />
        </MemoryRouter>,
    );
}

describe('ClientOrdersView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useSWR).mockReturnValue({
            data: [],
            error: undefined,
            isLoading: false,
        } as never);
        vi.mocked(useBillingDetails).mockReturnValue({
            billingDetails: undefined,
        } as never);
    });

    it('does not offer a ZIP download for a pending payment order', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: [makeOrder('pending', 'pending_payment'), makeOrder('paid', 'paid')],
            error: undefined,
            isLoading: false,
        } as never);

        renderView();

        const pendingCard = screen.getByText(/INV-PENDING/).closest('.card');
        const paidCard = screen.getByText(/INV-PAID/).closest('.card');
        expect(pendingCard).not.toBeNull();
        expect(paidCard).not.toBeNull();

        // KK-10: ZIP/Beleg are real links now; a pending payment states why
        // the ZIP is missing instead of silently dropping the button, and a
        // paid order carries its „Bezahlt" badge.
        expect(within(pendingCard as HTMLElement).queryByRole('link', { name: 'Bilder ZIP' })).not.toBeInTheDocument();
        expect(within(pendingCard as HTMLElement).getByText('Download nach Zahlungseingang verfügbar')).toBeInTheDocument();
        expect(within(pendingCard as HTMLElement).getByRole('link', { name: 'Beleg' })).toBeInTheDocument();
        expect(within(paidCard as HTMLElement).getByRole('link', { name: 'Bilder ZIP' })).toBeInTheDocument();
        expect(within(paidCard as HTMLElement).getByText('Bezahlt')).toBeInTheDocument();
        expect(within(pendingCard as HTMLElement).queryByText('Bezahlt')).not.toBeInTheDocument();

        // KK-03: ZIP/Beleg are primary mobile actions — 44px minimum height.
        expect(within(paidCard as HTMLElement).getByRole('link', { name: 'Bilder ZIP' })).toHaveClass('min-h-11');
        expect(within(pendingCard as HTMLElement).getByRole('link', { name: 'Beleg' })).toHaveClass('min-h-11');
    });

    // #428: eine Angebotsanfrage hat keine Summe — „--- €" wäre eine falsche
    // Euro-Aussage, obwohl die Einzelpreise unten informatorisch stehen.
    it('shows no fake euro total for a quote request but keeps the order total (#428)', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: [
                {...makeOrder('quote', 'pending'), is_quote_request: true},
                makeOrder('paid', 'paid'),
            ],
            error: undefined,
            isLoading: false,
        } as never);

        renderView();

        expect(screen.queryAllByText('--- €')).toHaveLength(0);
        expect(screen.queryByText(/---\s*€/)).not.toBeInTheDocument();

        const quoteCard = screen.getByText(/INV-QUOTE/).closest('.card');
        expect(quoteCard).not.toBeNull();
        expect(within(quoteCard as HTMLElement).getByText('Unverbindliche Angebotsanfrage')).toBeVisible();
        expect(within(quoteCard as HTMLElement).getByText('Keine Zahlung fällig')).toBeVisible();
        expect(within(quoteCard as HTMLElement).getByText('(nur zur Information)')).toBeVisible();

        const paidCard = screen.getByText(/INV-PAID/).closest('.card');
        expect(paidCard).not.toBeNull();
        expect(within(paidCard as HTMLElement).queryByText('Unverbindliche Angebotsanfrage')).not.toBeInTheDocument();
        // KK-16: fixture total_gross/item price are 1500 CENTS — the header
        // total and the item row must both read 15,00 € (twice), never
        // 1.500,00 € from a cents/euro mix-up.
        expect(within(paidCard as HTMLElement).getAllByText(/15,00\s*€/)).toHaveLength(2);
        expect(within(paidCard as HTMLElement).queryByText(/1\.500,00\s*€/)).not.toBeInTheDocument();
    });

    it('shows the empty, loading and error states', () => {
        // Empty (beforeEach default: data []) — the no-orders hint is content.
        const {unmount} = renderView();
        expect(screen.getByText('Du hast bisher keine kostenpflichtigen Lizenzen erworben.')).toBeInTheDocument();
        unmount();

        vi.mocked(useSWR).mockReturnValue({
            data: undefined, error: undefined, isLoading: true,
        } as never);
        const loading = renderView();
        expect(document.querySelector('.loading.loading-spinner')).toBeInTheDocument();
        loading.unmount();

        vi.mocked(useSWR).mockReturnValue({
            data: undefined, error: new Error('boom'), isLoading: false,
        } as never);
        renderView();
        expect(screen.getByText('Fehler beim Laden der Einkäufe.')).toBeInTheDocument();
    });

    // KK-10: documents are real download links — same endpoints as the old
    // window.open buttons, but copyable/middle-clickable and immune to
    // popup blockers; nothing calls window.open any more.
    it('offers order documents as download links with the same endpoints', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: [makeOrder('paid', 'paid')],
            error: undefined,
            isLoading: false,
        } as never);
        const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);

        renderView();

        const orderCard = screen.getByText(/INV-PAID/).closest('.card');
        expect(orderCard).not.toBeNull();

        const zip = within(orderCard as HTMLElement).getByRole('link', {name: 'Bilder ZIP'});
        expect(zip).toHaveAttribute('href', '/api/orders/paid/download-zip');
        expect(zip).toHaveAttribute('download');
        expect(zip).toHaveAttribute('target', '_blank');
        expect(zip).toHaveAttribute('rel', 'noopener noreferrer');

        const invoice = within(orderCard as HTMLElement).getByRole('link', {name: 'Beleg'});
        expect(invoice).toHaveAttribute('href', '/api/orders/paid/invoice');
        expect(invoice).toHaveAttribute('download');

        expect(openSpy).not.toHaveBeenCalled();
        openSpy.mockRestore();
    });
});
