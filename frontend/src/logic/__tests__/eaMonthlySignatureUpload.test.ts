import {beforeEach, describe, expect, it, vi} from 'vitest';
import {createEaCorrectionDocument, type EaDocument} from '../useEa';
import {
    ensureSignableMonthlyDocument,
    findSignableMonthlyDocument,
    readMonthlySignatureFailure,
    resetSignableMonthlyDocumentCache,
    signableMonthlyDocumentName,
} from '../eaMonthlySignatureUpload';

vi.mock('../useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useEa')>();
    return {...actual, createEaCorrectionDocument: vi.fn()};
});

const documentRow = (overrides: Partial<EaDocument> = {}): EaDocument => ({
    id: 1,
    year: 2026,
    month: 5,
    receipt_no: null,
    original_name: 'Monatsbericht-2026-05.pdf',
    mime_type: 'application/pdf',
    size_bytes: 100,
    status: 'unsigned',
    sha256: 'a'.repeat(64),
    signed_at: null,
    signed_sha256: null,
    signed_storage_path: null,
    signed_size_bytes: null,
    linked_entry_ids: [],
    total_cents: null,
    allocated_cents: 0,
    remaining_cents: null,
    positions: [],
    ocr: null,
    ...overrides,
});

const created = documentRow({id: 42});

describe('eaMonthlySignatureUpload — reuse before creation (#309)', () => {
    beforeEach(() => {
        resetSignableMonthlyDocumentCache();
        vi.mocked(createEaCorrectionDocument).mockReset();
        vi.mocked(createEaCorrectionDocument).mockResolvedValue({document: created});
    });

    it('names the signable PDF exactly as the backend correction filename', () => {
        expect(signableMonthlyDocumentName(2026, 5)).toBe('Monatsbericht-2026-05.pdf');
        expect(signableMonthlyDocumentName(2027, 12)).toBe('Monatsbericht-2027-12.pdf');
    });

    it('reuses the newest unsigned monthly document and ignores signed or foreign names', () => {
        const older = documentRow({id: 2});
        const newest = documentRow({id: 9});
        const documents = [
            documentRow({id: 3, signed_at: '2026-05-31T10:00:00+02:00', status: 'signed'}),
            documentRow({id: 4, original_name: 'Monatsbericht-2026-06.pdf'}),
            older,
            newest,
        ];

        expect(findSignableMonthlyDocument(documents, 2026, 5)).toBe(newest);
    });

    it('does not create a document when an unsigned one is already present', async () => {
        const existing = documentRow({id: 7});

        await expect(ensureSignableMonthlyDocument([existing], 2026, 5)).resolves.toBe(existing);
        expect(createEaCorrectionDocument).not.toHaveBeenCalled();
    });

    it('creates one monthly correction when none is present', async () => {
        const result = await ensureSignableMonthlyDocument([], 2026, 5);

        expect(result).toBe(created);
        expect(createEaCorrectionDocument).toHaveBeenCalledExactlyOnceWith({kind: 'monthly', year: 2026, month: 5});
    });

    it('shares an in-flight creation across repeated clicks', async () => {
        const [first, second] = await Promise.all([
            ensureSignableMonthlyDocument([], 2026, 5),
            ensureSignableMonthlyDocument([], 2026, 5),
        ]);

        expect(first).toBe(created);
        expect(second).toBe(created);
        expect(createEaCorrectionDocument).toHaveBeenCalledTimes(1);
    });

    it('allows a retry after a failed creation', async () => {
        vi.mocked(createEaCorrectionDocument).mockRejectedValueOnce(new Error('netzwerk'));

        await expect(ensureSignableMonthlyDocument([], 2026, 5)).rejects.toThrow('netzwerk');
        await expect(ensureSignableMonthlyDocument([], 2026, 5)).resolves.toBe(created);
        expect(createEaCorrectionDocument).toHaveBeenCalledTimes(2);
    });

    it('maps the German server error and marks a missing marker for the download hint', () => {
        const failure = readMonthlySignatureFailure(
            {info: {error: 'Der Beleg-Marker fehlt in der hochgeladenen Datei.', reason: 'marker_missing'}},
            'Allgemeiner Fehler',
        );

        expect(failure).toEqual({
            message: 'Der Beleg-Marker fehlt in der hochgeladenen Datei.',
            needsSignableDownload: true,
        });
    });

    it('prefers field errors over the aggregate message and keeps the German text', () => {
        const failure = readMonthlySignatureFailure(
            Object.assign(new Error('Validation failed (and 1 more error)'), {
                info: {errors: {file: ['Bitte laden Sie eine PDF-Datei hoch.']}, message: 'Validation failed (and 1 more error)'},
            }),
            'Allgemeiner Fehler',
        );

        expect(failure.message).toBe('Bitte laden Sie eine PDF-Datei hoch.');
        expect(failure.message).not.toContain('and 1 more error');
        expect(failure.needsSignableDownload).toBe(false);
    });

    it('uses the fallback for an error without a body', () => {
        expect(readMonthlySignatureFailure('boom', 'Die Signatur konnte nicht hochgeladen werden.')).toEqual({
            message: 'Die Signatur konnte nicht hochgeladen werden.',
            needsSignableDownload: false,
        });
    });
});
