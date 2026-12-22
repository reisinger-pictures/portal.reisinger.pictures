import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import type { InvoiceDiscount } from '../../api';
import InvoiceDiscountsSection from '../management/components/invoice/InvoiceDiscountsSection';

vi.mock('../components/AutocompleteInput', () => ({
    default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
        <input
            aria-label="Rabattbeschreibung"
            value={value}
            onChange={(event) => onChange(event.target.value)}
        />
    ),
}));

const discounts: InvoiceDiscount[] = [
    { type: 'discount_fixed', description: 'Festpreisrabatt', notes: '', price: 25 },
    { type: 'discount_percent', description: 'Erster Prozentsatz', notes: '', price: 10 },
    { type: 'discount_percent', description: 'Zweiter Prozentsatz', notes: '', price: 20 },
];

/**
 * `Intl` separates the amount from the symbol with U+00A0, never with a plain
 * space — spelled out so an expectation cannot be satisfied by a normal space.
 * `getDisplayedAmounts` reads raw `textContent`, which testing-library does not
 * normalise. `String.fromCharCode` keeps the character visible in the source
 * instead of hiding it behind an escape that looks like a normal space.
 */
const NBSP = String.fromCharCode(0xa0);

function getDisplayedAmounts(): string[] {
    return screen.getAllByText('Gesamt').map((label) => {
        const amountCell = label.closest('.form-control');
        const amount = amountCell?.querySelector('div.text-right');

        if (!amount) {
            throw new Error('Discount amount cell not found.');
        }

        return amount.textContent?.trim() ?? '';
    });
}

function renderSection(subtotal = 200) {
    return renderWithProviders(
        <InvoiceDiscountsSection
            discounts={discounts}
            subtotal={subtotal}
            onDiscountChange={vi.fn()}
            onAddDiscount={vi.fn()}
            onRemoveDiscount={vi.fn()}
        />,
    );
}

describe('InvoiceDiscountsSection', () => {
    it('renders ordered discount amounts for fixed and percentage discounts', () => {
        renderSection();

        // German notation, produced by formatEuro: comma decimal separator plus a
        // non-breaking space before the symbol. This used to read
        // ['25.00 €', '17.50 €', '31.50 €'] because the component used
        // `amount.toFixed(2)`, which is locale-independent and always emits a period.
        expect(getDisplayedAmounts()).toEqual([
            `25,00${NBSP}€`,
            `17,50${NBSP}€`,
            `31,50${NBSP}€`,
        ]);
    });

    it('shows a neutral placeholder while shared pricing input is invalid', () => {
        renderSection(Number.NaN);

        expect(getDisplayedAmounts()).toEqual(['—', '—', '—']);
    });
});

/** RE-15: discount values are German decimal text parsed to whole hundredths. */
describe('InvoiceDiscountsSection German value input (RE-15)', () => {
    function renderCapturing() {
        const onDiscountChange = vi.fn();
        renderWithProviders(
            <InvoiceDiscountsSection
                discounts={discounts}
                subtotal={200}
                onDiscountChange={onDiscountChange}
                onAddDiscount={vi.fn()}
                onRemoveDiscount={vi.fn()}
                onMoveDiscountUp={vi.fn()}
                onMoveDiscountDown={vi.fn()}
            />,
        );
        return onDiscountChange;
    }

    function priceCalls(onDiscountChange: ReturnType<typeof vi.fn>): Array<[number, number]> {
        return onDiscountChange.mock.calls
            .filter((call) => call[1] === 'price')
            .map((call) => [call[0] as number, call[2] as number]);
    }

    it('parses 1.234,56 into 123456 hundredths (€) and 12,50 percent into 12.5', () => {
        const onDiscountChange = renderCapturing();
        const fixed = screen.getByTestId('invoice-discount-value-0');
        expect(fixed).toHaveAttribute('type', 'text');
        expect(fixed).toHaveValue('25,00');
        expect(screen.getByTestId('invoice-discount-value-1')).toHaveValue('10,00');

        fireEvent.change(fixed, {target: {value: '1.234,56'}});
        fireEvent.change(fixed, {target: {value: '1.000'}});
        fireEvent.change(fixed, {target: {value: '0,00'}});
        fireEvent.change(screen.getByTestId('invoice-discount-value-1'), {target: {value: '12,50'}});

        const calls = priceCalls(onDiscountChange);
        expect(calls.slice(0, 3).map(([, major]) => Math.round(major * 100))).toEqual([123456, 100000, 0]);
        expect(calls[3]).toEqual([1, 12.5]);
    });

    it('shows a German error and propagates nothing for invalid or negative text', () => {
        const onDiscountChange = renderCapturing();
        const fixed = screen.getByTestId('invoice-discount-value-0');

        fireEvent.change(fixed, {target: {value: 'abc'}});
        expect(screen.getByText('Bitte einen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(fixed).toHaveAttribute('aria-invalid', 'true');
        expect(priceCalls(onDiscountChange)).toEqual([]);

        fireEvent.change(screen.getByTestId('invoice-discount-value-1'), {target: {value: '-5,00'}});
        expect(screen.getByText('Bitte einen Prozentsatz in deutscher Schreibweise angeben, z. B. 12,50.')).toBeVisible();
        expect(priceCalls(onDiscountChange)).toEqual([]);
    });

    it('gives the icon-only move and delete buttons German accessible names (RE-14)', () => {
        renderCapturing();

        expect(screen.getByRole('button', {name: 'Rabatt 1 nach oben verschieben'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Rabatt 1 nach unten verschieben'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Rabatt 1 „Festpreisrabatt“ löschen'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Rabatt 2 „Erster Prozentsatz“ löschen'})).toBeInTheDocument();
        // Row order affordances: the first row cannot move up, the last cannot move down.
        expect(screen.getByRole('button', {name: 'Rabatt 1 nach oben verschieben'})).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Rabatt 3 nach unten verschieben'})).toBeDisabled();
    });

    // RE-13: Rabatt-Zeilenaktionen halten 44 px auf Touch.
    it('gives move and delete buttons a 44px touch target (RE-13)', () => {
        renderCapturing();

        expect(screen.getByRole('button', {name: 'Rabatt 1 nach oben verschieben'}))
            .toHaveClass('min-h-11', 'min-w-11', 'md:min-h-0', 'md:min-w-0');
        expect(screen.getByRole('button', {name: 'Rabatt 1 „Festpreisrabatt“ löschen'}))
            .toHaveClass('min-h-11', 'md:min-h-0');
    });
});
