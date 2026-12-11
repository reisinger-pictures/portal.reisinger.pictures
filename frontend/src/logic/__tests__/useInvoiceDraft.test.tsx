import {afterEach, beforeEach, describe, it, expect, vi} from 'vitest';
import {renderHook, act} from '@testing-library/react';
import {useInvoiceDraft, isEmptyRow} from '../useInvoiceDraft';
import {UIContext} from '../../ui/components/UIContext';
import {StrictMode, type FormEvent, type ReactNode} from 'react';
import type {UIContextType} from '../../ui/components/UIContext';
import {apiDownload, type InvoiceItem, type InvoiceDiscount} from '../../api';
import {useEaNextInvoiceNumber} from '../useEa';
import {useAuth, type AuthMeUser} from '../useAuth';
import {loadManualInvoiceDraft, manualInvoiceDraftStorageKey} from '../manualInvoiceDraft';
import {localTodayIsoDate} from '../eaInputGuards';

vi.mock('../../api', async importOriginal => {
    const actual = await importOriginal<typeof import('../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

// #292: die Vorschau wird wie in den useEa-Dialogtests über den Hook gemockt;
// der eigentliche SWR-Request ist hier nicht Gegenstand des Tests.
vi.mock('../useEa', () => ({
    useEaNextInvoiceNumber: vi.fn(),
}));

vi.mock('../useAuth', () => ({
    useAuth: vi.fn(),
}));

const previewMutate = vi.fn();

function nextNumberResult(number?: string, error?: Error): ReturnType<typeof useEaNextInvoiceNumber> {
    return {
        data: number === undefined ? undefined : {invoice_number: number},
        error,
        isLoading: false,
        mutate: previewMutate,
    } as unknown as ReturnType<typeof useEaNextInvoiceNumber>;
}

beforeEach(() => {
    localStorage.clear();
    vi.mocked(useAuth).mockReturnValue({
        user: {id: 'draft-user'} as unknown as AuthMeUser,
        isLoading: false,
        isError: undefined,
        login: vi.fn(),
        register: vi.fn(),
        logout: vi.fn(),
        mutate: vi.fn(),
    });
    vi.mocked(useEaNextInvoiceNumber).mockImplementation(year => nextNumberResult(`R-${year}-004`));
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const noopToast: UIContextType = {
    showToast: () => {},
    confirm: () => Promise.resolve(false),
    hasUnsavedChanges: false,
    setUnsavedChanges: () => {},
};

function createWrapper(value: UIContextType = noopToast) {
    return function Wrapper({children}: {children: ReactNode}) {
        return (
            <UIContext.Provider value={value}>
                {children}
            </UIContext.Provider>
        );
    };
}

function stubDownload(filename: string) {
    vi.mocked(apiDownload).mockResolvedValue({
        blob: new Blob(['invoice'], {type: 'application/pdf'}),
        filename,
    });
    vi.stubGlobal('URL', {createObjectURL: vi.fn(() => 'blob:invoice')});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
}

const emptyRow: InvoiceItem = {type: 'item', description: '', notes: '', qty: 1, price: 0};
const filledRow: InvoiceItem = {type: 'item', description: 'Leistung A', notes: '', qty: 2, price: 5000};
const anotherFilledRow: InvoiceItem = {type: 'item', description: 'Leistung B', notes: 'Notiz', qty: 1, price: 3000};
const discountRow: InvoiceDiscount = {type: 'discount_fixed', description: 'Rabatt', notes: '', price: 1000};

// ---------------------------------------------------------------------------
// isEmptyRow pure helper
// ---------------------------------------------------------------------------
describe('isEmptyRow', () => {
    it('returns true for a default empty placeholder row', () => {
        expect(isEmptyRow(emptyRow)).toBe(true);
    });

    it('returns true when description has whitespace only', () => {
        expect(isEmptyRow({...emptyRow, description: '   '})).toBe(true);
    });

    it('returns true when notes has whitespace only', () => {
        expect(isEmptyRow({...emptyRow, notes: '   '})).toBe(true);
    });

    it('returns false when description is non-empty', () => {
        expect(isEmptyRow(filledRow)).toBe(false);
    });

    it('returns false when notes are non-empty', () => {
        expect(isEmptyRow({...emptyRow, notes: 'irgendwas'})).toBe(false);
    });

    it('returns false for a non-item type (e.g. discount)', () => {
        expect(isEmptyRow({type: 'discount_fixed', description: '', notes: '', qty: 1, price: 0} as InvoiceItem)).toBe(true);
    });

    it('returns false when qty differs from default 1', () => {
        expect(isEmptyRow({...emptyRow, qty: 2})).toBe(false);
    });

    it('returns false when price differs from default 0', () => {
        expect(isEmptyRow({...emptyRow, price: 100})).toBe(false);
    });
});

// ---------------------------------------------------------------------------
// loadExtractedData
// ---------------------------------------------------------------------------
describe('loadExtractedData', () => {
    it('sets a single empty row when data.items is empty', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                items: [],
                discounts: [],
            });
        });

        expect(result.current.items).toHaveLength(1);
        expect(isEmptyRow(result.current.items[0])).toBe(true);
    });

    it('filters out empty rows from data.items', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                items: [emptyRow, filledRow, emptyRow, anotherFilledRow],
                discounts: [],
            });
        });

        // Both empty rows should be removed; only the two non-empty items remain
        expect(result.current.items).toHaveLength(2);
        expect(result.current.items[0]).toEqual(filledRow);
        expect(result.current.items[1]).toEqual(anotherFilledRow);
    });

    it('keeps normal (non-empty) items unchanged', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                items: [filledRow, anotherFilledRow],
                discounts: [],
            });
        });

        expect(result.current.items).toHaveLength(2);
        expect(result.current.items[0]).toEqual(filledRow);
        expect(result.current.items[1]).toEqual(anotherFilledRow);
    });

    it('removes empty rows from a mixed items list', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                items: [emptyRow, filledRow, emptyRow, emptyRow, anotherFilledRow, emptyRow],
                discounts: [],
            });
        });

        // Only the two non-empty items should survive
        expect(result.current.items).toHaveLength(2);
        expect(result.current.items[0]).toEqual(filledRow);
        expect(result.current.items[1]).toEqual(anotherFilledRow);
    });

    it('falls back to single empty row when all items are empty rows', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                items: [emptyRow, {...emptyRow, description: '   '}, emptyRow],
                discounts: [],
            });
        });

        // All were empty → single empty fallback row
        expect(result.current.items).toHaveLength(1);
        expect(isEmptyRow(result.current.items[0])).toBe(true);
    });

    it('preserves discounts passed as data', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                items: [filledRow],
                discounts: [discountRow],
            });
        });

        expect(result.current.discounts).toHaveLength(1);
        expect(result.current.discounts[0]).toEqual(discountRow);
    });

    it('updates formData fields from extracted data', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.loadExtractedData({
                customer_name: 'Max Mustermann',
                customer_company: 'Firma GmbH',
                customer_street: 'Musterstr. 1',
                customer_zip: '12345',
                customer_city: 'Musterstadt',
                customer_country: 'DE',
                customer_email: 'max@example.com',
                customer_uid: 'DE123456789',
                terms_html: '<p>Zahlungsbedingungen</p>',
                items: [filledRow],
                discounts: [],
            });
        });

        expect(result.current.formData.customer_name).toBe('Max Mustermann');
        expect(result.current.formData.customer_company).toBe('Firma GmbH');
        expect(result.current.formData.customer_street).toBe('Musterstr. 1');
        expect(result.current.formData.customer_zip).toBe('12345');
        expect(result.current.formData.customer_city).toBe('Musterstadt');
        expect(result.current.formData.customer_country).toBe('DE');
        expect(result.current.formData.customer_email).toBe('max@example.com');
        expect(result.current.formData.customer_uid).toBe('DE123456789');
        expect(result.current.formData.terms_html).toBe('<p>Zahlungsbedingungen</p>');
    });

    // RE-09: eine Extraktion mit fehlenden Feldern/Zeilen löscht nichts, was
    // bereits getippt wurde — nur nicht-leere Werte werden übernommen.
    it('preserves typed recipient fields and items when the extraction is partial (RE-09)', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => {
            result.current.handleUpdateField('customer_name', 'Getippter Name');
            result.current.handleUpdateField('customer_company', 'Getippte Firma');
            result.current.handleItemChange(0, 'description', 'Getippte Leistung');
        });

        act(() => {
            result.current.loadExtractedData({
                customer_name: '',
                customer_company: 'Extrahierte Firma',
                items: [],
                discounts: [],
            });
        });

        expect(result.current.formData.customer_name).toBe('Getippter Name');
        expect(result.current.formData.customer_company).toBe('Extrahierte Firma');
        expect(result.current.items).toHaveLength(1);
        expect(result.current.items[0]?.description).toBe('Getippte Leistung');
    });
});

