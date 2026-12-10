import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { usePdfExtraction } from '../usePdfExtraction';

const {showToastMock} = vi.hoisted(() => ({showToastMock: vi.fn()}));

vi.mock('../../ui/components/UIContext', () => ({
    useUI: vi.fn(() => ({
        showToast: showToastMock,
    })),
}));

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function mockFetch(response: unknown, ok = true) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(response, ok ? 200 : 500)));
}

function mockFetchNetworkError() {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
}

function createMockFile(): File {
    return new File(['dummy content'], 'test.pdf', { type: 'application/pdf' });
}

function createMockChangeEvent(file: File): React.ChangeEvent<HTMLInputElement> {
    const fileList = Object.create(FileList.prototype, {
        0: { value: file },
        length: { value: 1 },
    });
    Object.setPrototypeOf(fileList, FileList.prototype);
    return {
        target: { files: fileList, value: '' },
        currentTarget: { files: fileList, value: '' },
    } as unknown as React.ChangeEvent<HTMLInputElement>;
}

function createEmptyChangeEvent(): React.ChangeEvent<HTMLInputElement> {
    return {
        target: { files: null as unknown as FileList, value: '' },
        currentTarget: { files: null as unknown as FileList, value: '' },
    } as unknown as React.ChangeEvent<HTMLInputElement>;
}

const mockApiResponse = {
    customer_name: 'Max Mustermann',
    customer_company: 'Firma GmbH',
    customer_email: 'max@test.com',
    customer_uid: 'ATU12345',
    terms_html: '<p>AGB</p>',
    items: [
        { type: 'item', description: 'Foto 1', notes: '', qty: 1, price: 5000 },
        { type: 'item', description: 'Foto 2', notes: '', qty: 2, price: 3000 },
        { type: 'discount', description: 'Rabatt', notes: '', price: -1000 },
    ],
};

