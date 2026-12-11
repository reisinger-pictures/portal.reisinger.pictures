import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderHook, waitFor} from '@testing-library/react';
import {createElement, type ReactNode} from 'react';
import {
    classifyEaIntakeFile,
    revalidateEa,
    takeOverEaInvoice,
    uploadSignedMonthlyEaDocument,
    type EaDocument,
    type EaIntakeDecision,
    type EaSimilarDocument,
} from '../useEa';
import {
    assetPrefillFromIntake,
    EA_DOCUMENT_MAX_BYTES,
    readIntakeError,
    useEaDocumentIntake,
} from '../useEaDocumentIntake';
import {I18nProvider} from '../I18nProvider';
import {UIContext, type UIContextType} from '../../ui/components/UIContext';

vi.mock('../useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useEa')>();
    return {
        ...actual,
        classifyEaIntakeFile: vi.fn(),
        takeOverEaInvoice: vi.fn(),
        uploadSignedMonthlyEaDocument: vi.fn(),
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
        supplier: 'Muster GmbH',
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

const signedMonthly: EaIntakeDecision = {
    kind: 'signed_monthly',
    year: 2026,
    month: 11,
    document_name: 'Monatsbericht-2026-11.pdf',
    similar_documents: [],
};

const similarDocument = (overrides: Partial<EaSimilarDocument> = {}): EaSimilarDocument => ({
    id: 5,
    original_name: 'Monatsbericht-2026-10.pdf',
    year: 2026,
    month: 10,
    receipt_no: null,
    sha256_match: false,
    text_score: null,
    amount_cents: 123456,
    similarity: 'weak',
    reasons: ['amount_adjacent_month'],
    requires_choice: false,
    month_locked: false,
    linked_entry_ids: [],
    linked_entries: [],
    ...overrides,
});

const document = (id: number, sha256: string): EaDocument => ({
    id,
    sha256,
    original_name: 'Monatsbericht-2026-04.pdf',
    signed_at: null,
} as EaDocument);

function setup(documents: EaDocument[] = []) {
    const onPreview = vi.fn();
    const onBooked = vi.fn();
    const onDocumentUploaded = vi.fn();
    const rendered = renderHook(
        () => useEaDocumentIntake({documents, onPreview, onBooked, onDocumentUploaded}),
        {wrapper},
    );
    return {...rendered, onPreview, onBooked, onDocumentUploaded};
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
    vi.mocked(uploadSignedMonthlyEaDocument).mockResolvedValue({document: {id: 99}} as never);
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

    // #456: eine als `manual_invoice` erkannte Rechnung mit Zukunftsdatum
    // (aus dem `date` der Klassifikationsantwort) wird nicht übernommen,
    // sondern vorab mit deutschem Hinweis blockiert.
    it('blockiert eine Zukunfts-Rechnung statt sie zu übernehmen (#456)', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({...invoice, date: '2999-01-01'});
        const {result, onPreview, onBooked} = setup();

        await result.current.start(pdf());

        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(onBooked).not.toHaveBeenCalled();
        expect(onPreview).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(showToast).toHaveBeenCalledWith(
            'error',
            'Die Rechnung R-2026-301 kann nicht übernommen werden: Das Datum darf nicht in der Zukunft liegen.',
        );
        await waitFor(() => expect(result.current.error).toContain('Zukunft'));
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

    it('lädt eine signierte Monats-PDF ohne Marker automatisch hoch (#398)', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(signedMonthly);
        const {result, onPreview, onBooked, onDocumentUploaded} = setup();
        const file = pdf();

        await result.current.start(file);

        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledTimes(1);
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({year: 2026, month: 11, file});
        expect(onPreview).not.toHaveBeenCalled();
        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(onBooked).not.toHaveBeenCalled();
        expect(onDocumentUploaded).toHaveBeenCalledTimes(1);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(showToast).toHaveBeenCalledWith(
            'success',
            'Die signierte Monatsbericht-PDF Monatsbericht-2026-11.pdf für 11/2026 wurde hochgeladen.',
        );
    });

    it('fällt bei Ablehnung des Auto-Uploads auf die Vorschau mit deutschem Grund zurück (#398)', async () => {
        vi.mocked(classifyEaIntakeFile).mockResolvedValue(signedMonthly);
        const cause = Object.assign(new Error('Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.'), {
            info: {error: 'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.'},
            status: 409,
        });
        vi.mocked(uploadSignedMonthlyEaDocument).mockRejectedValue(cause);
        const {result, onPreview, onDocumentUploaded} = setup();

        await result.current.start(pdf());

        expect(showToast).toHaveBeenCalledWith('error', 'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.');
        expect(onDocumentUploaded).not.toHaveBeenCalled();
        expect(onPreview).toHaveBeenCalledTimes(1);
        expect(onPreview.mock.calls[0][0]).toMatchObject({
            decision: {kind: 'signed_monthly'},
            reason: 'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.',
            similarDocuments: [],
        });
    });

    it('lädt bei ausschließlich schwachen #403-Treffern automatisch hoch und nennt die ähnliche Datei im Erfolg (#403)', async () => {
        const weak = similarDocument();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            ...signedMonthly,
            similar_documents: [weak],
        });
        const {result, onPreview, onDocumentUploaded} = setup();
        const file = pdf();

        await result.current.start(file);

        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledTimes(1);
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({year: 2026, month: 11, file});
        expect(onPreview).not.toHaveBeenCalled();
        expect(onDocumentUploaded).toHaveBeenCalledTimes(1);
        expect(showToast).toHaveBeenCalledWith(
            'success',
            'Die signierte Monatsbericht-PDF Monatsbericht-2026-11.pdf für 11/2026 wurde hochgeladen. '
                + 'Hinweis: Die ähnliche Datei Monatsbericht-2026-10.pdf ist bereits vorhanden.',
        );
    });

    it('interponiert die #403-Vorschau ohne Upload, sobald ein Treffer eine Auswahl verlangt, und reicht alle Treffer weiter', async () => {
        const weak = similarDocument();
        const strong = similarDocument({
            id: 6,
            original_name: 'Monatsbericht-2026-11.pdf',
            month: 11,
            similarity: 'exact',
            requires_choice: true,
            reasons: ['sha256'],
            sha256_match: true,
        });
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            ...signedMonthly,
            similar_documents: [weak, strong],
        });
        const {result, onPreview} = setup();

        await result.current.start(pdf());

        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(onPreview).toHaveBeenCalledTimes(1);
        expect(onPreview.mock.calls[0][0].decision).toMatchObject({kind: 'signed_monthly'});
        expect(onPreview.mock.calls[0][0].similarDocuments).toEqual([weak, strong]);
    });

    it('öffnet einen unbekannten Upload nur als Vorschau ohne jeden Schreibzugriff', async () => {
        const {result, onPreview} = setup();

        await result.current.start(pdf());

        expect(takeOverEaInvoice).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(onPreview).toHaveBeenCalledTimes(1);
        expect(onPreview.mock.calls[0][0]).toMatchObject({
            suggestions: {amount_cents: 1234, date: '2026-04-14', external_receipt_no: 'R-1', supplier: 'Muster GmbH'},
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

// #391: die Beleg-zuerst-Vorbelegung trägt nur lesbare OCR-Werte als
// editierbare Vorschläge — nie eine erfundene System-Belegnummer (#384).
describe('assetPrefillFromIntake · Beleg-zuerst-Vorbelegung (#391)', () => {
    const suggestions = (overrides: Partial<NonNullable<typeof preview['suggestions']>> = {}) => ({
        is_suggestion: true as const,
        status: 'ok',
        reason: null,
        amount_cents: 123456,
        date: '2026-04-14',
        external_receipt_no: 'R-42',
        supplier: 'Muster GmbH',
        ...overrides,
    });

    it('übernimmt Name, Betrag, Datum, Lieferanten- und Rechnungsnummer als Vorschlag', () => {
        expect(assetPrefillFromIntake('rechnung-april.pdf', suggestions())).toEqual({
            name: 'rechnung-april',
            cost_cents: 123456,
            purchase_date: '2026-04-14',
            supplier_invoice_no: 'R-42',
            supplier: 'Muster GmbH',
        });
    });

    it('lässt unlesbare Werte weg statt zu raten', () => {
        expect(assetPrefillFromIntake('beleg.png', suggestions({
            amount_cents: null,
            date: '2026-02-31',
            external_receipt_no: '   ',
            supplier: null,
        }))).toEqual({name: 'beleg'});
        expect(assetPrefillFromIntake('beleg.png', null)).toEqual({name: 'beleg'});
        expect(assetPrefillFromIntake('beleg.png', suggestions({amount_cents: 0})))
            .not.toHaveProperty('cost_cents');
    });

    it('sendet die gedruckte Nummer niemals als invoice_no des Guts', () => {
        const prefill = assetPrefillFromIntake('beleg.pdf', suggestions());
        expect(prefill).not.toHaveProperty('invoice_no');
        expect(prefill.supplier_invoice_no).toBe('R-42');
    });
});