describe('manual invoice serialization', () => {
    it('sends a quarter quantity as explicit hundredths', async () => {
        vi.mocked(apiDownload).mockResolvedValue({
            blob: new Blob(['invoice'], {type: 'application/pdf'}),
            filename: null,
        });
        vi.stubGlobal('URL', {createObjectURL: vi.fn(() => 'blob:invoice')});
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => {
            result.current.loadExtractedData({
                items: [{...filledRow, qty: 0.25}],
                discounts: [],
            });
        });

        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        const request = vi.mocked(apiDownload).mock.calls[0]?.[1];
        if (!request || typeof request.body !== 'string') {
            throw new Error('Manual invoice request body was not captured.');
        }
        const payload = JSON.parse(request.body) as {items: Array<{qty: number; quantity_scale: number}>};
        expect(payload.items[0]).toEqual(expect.objectContaining({
            qty: 25,
            quantity_scale: 100,
        }));
    });
});

describe('item move dirty state', () => {
    it('marks a clean item move only once in StrictMode', async () => {
        vi.mocked(apiDownload).mockResolvedValue({
            blob: new Blob(['invoice'], {type: 'application/pdf'}),
            filename: null,
        });
        vi.stubGlobal('URL', {createObjectURL: vi.fn(() => 'blob:invoice')});
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        const setUnsavedChanges = vi.fn();
        const value: UIContextType = {...noopToast, setUnsavedChanges};
        const wrapper = ({children}: {children: ReactNode}) => (
            <StrictMode>
                <UIContext.Provider value={value}>{children}</UIContext.Provider>
            </StrictMode>
        );
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper});

        act(() => {
            result.current.loadExtractedData({items: [filledRow, anotherFilledRow], discounts: []});
        });
        // The successful download is the public clean-state reset; the move below is the
        // first dirty operation after that reset.
        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        expect(result.current.items).toEqual([filledRow, anotherFilledRow]);
        expect(result.current.isDirty).toBe(false);
        setUnsavedChanges.mockClear();

        act(() => { result.current.moveItemDown(0); });

        expect(result.current.items).toEqual([anotherFilledRow, filledRow]);
        expect(result.current.isDirty).toBe(true);
        expect(setUnsavedChanges).toHaveBeenCalledTimes(1);
        expect(setUnsavedChanges).toHaveBeenCalledWith(true);
    });
});