describe('usePdfExtraction', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('returns isExtracting initially as false', () => {
        const onDataExtracted = vi.fn();
        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));
        expect(result.current.isExtracting).toBe(false);
    });

    it('calls fetch with FormData and processes response', async () => {
        const onDataExtracted = vi.fn();
        mockFetch(mockApiResponse);

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(fetch).toHaveBeenCalledWith('/api/management/invoices/extract-offer', expect.objectContaining({
            method: 'POST',
            headers: { 'Accept': 'application/json' },
            credentials: 'include',
        }));

        const callArgs = vi.mocked(fetch).mock.calls[0];
        expect(callArgs[1]!.body).toBeInstanceOf(FormData);

        expect(onDataExtracted).toHaveBeenCalledTimes(1);
        expect(onDataExtracted).toHaveBeenCalledWith({
            customer_name: 'Max Mustermann',
            customer_company: 'Firma GmbH',
            customer_street: '',
            customer_zip: '',
            customer_city: '',
            customer_country: '',
            customer_email: 'max@test.com',
            customer_uid: 'ATU12345',
            terms_html: '<p>AGB</p>',
            items: [
                { type: 'item', description: 'Foto 1', notes: '', qty: 1, price: 50 },
                { type: 'item', description: 'Foto 2', notes: '', qty: 2, price: 30 },
            ],
            discounts: [
                { type: 'discount', description: 'Rabatt', notes: '', price: -10 },
            ],
        });
    });

    it('restores fixed-point manual quantities as editor decimals', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({
            items: [{
                type: 'item',
                description: 'Teilstunde',
                notes: '',
                qty: 25,
                quantity_scale: 100,
                price: 1000,
            }],
        });

        const {result} = renderHook(() => usePdfExtraction(onDataExtracted));
        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).toHaveBeenCalledWith(expect.objectContaining({
            items: [{
                type: 'item',
                description: 'Teilstunde',
                notes: '',
                qty: 0.25,
                price: 10,
            }],
        }));
    });

    it('sets isExtracting true during request and false after', async () => {
        const onDataExtracted = vi.fn();

        let resolveFetch: (value: unknown) => void;
        vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise((resolve) => {
            resolveFetch = resolve;
        })));

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        let promise: Promise<void>;
        act(() => {
            promise = result.current.processPdfFile(createMockFile());
        });

        expect(result.current.isExtracting).toBe(true);

        await act(async () => {
            resolveFetch!(jsonResponse({ items: [] }));
            await promise!;
        });

        expect(result.current.isExtracting).toBe(false);
    });

    it('handles API error response correctly', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({ error: 'Ungültiges PDF-Format' }, false);

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).not.toHaveBeenCalled();
        expect(result.current.isExtracting).toBe(false);
    });

    it('handles network failure gracefully', async () => {
        const onDataExtracted = vi.fn();
        mockFetchNetworkError();

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).not.toHaveBeenCalled();
        expect(result.current.isExtracting).toBe(false);
    });

    // RE-09: Netzwerkfehler werden deutsch gemeldet, nie als rohes
    // 'Failed to fetch'; die Feldmeldung des Servers bleibt erhalten.
    it('maps a network failure to the German fallback toast (RE-09)', async () => {
        const onDataExtracted = vi.fn();
        mockFetchNetworkError();
        showToastMock.mockClear();

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));
        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(showToastMock).toHaveBeenCalledWith('error', 'Das Angebot konnte nicht gelesen werden.');
    });

    it('keeps the German server field message on a 422 (RE-09)', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({errors: {pdf: ['Die Datei ist kein gültiges PDF.']}}, false);
        showToastMock.mockClear();

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));
        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(showToastMock).toHaveBeenCalledWith('error', 'Die Datei ist kein gültiges PDF.');
        expect(onDataExtracted).not.toHaveBeenCalled();
    });

    // RE-09: eine leere Extraktion meldet keinen Erfolg.
    it('does not celebrate an empty extraction (RE-09)', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({items: []});
        showToastMock.mockClear();

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));
        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).toHaveBeenCalledTimes(1);
        expect(showToastMock).toHaveBeenCalledWith('info', 'Im Angebot wurden keine Daten gefunden, die übernommen werden konnten.');
        expect(showToastMock).not.toHaveBeenCalledWith('success', expect.anything());
    });

    it('handles empty items array', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({ items: [] });

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).toHaveBeenCalledWith(expect.objectContaining({
            items: [],
            discounts: [],
        }));
    });

    it('handles null/missing items in response', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({});

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).toHaveBeenCalledWith(expect.objectContaining({
            items: [],
            discounts: [],
        }));
    });

    it('handleFileUpload extracts file from change event and calls processPdfFile', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({ items: [] });

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        const file = createMockFile();
        await act(async () => {
            await result.current.handleFileUpload(createMockChangeEvent(file));
        });

        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('handleFileUpload does nothing when no file is selected', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({ items: [] });

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.handleFileUpload(createEmptyChangeEvent());
        });

        expect(fetch).not.toHaveBeenCalled();
    });

    it('clears input value after file upload', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({ items: [] });

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        const changeEvent = createMockChangeEvent(createMockFile());
        await act(async () => {
            await result.current.handleFileUpload(changeEvent);
        });

        expect(changeEvent.target.value).toBe('');
    });

    // #399/R6: `summary` is the explicit mapping for surfaces that only use
    // the customer fields — items/discounts are empty by contract there.
    it('summary mapping returns empty items/discounts explicitly', async () => {
        const onDataExtracted = vi.fn();
        mockFetch(mockApiResponse);

        const {result} = renderHook(() => usePdfExtraction(onDataExtracted, {mapping: 'summary'}));
        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).toHaveBeenCalledWith(expect.objectContaining({
            customer_name: 'Max Mustermann',
            items: [],
            discounts: [],
        }));
    });

    // #399/R7: the picker path is guarded before any request.
    it('rejects a non-pdf picker file without fetching', async () => {
        const onDataExtracted = vi.fn();
        const mockFetch = vi.fn();
        vi.stubGlobal('fetch', mockFetch);
        showToastMock.mockClear();

        const {result} = renderHook(() => usePdfExtraction(onDataExtracted));
        const file = new File(['txt'], 'note.txt', {type: 'text/plain'});
        await act(async () => {
            await result.current.handleFileUpload(createMockChangeEvent(file));
        });

        expect(mockFetch).not.toHaveBeenCalled();
        expect(onDataExtracted).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', 'Bitte lade eine gültige PDF-Datei hoch.');
    });

    it('rejects an oversized pdf without fetching', async () => {
        const onDataExtracted = vi.fn();
        const mockFetch = vi.fn();
        vi.stubGlobal('fetch', mockFetch);
        showToastMock.mockClear();

        const {result} = renderHook(() => usePdfExtraction(onDataExtracted));
        const file = createMockFile();
        Object.defineProperty(file, 'size', {value: 10 * 1024 * 1024 + 1});
        await act(async () => {
            await result.current.processPdfFile(file);
        });

        expect(mockFetch).not.toHaveBeenCalled();
        expect(onDataExtracted).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', 'Die Datei ist zu groß. Maximal 10 MB erlaubt.');
    });

    it('processPdfFile throws error with data.message when res.ok is false', async () => {
        const onDataExtracted = vi.fn();
        mockFetch({ message: 'Serverfehler' }, false);

        const { result } = renderHook(() => usePdfExtraction(onDataExtracted));

        await act(async () => {
            await result.current.processPdfFile(createMockFile());
        });

        expect(onDataExtracted).not.toHaveBeenCalled();
    });
});
