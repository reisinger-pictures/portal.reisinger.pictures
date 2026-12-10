import {beforeEach, describe, expect, it, vi} from 'vitest';
import {screen} from '@testing-library/react';
import {renderWithProviders} from '../../test-setup';
import {useMyPayouts} from '../../logic/usePayouts';
import type {PhotographerStatement} from '../../logic/usePayouts';
import PhotographerPayoutsView from '../photographer/PhotographerPayoutsView';

vi.mock('../../logic/usePayouts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../logic/usePayouts')>()),
    useMyPayouts: vi.fn(),
}));

const brand = vi.hoisted(() => ({fromAddress: 'buchhaltung@example.com' as string | null}));

vi.mock('../../logic/useBrand', () => ({
    useBrand: () => ({config: {from_address: brand.fromAddress}}),
}));

const statement: PhotographerStatement = {
    id: 'statement-1',
    sequence_number: 'ST-2026-07-ABC123',
    month: 7,
    year: 2026,
    total_shares_earned: 0,
    pool_earnings_cents: 0,
    delta_surcharge_earnings_cents: 0,
    earned_amount_cents: -750,
    rolled_over_amount_cents: 0,
    total_payable_cents: -750,
    status: 'rollover',
    corrections: [{
        id: 'correction-1',
        order_id: 'order-1',
        order_reference: 'INV-2026-001',
        amount_cents: -750,
        closed_month: 6,
        closed_year: 2026,
        settled_month: 7,
        settled_year: 2026,
        status: 'settled',
    }],
};

const approved: PhotographerStatement = {
    ...statement,
    id: 'statement-2',
    sequence_number: 'ST-2026-08-DEF456',
    month: 8,
    total_payable_cents: 123456,
    earned_amount_cents: 123456,
    status: 'approved',
    corrections: [],
};

describe('PhotographerPayoutsView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        brand.fromAddress = 'buchhaltung@example.com';
        vi.mocked(useMyPayouts).mockReturnValue({statements: [statement], isLoading: false} as never);
    });

    it('shows the refund correction as its own order-attributed line', () => {
        renderWithProviders(<PhotographerPayoutsView />);

        // PJ-13 renders the statement twice (table + mobile card).
        const correctionLines = screen.getAllByText('Korrektur Bestellung INV-2026-001')
            .map(node => node.closest('li'));
        expect(correctionLines.length).toBeGreaterThanOrEqual(1);
        for (const line of correctionLines) {
            expect(line).toHaveTextContent(/-7,50/);
            expect(line).toHaveTextContent('Geschlossener Monat: Juni 2026');
        }
    });

    // PJ-13: the five-column table needs sideways scrolling on a phone; below
    // md the same statement is a card with total and status first.
    it('renders a mobile statement card with period, total and status', () => {
        renderWithProviders(<PhotographerPayoutsView />);

        const cards = screen.getByTestId('my-payouts-cards');
        expect(cards).toHaveTextContent('Juli 2026');
        expect(cards).toHaveTextContent('ST-2026-07-ABC123');
        expect(cards).toHaveTextContent('-7,50');
        expect(cards).toHaveTextContent('Übertrag ins nächste Monat');
        expect(screen.getByTestId('my-payouts-table')).toBeInTheDocument();
    });

    // PJ-11: the approved statement is the one state that asks the photographer
    // to act. The hint names amount, receipt number and the configured address.
    it('names the next step for an approved statement', () => {
        vi.mocked(useMyPayouts).mockReturnValue({statements: [approved], isLoading: false} as never);
        renderWithProviders(<PhotographerPayoutsView />);

        const hints = screen.getAllByTestId('payout-invoice-hint');
        expect(hints.length).toBeGreaterThanOrEqual(1);
        for (const hint of hints) {
            expect(hint).toHaveTextContent('1.234,56');
            expect(hint).toHaveTextContent('ST-2026-08-DEF456');
            expect(hint).toHaveTextContent('buchhaltung@example.com');
        }
    });

    it('falls back to the imprint address when the brand has no contact address', () => {
        brand.fromAddress = null;
        vi.mocked(useMyPayouts).mockReturnValue({statements: [approved], isLoading: false} as never);
        renderWithProviders(<PhotographerPayoutsView />);

        expect(screen.getAllByTestId('payout-invoice-hint')[0])
            .toHaveTextContent('die im Impressum genannte Adresse');
    });

    it('shows no invoice hint for a statement that needs no action', () => {
        renderWithProviders(<PhotographerPayoutsView />);
        expect(screen.queryByTestId('payout-invoice-hint')).not.toBeInTheDocument();
    });
});
