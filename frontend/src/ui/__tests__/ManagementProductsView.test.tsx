import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import { UIContext } from '../components/UIContext';
import ManagementProductsView from '../management/ManagementProductsView';

const PRODUCTS = [
    {id: 'p1', type: 'item', name: 'Teilstunde', description: 'Alt 1', price: 10000},
    {id: 'p2', type: 'item', name: 'Zusatzstunde', description: 'Alt 2', price: 20000},
    {id: 'p3', type: 'discount_fixed', name: 'Stammkundenrabatt', description: 'Alt 3', price: 2500},
];

const {apiMutateMock, showToastMock} = vi.hoisted(() => ({
    apiMutateMock: vi.fn(),
    showToastMock: vi.fn(),
}));

vi.mock('swr', () => ({
    default: () => ({
        data: PRODUCTS,
        error: null,
        isLoading: false,
        mutate: vi.fn(),
    }),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: apiMutateMock,
}));

describe('ManagementProductsView batch save (PR-03)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    function renderView(confirm = vi.fn().mockResolvedValue(true)) {
        return renderWithProviders(
            <UIContext.Provider value={{
                showToast: showToastMock,
                confirm,
                hasUnsavedChanges: false,
                setUnsavedChanges: vi.fn(),
            }}>
                <ManagementProductsView />
            </UIContext.Provider>,
        );
    }

    // PR-03 regression at the view level: with Promise.all the first failure
    // rejected the whole batch, the table closed anyway and the unsaved
    // edits were lost. Now every row settles independently, the partial
    // count is toasted and the failed row is reported back to the table.
    it('teilt einen Batch in gespeichert und fehlgeschlagen und hält den Batch-Modus offen', async () => {
        apiMutateMock.mockImplementation(async (url: string) => {
            if (url.endsWith('/p2')) throw new Error('Server lehnt die Zeile ab.');
            return {};
        });
        const {container} = renderView();

        await userEvent.click(screen.getAllByRole('button', {name: /Massenbearbeitung/})[0]);
        const descriptionInputs = container.querySelectorAll('input[placeholder="Optional – leer lassen"]');
        fireEvent.change(descriptionInputs[0], {target: {value: 'Neu 1'}});
        fireEvent.change(descriptionInputs[1], {target: {value: 'Neu 2'}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);

        await waitFor(() => {
            expect(screen.getAllByText('Server lehnt die Zeile ab.').length).toBeGreaterThan(0);
        });
        expect(showToastMock).toHaveBeenCalledWith(
            'error',
            '1 von 2 Einträgen gespeichert, 1 fehlgeschlagen. Bitte korrigieren Sie die markierten Zeilen.',
        );
        // Both edits were attempted with their own payload …
        expect(apiMutateMock).toHaveBeenCalledWith('/api/management/products/p1', 'PUT', expect.objectContaining({
            description: 'Neu 1',
            price: 10000,
        }));
        expect(apiMutateMock).toHaveBeenCalledWith('/api/management/products/p2', 'PUT', expect.objectContaining({
            description: 'Neu 2',
            price: 20000,
        }));
        // … and the batch is still open with the edits intact.
        expect(container.querySelectorAll('input[placeholder="Optional – leer lassen"]')[1]).toHaveValue('Neu 2');
        expect(screen.getAllByRole('button', {name: 'Speichern'}).length).toBeGreaterThan(0);
    });

    it('meldet den vollen Erfolg nur, wenn jede Zeile gespeichert wurde', async () => {
        apiMutateMock.mockResolvedValue({});
        const {container} = renderView();

        await userEvent.click(screen.getAllByRole('button', {name: /Massenbearbeitung/})[0]);
        const descriptionInputs = container.querySelectorAll('input[placeholder="Optional – leer lassen"]');
        fireEvent.change(descriptionInputs[0], {target: {value: 'Neu 1'}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);

        await waitFor(() => {
            expect(showToastMock).toHaveBeenCalledWith('success', 'Einträge erfolgreich aktualisiert');
        });
        // Two tables (items and discounts) now render their own batch toggle.
        await waitFor(() => expect(screen.getAllByRole('button', {name: /Massenbearbeitung/}).length).toBe(2));
    });

    // PR-11: grouping by type — items under Leistungen, discounts under Rabatte.
    it('groups items and discounts into their own tables', () => {
        renderView();
        expect(screen.getByText('Leistungen & Produkte')).toBeInTheDocument();
        expect(screen.getByText('Rabatte & Abzüge')).toBeInTheDocument();
        expect(screen.getAllByText('Teilstunde').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Stammkundenrabatt').length).toBeGreaterThan(0);
        expect(screen.getAllByText('Stammkundenrabatt').length).toBeGreaterThan(0);
    });

    // PR-11: deleting asks first and then calls DELETE for that product.
    it('deletes a product only after confirmation', async () => {
        apiMutateMock.mockResolvedValue({});
        const confirm = vi.fn().mockResolvedValue(true);
        renderView(confirm);

        await userEvent.click(screen.getAllByRole('button', {name: 'Löschen: Teilstunde'})[0]);

        await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Eintrag löschen?',
            confirmColor: 'error',
        })));
        await waitFor(() => expect(apiMutateMock).toHaveBeenCalledWith('/api/management/products/p1', 'DELETE'));
        expect(showToastMock).toHaveBeenCalledWith('success', 'Eintrag gelöscht');
    });

    it('does not delete when the confirmation is declined', async () => {
        const confirm = vi.fn().mockResolvedValue(false);
        renderView(confirm);

        await userEvent.click(screen.getAllByRole('button', {name: 'Löschen: Teilstunde'})[0]);

        await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Eintrag löschen?',
            confirmColor: 'error',
        })));
        expect(apiMutateMock).not.toHaveBeenCalledWith('/api/management/products/p1', 'DELETE');
    });

    // PR-11/PR-04: creating via the modal sends whole cents parsed from German text.
    it('creates a product with the parsed German price', async () => {
        apiMutateMock.mockResolvedValue({});
        renderView();

        await userEvent.click(screen.getByRole('button', {name: /Neuer Eintrag/}));
        await userEvent.type(screen.getByLabelText('Titel / Name'), 'Neue Leistung');
        await userEvent.type(screen.getByLabelText(/Standard-Wert/), '1.234,56');
        await userEvent.click(screen.getByRole('button', {name: 'Speichern'}));

        await waitFor(() => expect(apiMutateMock).toHaveBeenCalledWith(
            '/api/management/products',
            'POST',
            expect.objectContaining({name: 'Neue Leistung', price: 123456}),
        ));
    });
});
