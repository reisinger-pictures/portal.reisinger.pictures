import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import InvoiceItemsTable from '../management/components/invoice/InvoiceItemsTable';
import { renderWithProviders } from '../../test-setup';
import type { InvoiceItem } from '../../api';

const item: InvoiceItem = {
    type: 'item',
    description: 'Teilstunde',
    notes: '',
    qty: 0.25,
    price: 10,
};

/**
 * `Intl` separates the amount from the symbol with U+00A0, never with a plain
 * space. `String.fromCharCode` keeps that character visible in the source.
 */
const NBSP = String.fromCharCode(0xa0);

/** The read-only "Gesamt" total, i.e. the cell that a human reads. */
function getRowTotal(): string {
    const label = screen.getByText('Gesamt');
    const cell = label.closest('.form-control')?.querySelector('div.text-right');
    if (!cell) throw new Error('Item total cell not found.');
    return cell.textContent?.trim() ?? '';
}

function renderTable(quantityMode?: 'manual' | 'contract') {
    return renderWithProviders(
        <InvoiceItemsTable
            items={[item]}
            quantityMode={quantityMode}
            onItemChange={vi.fn()}
            onAddItem={vi.fn()}
            onRemoveItem={vi.fn()}
            onMoveItemUp={vi.fn()}
            onMoveItemDown={vi.fn()}
        />,
    );
}

describe('InvoiceItemsTable quantity modes', () => {
    it('keeps fractional quarter-step quantities for manual invoices', () => {
        renderTable();

        const quantity = screen.getAllByRole('spinbutton')[0];
        expect(quantity).toHaveAttribute('min', '0.25');
        expect(quantity).toHaveAttribute('step', '0.25');
        expect(quantity).toHaveValue(0.25);
    });

    it('uses whole-unit controls for contract snapshots', () => {
        renderTable('contract');

        const quantity = screen.getAllByRole('spinbutton')[0];
        expect(quantity).toHaveAttribute('min', '1');
        expect(quantity).toHaveAttribute('step', '1');
    });

    it('renders the row total in German notation', () => {
        renderTable();

        // 0.25 qty × 10.00 = 2.50. This used to read "2.50 €", because the cell
        // used `.toFixed(2)`, which is locale-independent and always emits a period.
        expect(getRowTotal()).toBe(`2,50${NBSP}€`);
    });
});

/** RE-15: price is German euro text parsed to whole cents, not a float number input. */
describe('InvoiceItemsTable German euro price (RE-15)', () => {
    function renderCapturing() {
        const onItemChange = vi.fn();
        renderWithProviders(
            <InvoiceItemsTable
                items={[item]}
                onItemChange={onItemChange}
                onAddItem={vi.fn()}
                onRemoveItem={vi.fn()}
                onMoveItemUp={vi.fn()}
                onMoveItemDown={vi.fn()}
            />,
        );
        return onItemChange;
    }

    function priceCalls(onItemChange: ReturnType<typeof vi.fn>): number[] {
        return onItemChange.mock.calls
            .filter((call) => call[1] === 'price')
            .map((call) => call[2] as number);
    }

    it('parses 1.234,56 / 1.000 / 0,00 into major units worth 123456 / 100000 / 0 cents', () => {
        const onItemChange = renderCapturing();
        const price = screen.getByTestId('invoice-item-price-0');
        expect(price).toHaveAttribute('type', 'text');
        expect(price).toHaveValue('10,00');

        fireEvent.change(price, {target: {value: '1.234,56'}});
        fireEvent.change(price, {target: {value: '1.000'}});
        fireEvent.change(price, {target: {value: '0,00'}});

        // Editor model is major units; ×100 is exactly the wire cents.
        expect(priceCalls(onItemChange).map((major) => Math.round(major * 100)))
            .toEqual([123456, 100000, 0]);
    });

    it('shows a German error and propagates nothing for invalid or negative text', () => {
        const onItemChange = renderCapturing();
        const price = screen.getByTestId('invoice-item-price-0');

        fireEvent.change(price, {target: {value: 'abc'}});
        expect(screen.getByText('Bitte einen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(price).toHaveAttribute('aria-invalid', 'true');
        expect(priceCalls(onItemChange)).toEqual([]);

        fireEvent.change(price, {target: {value: '-5,00'}});
        expect(screen.getByText('Bitte einen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(priceCalls(onItemChange)).toEqual([]);
    });

    it('formats a valid entry canonically on blur in a stateful parent', () => {
        function StatefulTable() {
            const [items, setItems] = useState<InvoiceItem[]>([item]);
            return (
                <InvoiceItemsTable
                    items={items}
                    onItemChange={(index, field, value) => setItems((current) =>
                        current.map((entry, entryIndex) => entryIndex === index ? {...entry, [field]: value} : entry))}
                    onAddItem={vi.fn()}
                    onRemoveItem={vi.fn()}
                    onMoveItemUp={vi.fn()}
                    onMoveItemDown={vi.fn()}
                />
            );
        }
        renderWithProviders(<StatefulTable/>);

        const price = screen.getByTestId('invoice-item-price-0');
        fireEvent.change(price, {target: {value: '1000'}});
        fireEvent.blur(price);
        expect(price).toHaveValue('1.000,00');
    });

    it('gives the icon-only move and delete buttons German accessible names (RE-14)', () => {
        renderCapturing();

        expect(screen.getByRole('button', {name: 'Position 1 nach oben verschieben'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Position 1 nach unten verschieben'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Position 1 „Teilstunde“ löschen'})).toBeInTheDocument();
        // With a single row both reorder affordances are at their boundary.
        expect(screen.getByRole('button', {name: 'Position 1 nach oben verschieben'})).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Position 1 nach unten verschieben'})).toBeDisabled();
    });

    // RE-13: die Zeilen-Aktionen unterschreiten auf Touch kein 44-px-Ziel.
    it('gives move and delete buttons a 44px touch target (RE-13)', () => {
        renderCapturing();

        expect(screen.getByRole('button', {name: 'Position 1 nach oben verschieben'}))
            .toHaveClass('min-h-11', 'min-w-11', 'md:min-h-0', 'md:min-w-0');
        expect(screen.getByRole('button', {name: 'Position 1 „Teilstunde“ löschen'}))
            .toHaveClass('min-h-11', 'md:min-h-0');
    });
});
