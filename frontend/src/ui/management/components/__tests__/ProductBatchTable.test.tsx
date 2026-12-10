import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import type { Product } from '../../../../api';
import { UIContext } from '../../../components/UIContext';
import ProductBatchTable, { type BatchSaveOutcome, type BatchUpdate } from '../ProductBatchTable';

/**
 * `Intl` separates the amount from the unit with U+00A0, never with a plain
 * space. `String.fromCharCode` keeps that character visible in the source.
 */
const NBSP = String.fromCharCode(0xa0);

/**
 * The `price` column carries two units depending on the product type, so the
 * rendered value is what proves the type selected the right formatter.
 */
const products: Product[] = [
    // 123456 cents = 1234.56 € — deliberately above 1000 € so the German
    // thousands separator is actually exercised.
    { id: 'p1', type: 'item', name: 'Teilstunde', description: 'Fotoshooting', price: 123456 },
    { id: 'p2', type: 'discount_fixed', name: 'Stammkundenrabatt', description: null, price: 2500 },
    { id: 'p3', type: 'discount_percent', name: 'Aktionsrabatt', description: null, price: 1000 },
];

const confirmMock = vi.fn().mockResolvedValue(true);

function renderTable(
    onBatchSave: (updates: BatchUpdate[]) => Promise<BatchSaveOutcome> = vi.fn(async () => ({failures: []})),
) {
    return renderWithProviders(
        <UIContext.Provider value={{
            showToast: vi.fn(),
            confirm: confirmMock,
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        }}>
            <ProductBatchTable
                title="Leistungen und Produkte"
                products={products}
                onEdit={vi.fn()}
                onDelete={vi.fn()}
                onBatchSave={onBatchSave}
            />
        </UIContext.Provider>,
    );
}

/**
 * Every rendered price cell, keyed off its trailing unit. The table renders a
 * desktop and a mobile copy of each row, so values appear twice; collecting
 * them into a list keeps these assertions independent of that duplication.
 */
function renderedValues(): string[] {
    return screen
        .getAllByText(/€$/)
        .concat(screen.getAllByText(/%$/))
        .map((node) => node.textContent?.trim() ?? '');
}

describe('ProductBatchTable value formatting', () => {
    it('renders euro amounts with German separators and thousands grouping', () => {
        renderTable();

        // Regression: these cells used to read `${(price / 100).toFixed(2)} €`,
        // i.e. "1234.56 €" and "25.00 €" with a period decimal separator.
        expect(renderedValues()).toContain(`1.234,56${NBSP}€`);
        expect(renderedValues()).toContain(`25,00${NBSP}€`);
    });

    it('renders percentage discounts as a percentage, never as an amount', () => {
        renderTable();

        // price 1000 is 10 % in hundredths. A € sign here would be a unit mix-up.
        expect(renderedValues()).toContain(`10,00${NBSP}%`);
        expect(renderedValues()).not.toContain(`10,00${NBSP}€`);
    });

    it('regression: never renders the locale-independent toFixed(2) output', () => {
        renderTable();

        // `${(price / 100).toFixed(2)}` produced exactly these strings. Note the
        // contrast with the German thousands separator in "1.234,56 €", which is
        // a period between digits and therefore must NOT be swept up here.
        const values = renderedValues();
        expect(values).not.toContain('1234.56 €');
        expect(values).not.toContain('25.00 €');
        expect(values).not.toContain('10.00 %');
    });
});

/**
 * PR-03 regressions: batch editing used to close unconditionally, turn an
 * emptied price into a silent 0 (`parseFloat(...) || 0`) and discard edits
 * on cancel without asking.
 */
