import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderHook, waitFor} from '@testing-library/react';
import {createElement, type ReactNode} from 'react';
import {
    classifyEaIntakeFile,
    revalidateEa,
    takeOverEaInvoice,
    type EaDocument,
    type EaIntakeDecision,
} from '../useEa';
import {EA_DOCUMENT_MAX_BYTES, readIntakeError, useEaDocumentIntake} from '../useEaDocumentIntake';
import {I18nProvider} from '../I18nProvider';
import {UIContext, type UIContextType} from '../../ui/components/UIContext';

vi.mock('../useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useEa')>();
    return {
        ...actual,
        classifyEaIntakeFile: vi.fn(),
        takeOverEaInvoice: vi.fn(),
        revalidateEa: vi.fn(),
    };
});

const showToast = vi.fn();
const uiValue = {
    confirm: vi.fn(),
    showToast,
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
} satisfies UIContextType;

const wrapper = ({children}: {children: ReactNode}) => createElement(
    I18nProvider,
    null,
    createElement(UIContext.Provider, {value: uiValue}, children),
);

const pdf = () => new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'});

const invoice: EaIntakeDecision = {
    kind: 'manual_invoice',
    invoice_number: 'R-2026-301',
    date: '2026-04-14',
    amount_cents: 14900,
    brand: 'rp',
};

const preview: EaIntakeDecision = {
    kind: 'preview',
    filename: 'beleg.png',
    mime: 'image/png',
    size: 123,
    booking_source: null,
    suggestions: {
        is_suggestion: true,
        status: 'ok',
        reason: null,
        amount_cents: 1234,
        date: '2026-04-14',
        external_receipt_no: 'R-1',
    },
};

const signed: EaIntakeDecision = {
    kind: 'signed_document',
    reason: 'fremder Beleg: Diese Datei ist ein signiertes Portal-Dokument und keine Rechnung.',
    fingerprint: {
        kind: 'monthly',
        year: 2026,
        month: 4,
        sha256: 'abc123',
        pre_marker_sha256: 'def456',
    },
};

const document = (id: number, sha256: string): EaDocument => ({
    id,
    sha256,
    original_name: 'Monatsbericht-2026-04.pdf',
    signed_at: null,
} as EaDocument);

function setup(documents: EaDocument[] = []) {
    const onPreview = vi.fn();
    const onBooked = vi.fn();
    const rendered = renderHook(
        () => useEaDocumentIntake({documents, onPreview, onBooked}),
        {wrapper},
    );
    return {...rendered, onPreview, onBooked};
}

beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, 'createObjectURL', {value: vi.fn(() => 'blob:intake'), configurable: true});
    Object.defineProperty(URL, 'revokeObjectURL', {value: vi.fn(), configurable: true});
    vi.mocked(classifyEaIntakeFile).mockResolvedValue(preview);
    vi.mocked(takeOverEaInvoice).mockResolvedValue({
        status: 'booked', entry_id: 1, document_id: 2, invoice_number: 'R-2026-301',
        amount_cents: 14900, year: 2026, month: 4, day: 14,
    });
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
});