describe('invoice number preview (#292)', () => {
    const currentYear = new Date().getFullYear();

    it('shows the server-suggested number without reserving it', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(currentYear);
        expect(result.current.formData.invoice_number).toBe(`R-${currentYear}-004`);
        // Ein Öffnen des Formulars löst weder einen Download noch eine
        // Revalidierung (und damit keine Reservierung) aus.
        expect(apiDownload).not.toHaveBeenCalled();
        expect(previewMutate).not.toHaveBeenCalled();
    });

    it('never overwrites a manually edited number when the preview refreshes', () => {
        const {result, rerender} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        expect(result.current.formData.invoice_number).toBe(`R-${currentYear}-004`);

        act(() => { result.current.handleUpdateField('invoice_number', 'MEINE-NR'); });
        expect(result.current.formData.invoice_number).toBe('MEINE-NR');

        vi.mocked(useEaNextInvoiceNumber).mockReturnValue(nextNumberResult(`R-${currentYear}-005`));
        rerender();

        expect(result.current.formData.invoice_number).toBe('MEINE-NR');
    });

    it('treats an invoice number passed to handleMultiUpdate as user input', () => {
        const {result, rerender} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => { result.current.handleMultiUpdate({customer_name: 'Kunde', invoice_number: 'EIGENE-001'}); });
        expect(result.current.formData.invoice_number).toBe('EIGENE-001');

        vi.mocked(useEaNextInvoiceNumber).mockReturnValue(nextNumberResult(`R-${currentYear}-005`));
        rerender();

        expect(result.current.formData.invoice_number).toBe('EIGENE-001');
    });

    it('refreshes the suggestion when the invoice date changes year', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(currentYear);
        expect(result.current.formData.invoice_number).toBe(`R-${currentYear}-004`);

        act(() => { result.current.handleUpdateField('date', '2027-03-04'); });

        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(2027);
        expect(result.current.formData.invoice_number).toBe('R-2027-004');
        expect(previewMutate).not.toHaveBeenCalled();
    });

    it('falls back to the current year for an empty or invalid date', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        act(() => { result.current.handleMultiUpdate({date: ''}); });
        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(currentYear);

        act(() => { result.current.handleMultiUpdate({date: 'kein-datum'}); });
        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(currentYear);
    });

    it('does not apply a preview that failed to load', () => {
        // RE-10: kein Zufalls-Fallback und keine falsche Server-Nummer —
        // das Feld bleibt leer, bis eine eigene Nummer getippt wird.
        vi.mocked(useEaNextInvoiceNumber).mockReturnValue(
            nextNumberResult(`R-${currentYear}-004`, new Error('preview failed')),
        );
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        expect(result.current.formData.invoice_number).toBe('');
        expect(result.current.invoiceNumberPreviewFailed).toBe(true);

        act(() => { result.current.handleUpdateField('invoice_number', 'EIGENE-001'); });
        expect(result.current.formData.invoice_number).toBe('EIGENE-001');
    });

    it('ignores the server preview for offers and keeps the A- suggestion', () => {
        const {result, rerender} = renderHook(() => useInvoiceDraft('offer'), {wrapper: createWrapper()});
        // Der Hook läuft unbedingt, sein Ergebnis wird für Angebote ignoriert.
        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(currentYear);
        const offerNumber = result.current.formData.invoice_number;
        expect(offerNumber).toMatch(/^A-\d{4}-\d{3}$/);

        vi.mocked(useEaNextInvoiceNumber).mockReturnValue(nextNumberResult(`R-${currentYear}-004`));
        rerender();

        expect(result.current.formData.invoice_number).toBe(offerNumber);
    });
});

