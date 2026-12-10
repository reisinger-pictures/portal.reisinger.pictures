import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { createElement, type DragEvent, type ReactNode } from 'react';
import { useProjectPdfDrop } from '../useProjectPdfDrop';
import { UIContext } from '../../ui/components/UIContext';

const { showToastMock } = vi.hoisted(() => ({ showToastMock: vi.fn() }));

vi.mock('../../ui/components/UIContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../ui/components/UIContext')>();
    return {
        ...actual,
        useUI: () => ({ showToast: showToastMock }),
    };
});

// useDocumentDrop reads the toast from the context directly (no-op without a
// provider); provide the same mock the mocked `useUI` returns.
const wrapper = ({children}: {children: ReactNode}) => createElement(
    UIContext.Provider,
    {value: {showToast: showToastMock, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn()}},
    children,
);

function dropEvent(file: File): DragEvent<HTMLElement> {
    return {
        preventDefault: vi.fn(),
        dataTransfer: { files: [file] },
    } as unknown as DragEvent<HTMLElement>;
}

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    });
}

function mockFetchResponse(response: unknown, ok = true) {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(response, ok ? 200 : 422)));
}

describe('useProjectPdfDrop', () => {
    beforeEach(() => {
        showToastMock.mockClear();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('extracts data and calls onExtracted for a valid pdf', async () => {
        const onExtracted = vi.fn();
        mockFetchResponse({ customer_name: 'Max', customer_email: 'max@x.de', items: [] });

        const { result } = renderHook(() => useProjectPdfDrop(onExtracted), {wrapper});
        const file = new File(['pdf'], 'offer.pdf', { type: 'application/pdf' });

        await act(async () => {
            await result.current.handleDrop(dropEvent(file));
        });

        expect(onExtracted).toHaveBeenCalledWith(expect.objectContaining({
            customer_name: 'Max',
            customer_email: 'max@x.de',
        }));
        expect(showToastMock).toHaveBeenCalledWith('success', expect.any(String));
    });

    it('skips extraction and shows an error toast when the endpoint fails', async () => {
        const onExtracted = vi.fn();
        mockFetchResponse({ error: 'Kein eingebettetes Angebot' }, false);

        const { result } = renderHook(() => useProjectPdfDrop(onExtracted), {wrapper});
        const file = new File(['pdf'], 'offer.pdf', { type: 'application/pdf' });

        await act(async () => {
            await result.current.handleDrop(dropEvent(file));
        });

        expect(onExtracted).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', 'Kein eingebettetes Angebot');
    });

    it('rejects non-pdf files without fetching and shows an error toast', async () => {
        const onExtracted = vi.fn();
        const mockFetch = vi.fn();
        vi.stubGlobal('fetch', mockFetch);

        const { result } = renderHook(() => useProjectPdfDrop(onExtracted), {wrapper});
        const file = new File(['txt'], 'note.txt', { type: 'text/plain' });

        await act(async () => {
            await result.current.handleDrop(dropEvent(file));
        });

        expect(onExtracted).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', expect.stringContaining('PDF'));
    });

    // #399/R6: the merged hook maps items/discounts for the board too — the
    // board handler may consume only the summary, nothing is discarded here.
    it('maps items and discounts through the shared extraction hook', async () => {
        const onExtracted = vi.fn();
        mockFetchResponse({
            customer_name: 'Max',
            items: [
                { type: 'item', description: 'Foto', notes: '', qty: 1, price: 5000 },
                { type: 'discount', description: 'Rabatt', notes: '', price: -1000 },
            ],
        });

        const { result } = renderHook(() => useProjectPdfDrop(onExtracted), {wrapper});
        const file = new File(['pdf'], 'offer.pdf', { type: 'application/pdf' });

        await act(async () => {
            await result.current.handleDrop(dropEvent(file));
        });

        expect(onExtracted).toHaveBeenCalledWith(expect.objectContaining({
            items: [{ type: 'item', description: 'Foto', notes: '', qty: 1, price: 50 }],
            discounts: [{ type: 'discount', description: 'Rabatt', notes: '', price: -10 }],
        }));
        expect(showToastMock).toHaveBeenCalledWith('success', 'Angebot erkannt – Kundenname und E-Mail vorbefüllt (neues Projekt in „Angebot“ prüfen)');
    });

    it('runs the picker path (handleFileUpload) through the same extraction', async () => {
        const onExtracted = vi.fn();
        const mockFetch = vi.fn().mockResolvedValue(jsonResponse({ customer_name: 'Max', items: [] }));
        vi.stubGlobal('fetch', mockFetch);

        const { result } = renderHook(() => useProjectPdfDrop(onExtracted), {wrapper});
        const file = new File(['pdf'], 'offer.pdf', { type: 'application/pdf' });
        const fileList = Object.create(FileList.prototype, {
            0: { value: file },
            length: { value: 1 },
        });
        Object.setPrototypeOf(fileList, FileList.prototype);
        const event = {
            target: { files: fileList, value: 'C:\\fakepath\\offer.pdf' },
            currentTarget: { files: fileList, value: 'C:\\fakepath\\offer.pdf' },
        } as unknown as React.ChangeEvent<HTMLInputElement>;

        await act(async () => {
            await result.current.handleFileUpload(event);
        });

        expect(mockFetch).toHaveBeenCalledTimes(1);
        expect(onExtracted).toHaveBeenCalledWith(expect.objectContaining({ customer_name: 'Max' }));
        expect(event.target.value).toBe('');
    });

    it('rejects an oversized pdf at the drop without fetching (#399/R7)', async () => {
        const onExtracted = vi.fn();
        const mockFetch = vi.fn();
        vi.stubGlobal('fetch', mockFetch);

        const { result } = renderHook(() => useProjectPdfDrop(onExtracted), {wrapper});
        const file = new File(['pdf'], 'offer.pdf', { type: 'application/pdf' });
        Object.defineProperty(file, 'size', { value: 10 * 1024 * 1024 + 1 });

        await act(async () => {
            await result.current.handleDrop(dropEvent(file));
        });

        expect(onExtracted).not.toHaveBeenCalled();
        expect(mockFetch).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', 'Die Datei ist zu groß. Maximal 10 MB erlaubt.');
    });
});