describe('useEaDocumentIntake · Routing (D-132)', () => {
    it('übernimmt einen markierten Rechnungsmarker, meldet Erfolg und revalidiert', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(invoice);
        const {result, onPreview, onBooked} = setup();

        await result.current.start(pdf());

        expect(takeOverEaInvoice).toHaveBeenCalledTimes(1);
        expect(onPreview).not.toHaveBeenCalled();
        expect(onBooked).toHaveBeenCalledTimes(1);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(showToast).toHaveBeenCalledWith('success', 'Die Rechnung R-2026-301 wurde als Einnahme gebucht.');
    });

    it('unterscheidet ein Replay von einer neuen Buchung', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(invoice);
        vi.mocked(takeOverEaInvoice).mockResolvedValue({
            status: 'replay', entry_id: 1, document_id: 2, invoice_number: 'R-2026-301',
            amount_cents: 14900, year: 2026, month: 4, day: 14,
        });
        const {result} = setup();

        await result.current.start(pdf());

        expect(showToast).toHaveBeenCalledWith('success', 'Die Rechnung R-2026-301 war bereits gebucht. Es wurde nichts geändert.');
        expect(revalidateEa).toHaveBeenCalledTimes(1);
    });

    it('zeigt die deutsche 422-Ursache und bucht nichts', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(invoice);
        const cause = Object.assign(new Error('Der Monat 04/2026 ist abgeschlossen und kann keine neue Rechnungsbuchung aufnehmen.'), {
            info: {error: 'Der Monat 04/2026 ist abgeschlossen und kann keine neue Rechnungsbuchung aufnehmen.'},
            status: 422,
        });
        vi.mocked(takeOverEaInvoice).mockRejectedValue(cause);
        const {result, onPreview} = setup();

        await result.current.start(pdf());

        expect(showToast).toHaveBeenCalledWith('error', 'Der Monat 04/2026 ist abgeschlossen und kann keine neue Rechnungsbuchung aufnehmen.');
        await waitFor(() => expect(result.current.error).toContain('abgeschlossen'));
        expect(onPreview).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
    });

    it('öffnet einen unbekannten Upload nur als Vorschau ohne jeden Schreibzugriff', async () => {
        const {result, onPreview} = setup();

        await result.current.start(pdf());

        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(onPreview).toHaveBeenCalledTimes(1);
        expect(onPreview.mock.calls[0][0]).toMatchObject({
            suggestions: {amount_cents: 1234, date: '2026-04-14', external_receipt_no: 'R-1'},
            signedDocumentId: null,
        });
    });

    it('erkennt ein signiertes Dokument und findet den passenden noch nicht signierten Beleg', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(signed);
        const {result, onPreview} = setup([
            document(7, 'other'),
            document(42, 'def456'),
            document(99, 'abc123'),
        ]);

        await result.current.start(pdf());

        expect(onPreview).toHaveBeenCalledTimes(1);
        expect(onPreview.mock.calls[0][0].signedDocumentId).toBe(42);
        expect(onPreview.mock.calls[0][0].fingerprint).toMatchObject({kind: 'monthly', year: 2026, month: 4});
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
    });

    it('findet den Signatur-Beleg auch über Art, Jahr und Monat', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(signed);
        const {result, onPreview} = setup([document(55, 'unrelated')]);

        await result.current.start(pdf());

        expect(onPreview.mock.calls[0][0].signedDocumentId).toBe(55);
    });

    it('lehnt eine unzulässige Datei mit deutschem Hinweis ohne API ab', async () => {
        const {result, onPreview} = setup();
        const text = new File(['hello'], 'notizen.txt', {type: 'text/plain'});

        await result.current.start(text);

        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(onPreview).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
        await waitFor(() => expect(result.current.error).toBe('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.'));
    });

    it('lehnt eine Datei über 10 MiB vor dem Klassifikations-Request ab (#298)', async () => {
        const {result, onPreview} = setup();
        const tooLarge = new File(
            [new Uint8Array(EA_DOCUMENT_MAX_BYTES + 1)], 'gross.pdf', {type: 'application/pdf'},
        );

        await result.current.start(tooLarge);

        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(onPreview).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith('error', 'Die Datei ist zu groß. Maximal 10 MB erlaubt.');
        await waitFor(() => expect(result.current.error).toBe('Die Datei ist zu groß. Maximal 10 MB erlaubt.'));
    });

    it('cancel löscht nur lokalen Zustand und ruft keine API auf', async () => {
        const {result, onPreview} = setup();
        await result.current.start(new File(['x'], 'x.txt', {type: 'text/plain'}));
        await waitFor(() => expect(result.current.error).not.toBeNull());

        result.current.cancel();

        await waitFor(() => expect(result.current.error).toBeNull());
        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(onPreview).not.toHaveBeenCalled();
    });
});

describe('readIntakeError · deutsche Server-Validierung (#299/#300)', () => {
    it('zieht die deutschen Feldfehler der Zusammenfassung vor', () => {
        const cause = {
            info: {
                message: 'The file field must be a file of type: pdf, png, jpeg. (and 1 more error)',
                errors: {
                    file: [
                        'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.',
                        'Die Datei darf maximal 10 MB groß sein.',
                    ],
                },
            },
        };

        expect(readIntakeError(cause, 'Fallback')).toBe(
            'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch. Die Datei darf maximal 10 MB groß sein.',
        );
    });

    it('lässt einen typisierten info.error vor den Feldfehlern stehen', () => {
        const cause = {
            info: {
                error: 'Diese Datei ist ein signiertes Portal-Dokument und keine Rechnung.',
                message: 'The file field is invalid.',
                errors: {file: ['Bitte laden Sie eine PDF-Datei hoch.']},
            },
        };

        expect(readIntakeError(cause, 'Fallback'))
            .toBe('Diese Datei ist ein signiertes Portal-Dokument und keine Rechnung.');
    });

    it('fällt ohne errors auf message und dann auf den Fallback zurück', () => {
        expect(readIntakeError({info: {message: 'Der Monat ist abgeschlossen.'}}, 'Fallback'))
            .toBe('Der Monat ist abgeschlossen.');
        expect(readIntakeError({}, 'Fallback')).toBe('Fallback');
    });
});