describe('invoice draft persistence (RE-16)', () => {
    it('offers restore for a user-scoped draft and refreshes rather than restoring a stale number preview', () => {
        const {result, unmount} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        expect(result.current.isDraftReady).toBe(true);

        act(() => {
            result.current.handleUpdateField('customer_name', 'Max Mustermann');
        });

        const key = manualInvoiceDraftStorageKey({brand: 'rp', userId: 'draft-user'}, 'invoice');
        const saved = loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice');
        expect(saved?.formData.customer_name).toBe('Max Mustermann');
        expect(saved?.formData.invoice_number).toBe('');
        expect(localStorage.getItem(key)).not.toBeNull();
        unmount();

        vi.mocked(useEaNextInvoiceNumber).mockImplementation(year => nextNumberResult(`R-${year}-999`));
        const restored = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});

        expect(restored.result.current.isDraftReady).toBe(true);
        expect(restored.result.current.hasPendingDraft).toBe(true);
        expect(restored.result.current.isDirty).toBe(false);
        expect(restored.result.current.formData.customer_name).toBe('');

        act(() => restored.result.current.restoreSavedDraft());

        expect(restored.result.current.hasPendingDraft).toBe(false);
        expect(restored.result.current.isDirty).toBe(true);
        expect(restored.result.current.formData.customer_name).toBe('Max Mustermann');
        expect(restored.result.current.formData.invoice_number).toBe(`R-${new Date().getFullYear()}-999`);
        expect(apiDownload).not.toHaveBeenCalled();
    });

    it('discards the pending draft without restoring its contents', () => {
        const {result, unmount} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => result.current.handleUpdateField('customer_name', 'Max Mustermann'));
        unmount();

        const pending = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        expect(pending.result.current.hasPendingDraft).toBe(true);

        act(() => pending.result.current.discardSavedDraft());

        expect(pending.result.current.hasPendingDraft).toBe(false);
        expect(pending.result.current.formData.customer_name).toBe('');
        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')).toBeNull();
    });

    it('preserves a manually entered number but clears persisted drafts after successful generation', async () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => {
            result.current.handleUpdateField('invoice_number', 'EIGENE-2026-01');
            result.current.handleItemChange(0, 'description', 'Leistung A');
        });

        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')
            ?.formData.invoice_number).toBe('EIGENE-2026-01');

        stubDownload('EIGENE-2026-01.pdf');
        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')).toBeNull();

        act(() => {
            result.current.handleUpdateField('customer_name', 'Nach PDF geändert');
        });
        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')).toBeNull();
    });
});