describe('ProductBatchTable batch editing (PR-03)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        confirmMock.mockResolvedValue(true);
    });

    async function startBatchMode() {
        await userEvent.click(screen.getByRole('button', {name: /Massenbearbeitung/}));
    }

    it('rejects an emptied or negative price with a per-row error instead of saving 0', async () => {
        const onBatchSave = vi.fn(async (_updates: BatchUpdate[]) => ({failures: [] as BatchSaveOutcome['failures']}));
        renderTable(onBatchSave);
        await startBatchMode();

        // PR-04/PR-09: the price field is a labelled German text input now
        // (desktop copy first in the DOM).
        const priceInput = screen.getAllByLabelText('Wert für Teilstunde')[0];
        fireEvent.change(priceInput, {target: {value: ''}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);

        await waitFor(() => {
            expect(screen.getAllByText(/gültigen Wert ein/).length).toBeGreaterThan(0);
        });
        expect(onBatchSave).not.toHaveBeenCalled();

        fireEvent.change(priceInput, {target: {value: '-5'}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);
        await waitFor(() => {
            expect(screen.getAllByText(/gültigen Wert ein/).length).toBeGreaterThan(0);
        });
        expect(onBatchSave).not.toHaveBeenCalled();

        // A valid value saves (150,00 € typed → 15000 cents on the wire) and
        // only then leaves batch mode.
        fireEvent.change(priceInput, {target: {value: '150'}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);
        await waitFor(() => expect(onBatchSave).toHaveBeenCalledTimes(1));
        expect(onBatchSave).toHaveBeenCalledWith(expect.arrayContaining([
            expect.objectContaining({id: 'p1', price: 15000}),
        ]));
        await waitFor(() => expect(screen.getByRole('button', {name: /Massenbearbeitung/})).toBeInTheDocument());
    });

    it('stays in batch mode with the row error and the edits when one row fails', async () => {
        const onBatchSave = vi.fn()
            .mockResolvedValueOnce({failures: [{id: 'p2', error: 'Server lehnt die Zeile ab.'}]})
            .mockResolvedValue({failures: []});
        const {container} = renderTable(onBatchSave);
        await startBatchMode();

        const descriptionInput = container.querySelectorAll('input[placeholder="Optional – leer lassen"]')[0];
        fireEvent.change(descriptionInput, {target: {value: 'Geändert'}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);

        await waitFor(() => {
            expect(screen.getAllByText('Server lehnt die Zeile ab.').length).toBeGreaterThan(0);
        });
        expect(onBatchSave).toHaveBeenCalledWith(expect.arrayContaining([
            expect.objectContaining({id: 'p1', description: 'Geändert', price: 123456}),
        ]));
        // Nothing was discarded: the edit is still in its field, batch mode open.
        expect(container.querySelectorAll('input[placeholder="Optional – leer lassen"]')[0]).toHaveValue('Geändert');
        expect(screen.queryByRole('button', {name: /Massenbearbeitung/})).not.toBeInTheDocument();

        // A successful retry leaves batch mode.
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);
        await waitFor(() => expect(screen.getByRole('button', {name: /Massenbearbeitung/})).toBeInTheDocument());
    });

    it('asks before discarding changed batch edits and closes straight away when unchanged', async () => {
        const {container} = renderTable();
        await startBatchMode();

        const descriptionInput = container.querySelectorAll('input[placeholder="Optional – leer lassen"]')[0];
        fireEvent.change(descriptionInput, {target: {value: 'Verwerfen?'}});

        confirmMock.mockResolvedValueOnce(false);
        await userEvent.click(screen.getAllByRole('button', {name: 'Abbrechen'})[0]);
        await waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({confirmText: 'Verwerfen'}));
        // Declined: edits and batch mode survive.
        expect(container.querySelectorAll('input[placeholder="Optional – leer lassen"]')[0]).toHaveValue('Verwerfen?');
        expect(screen.queryByRole('button', {name: /Massenbearbeitung/})).not.toBeInTheDocument();

        await userEvent.click(screen.getAllByRole('button', {name: 'Abbrechen'})[0]);
        await waitFor(() => expect(screen.getByRole('button', {name: /Massenbearbeitung/})).toBeInTheDocument());
        expect(confirmMock).toHaveBeenCalledTimes(2);

        // Unchanged batch: cancel closes without asking.
        await startBatchMode();
        await userEvent.click(screen.getAllByRole('button', {name: 'Abbrechen'})[0]);
        await waitFor(() => expect(screen.getByRole('button', {name: /Massenbearbeitung/})).toBeInTheDocument());
        expect(confirmMock).toHaveBeenCalledTimes(2);
    });
});
