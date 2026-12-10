import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import { UIContext } from '../components/UIContext';
import ManagementProductsView from '../management/ManagementProductsView';

const PRODUCTS = [
    {id: 'p1', type: 'item', name: 'Teilstunde', description: 'Alt 1', price: 10000},
    {id: 'p2', type: 'item', name: 'Zusatzstunde', description: 'Alt 2', price: 20000},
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

    function renderView() {
        return renderWithProviders(
            <UIContext.Provider value={{
                showToast: showToastMock,
                confirm: vi.fn().mockResolvedValue(true),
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

        await userEvent.click(screen.getAllByRole('button', {name: /Batch Edit/})[0]);
        const descriptionInputs = container.querySelectorAll('input[placeholder="Optional"]');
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
        expect(container.querySelectorAll('input[placeholder="Optional"]')[1]).toHaveValue('Neu 2');
        expect(screen.getAllByRole('button', {name: 'Speichern'}).length).toBeGreaterThan(0);
    });

    it('meldet den vollen Erfolg nur, wenn jede Zeile gespeichert wurde', async () => {
        apiMutateMock.mockResolvedValue({});
        const {container} = renderView();

        await userEvent.click(screen.getAllByRole('button', {name: /Batch Edit/})[0]);
        const descriptionInputs = container.querySelectorAll('input[placeholder="Optional"]');
        fireEvent.change(descriptionInputs[0], {target: {value: 'Neu 1'}});
        await userEvent.click(screen.getAllByRole('button', {name: 'Speichern'})[0]);

        await waitFor(() => {
            expect(showToastMock).toHaveBeenCalledWith('success', 'Einträge erfolgreich aktualisiert');
        });
        await waitFor(() => expect(screen.getByRole('button', {name: /Batch Edit/})).toBeInTheDocument());
    });
});