// #404: ein Zukunfts-Rechnungsdatum blockiert das Formular; die deutsche
// 422-Feldmeldung des Servers wird unverändert als Toast gezeigt.
describe('future invoice date (#404)', () => {
    const isoLocal = (date: Date): string => {
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${date.getFullYear()}-${month}-${day}`;
    };

    it('blocks a future date and allows today', () => {
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => {
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });
        expect(result.current.isFormValid).toBe(true);

        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        act(() => { result.current.handleUpdateField('date', isoLocal(tomorrow)); });
        expect(result.current.isFormValid).toBe(false);

        act(() => { result.current.handleUpdateField('date', localTodayIsoDate()); });
        expect(result.current.isFormValid).toBe(true);
    });

    it('shows the German 422 field message unchanged', async () => {
        const showToast = vi.fn();
        const value: UIContextType = {...noopToast, showToast};
        const wrapper = ({children}: {children: ReactNode}) => (
            <UIContext.Provider value={value}>{children}</UIContext.Provider>
        );
        vi.mocked(apiDownload).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {date: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper});
        act(() => {
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });

        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        expect(showToast).toHaveBeenCalledWith('error', 'Das Datum darf nicht in der Zukunft liegen.');
    });
});

// RE-10: Reservierung erst beim Generieren. Die Vorschau bleibt ein
// unverbindlicher Vorschlag; nach dem Download ist die gedruckte
// Nummer fest und das Feld gesperrt. Markiert der Server die Vorschau
// als vergeben (zweite Sitzung), druckt er die nächste freie Nummer —
// der Hook übernimmt sie aus dem Dateinamen und meldet sie sichtbar.
describe('invoice number reservation (RE-10)', () => {
    const currentYear = new Date().getFullYear();

    it('marks the suggested number as reserved after generation and locks the field', async () => {
        stubDownload(`R-${currentYear}-004.pdf`);
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => {
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });
        expect(result.current.isInvoiceNumberReserved).toBe(false);

        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        // Die Anfrage war als Vorschau markiert.
        const request = vi.mocked(apiDownload).mock.calls[0]?.[1];
        if (!request || typeof request.body !== 'string') {
            throw new Error('Manual invoice request body was not captured.');
        }
        expect(JSON.parse(request.body) as {invoice_number_is_suggestion?: boolean})
            .toEqual(expect.objectContaining({invoice_number_is_suggestion: true}));

        expect(result.current.reservedInvoiceNumber).toBe(`R-${currentYear}-004`);
        expect(result.current.isInvoiceNumberReserved).toBe(true);
        expect(result.current.formData.invoice_number).toBe(`R-${currentYear}-004`);

        act(() => { result.current.handleUpdateField('invoice_number', 'UMSCHREIBEN'); });
        expect(result.current.formData.invoice_number).toBe(`R-${currentYear}-004`);
    });

    it('shows the German notice when the server renumbered a taken suggestion', async () => {
        stubDownload(`R-${currentYear}-005.pdf`);
        const showToast = vi.fn();
        const value: UIContextType = {...noopToast, showToast};
        const wrapper = ({children}: {children: ReactNode}) => (
            <UIContext.Provider value={value}>{children}</UIContext.Provider>
        );
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper});
        act(() => {
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });

        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        expect(result.current.reservedInvoiceNumber).toBe(`R-${currentYear}-005`);
        expect(result.current.formData.invoice_number).toBe(`R-${currentYear}-005`);
        expect(showToast).toHaveBeenCalledWith(
            'info',
            `Die Nummer R-${currentYear}-004 war bereits vergeben; die Rechnung wurde mit R-${currentYear}-005 erstellt.`,
        );
    });

    it('does not flag a manually typed number as a suggestion', async () => {
        stubDownload('EIGENE-001.pdf');
        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => {
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });
        act(() => { result.current.handleUpdateField('invoice_number', 'EIGENE-001'); });

        const event = {preventDefault: vi.fn()} as unknown as FormEvent;
        await act(async () => {
            await result.current.handleDownload(event);
        });

        const request = vi.mocked(apiDownload).mock.calls[0]?.[1];
        if (!request || typeof request.body !== 'string') {
            throw new Error('Manual invoice request body was not captured.');
        }
        expect(JSON.parse(request.body) as {invoice_number_is_suggestion?: boolean})
            .toEqual(expect.objectContaining({invoice_number: 'EIGENE-001'}));
        expect((JSON.parse(request.body) as {invoice_number_is_suggestion?: boolean}).invoice_number_is_suggestion)
            .toBeUndefined();
        expect(result.current.reservedInvoiceNumber).toBe('EIGENE-001');
    });
});

// RE-16: die Vorschau ist ein reiner Lesevorgang — sie ruft den
// Preview-Endpunkt mit demselben Payload wie das Erzeugen, öffnet das
// PDF in einem neuen Tab und lässt Dirty-Status, gespeicherten Entwurf
// und Reservierungsstatus unverändert.
describe('manual invoice preview (RE-16)', () => {
    function stubPreviewWindow() {
        const previewLocation = {href: ''};
        const close = vi.fn();
        const previewWindow = {location: previewLocation, close} as unknown as Window;
        const open = vi.spyOn(window, 'open').mockImplementation(() => previewWindow);
        return {open, previewLocation, close};
    }

    it('calls the preview endpoint, opens the blob in a new tab and keeps dirty state and draft', async () => {
        const createObjectURL = vi.fn(() => 'blob:preview');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', {createObjectURL, revokeObjectURL});
        const {open, previewLocation} = stubPreviewWindow();
        vi.mocked(apiDownload).mockResolvedValue({
            blob: new Blob(['pdf'], {type: 'application/pdf'}),
            filename: 'Vorschau-R-2026-004.pdf',
        });

        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper: createWrapper()});
        act(() => {
            result.current.handleUpdateField('customer_name', 'Max Mustermann');
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });
        expect(result.current.isDirty).toBe(true);
        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')).not.toBeNull();

        await act(async () => {
            await result.current.handlePreview();
        });

        expect(open).toHaveBeenCalledWith('', '_blank');
        expect(vi.mocked(apiDownload).mock.calls[0]?.[0]).toBe('/api/management/invoices/manual/preview');
        const request = vi.mocked(apiDownload).mock.calls[0]?.[1];
        if (!request || typeof request.body !== 'string') {
            throw new Error('Manual invoice preview request body was not captured.');
        }
        // Gleicher Payload wie beim Erzeugen, inklusive Vorschau-Flag.
        expect(JSON.parse(request.body) as {invoice_number_is_suggestion?: boolean})
            .toEqual(expect.objectContaining({invoice_number_is_suggestion: true}));

        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(previewLocation.href).toBe('blob:preview');
        // Nicht sofort widerrufen — der neue Tab muss das PDF laden können.
        expect(revokeObjectURL).not.toHaveBeenCalled();

        expect(result.current.isDirty).toBe(true);
        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')).not.toBeNull();
        expect(result.current.reservedInvoiceNumber).toBeNull();
        expect(result.current.isInvoiceNumberReserved).toBe(false);
        expect(result.current.isGenerating).toBe(false);
    });

    it('closes the preview tab and shows the German server message on error, keeping dirty state and draft', async () => {
        vi.stubGlobal('URL', {createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn()});
        const {close} = stubPreviewWindow();
        const takenMessage = 'Die Rechnungsnummer R-2026-004 ist bereits vergeben. Bitte eine andere Nummer verwenden.';
        vi.mocked(apiDownload).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {invoice_number: [takenMessage]}}},
        ));
        const showToast = vi.fn();
        const value: UIContextType = {...noopToast, showToast};
        const wrapper = ({children}: {children: ReactNode}) => (
            <UIContext.Provider value={value}>{children}</UIContext.Provider>
        );

        const {result} = renderHook(() => useInvoiceDraft('invoice'), {wrapper});
        act(() => {
            result.current.handleUpdateField('customer_name', 'Max Mustermann');
            result.current.loadExtractedData({items: [filledRow], discounts: []});
        });

        await act(async () => {
            await result.current.handlePreview();
        });

        expect(close).toHaveBeenCalledTimes(1);
        expect(showToast).toHaveBeenCalledWith('error', takenMessage);
        expect(result.current.isDirty).toBe(true);
        expect(loadManualInvoiceDraft({brand: 'rp', userId: 'draft-user'}, 'invoice')).not.toBeNull();
        expect(result.current.reservedInvoiceNumber).toBeNull();
        expect(result.current.isGenerating).toBe(false);
    });
});
