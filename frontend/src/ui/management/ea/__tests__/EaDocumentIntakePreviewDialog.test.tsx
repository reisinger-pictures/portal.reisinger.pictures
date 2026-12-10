import {beforeEach, describe, expect, it, vi} from 'vitest';
import {screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {renderWithProviders} from '../../../../test-setup';
import type {EaIntakePreviewPayload} from '../../../../logic/useEaDocumentIntake';
import type {EaSimilarDocument} from '../../../../logic/useEa';
import EaDocumentIntakePreviewDialog from '../EaDocumentIntakePreviewDialog';

const payload = (overrides: Partial<EaIntakePreviewPayload> = {}): EaIntakePreviewPayload => ({
    file: new File([new Uint8Array(2048)], 'beleg-2026-04-14.png', {type: 'image/png'}),
    previewUrl: 'blob:preview',
    decision: {
        kind: 'preview',
        filename: 'beleg-2026-04-14.png',
        mime: 'image/png',
        size: 2048,
        booking_source: null,
    },
    suggestions: {
        is_suggestion: true,
        status: 'ok',
        reason: null,
        amount_cents: 123456,
        date: '2026-04-14',
        external_receipt_no: 'R-42',
        supplier: 'Muster GmbH',
    },
    reason: null,
    reasonCode: null,
    fingerprint: null,
    signedDocumentId: null,
    ...overrides,
});

const signedPayload = (overrides: Partial<EaIntakePreviewPayload> = {}): EaIntakePreviewPayload => payload({
    decision: {
        kind: 'signed_document',
        reason: 'signiertes Portal-Dokument',
        fingerprint: {
            kind: 'monthly', year: 2026, month: 4,
            sha256: 'abc', pre_marker_sha256: 'def',
        },
    },
    fingerprint: {
        kind: 'monthly', year: 2026, month: 4,
        sha256: 'abc', pre_marker_sha256: 'def',
    },
    suggestions: null,
    ...overrides,
});

function renderDialog(
    value: EaIntakePreviewPayload,
    onClose = vi.fn(),
    onTarget = vi.fn(),
    onSignature = vi.fn(),
    onTravel = vi.fn(),
    onAsset = vi.fn(),
    signedDocumentName: string | null = null,
    onUseExisting = vi.fn(),
    onKeepNew = vi.fn(),
    onUploadSignedMonthly = vi.fn(),
) {
    renderWithProviders(
        <EaDocumentIntakePreviewDialog
            payload={value}
            onClose={onClose}
            onTarget={onTarget}
            onSignature={onSignature}
            onTravel={onTravel}
            onAsset={onAsset}
            signedDocumentName={signedDocumentName}
            onUseExisting={onUseExisting}
            onKeepNew={onKeepNew}
            onUploadSignedMonthly={onUploadSignedMonthly}
        />,
    );
    return {onClose, onTarget, onSignature, onTravel, onAsset, onUseExisting, onKeepNew, onUploadSignedMonthly};
}

const similarDocument = (overrides: Partial<EaSimilarDocument> = {}): EaSimilarDocument => ({
    id: 77,
    original_name: 'lieferant-april.pdf',
    year: 2026,
    month: 4,
    receipt_no: 'R-42',
    size_bytes: 4096,
    sha256_match: false,
    text_score: 0.97,
    amount_cents: 123456,
    similarity: 'very_likely' as const,
    reasons: ['receipt_amount_date', 'text_similarity'],
    requires_choice: true,
    month_locked: false,
    linked_entry_ids: [501],
    linked_entries: [{
        id: 501, year: 2026, month: 4, amount_cents: 123456,
        receipt_no: 'R-42', category: 'Software',
    }],
    ...overrides,
});

const signedMonthlyPayload = (similar: EaSimilarDocument): EaIntakePreviewPayload => payload({
    file: new File(['%PDF-1.4'], 'Monatsbericht-2026-11.pdf', {type: 'application/pdf'}),
    previewUrl: 'blob:monthly',
    decision: {
        kind: 'signed_monthly',
        year: 2026,
        month: 11,
        document_name: 'Monatsbericht-2026-11.pdf',
        similar_documents: [similar],
    },
    suggestions: null,
});

beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, 'revokeObjectURL', {value: vi.fn(), configurable: true});
});

describe('EaDocumentIntakePreviewDialog · Vorschau und Zielwahl (#296/#304)', () => {
    it('zeigt die echte Dateivorschau samt Name, Größe und Typ', () => {
        renderDialog(payload());

        expect(screen.getByTestId('ea-intake-preview-dialog')).toBeVisible();
        expect(screen.getByTestId('ea-intake-preview-image')).toHaveAttribute('src', 'blob:preview');
        expect(screen.getByTestId('ea-intake-preview-filename')).toHaveTextContent('beleg-2026-04-14.png');
        expect(screen.getByTestId('ea-intake-preview-meta')).toHaveTextContent('2 KB');
        expect(screen.getByTestId('ea-intake-preview-meta')).toHaveTextContent('image/png');
    });

    it('rendert die Vorschau im echten A4-Seitenverhältnis und kompakte Metadaten', () => {
        const longName = 'sehr-langer-dateiname-der-im-feld-gekuerzt-wird-2026-04-14.png';
        renderDialog(payload({file: new File([new Uint8Array(2048)], longName, {type: 'image/png'})}));

        expect(screen.getByTestId('ea-intake-preview-a4')).toHaveClass('a4-portrait-preview');
        const meta = screen.getByTestId('ea-intake-preview-meta');
        expect(meta).toHaveClass('text-xs');
        const filename = screen.getByTestId('ea-intake-preview-filename');
        expect(filename).toHaveClass('truncate');
        expect(filename).toHaveAttribute('title', longName);
        expect(filename).toHaveTextContent(longName);
    });

    it('rendert ein PDF im iframe', () => {
        const pdf = payload({
            file: new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'}),
            previewUrl: 'blob:pdf',
        });
        renderDialog(pdf);

        expect(screen.getByTestId('ea-intake-preview-frame')).toHaveAttribute('src', 'blob:pdf');
        expect(screen.queryByTestId('ea-intake-preview-image')).not.toBeInTheDocument();
    });

    it('kennzeichnet OCR-Werte ausdrücklich als Vorschlag, nicht als Buchungsquelle', () => {
        renderDialog(payload());

        expect(screen.getByTestId('ea-intake-suggestions')).toHaveTextContent('Vorschlag — keine Buchungsquelle');
        expect(screen.getByTestId('ea-intake-suggestion-amount')).toHaveTextContent(/1\.234,56/);
        expect(screen.getByTestId('ea-intake-suggestion-date')).toHaveTextContent('2026-04-14');
        expect(screen.getByTestId('ea-intake-suggestion-receipt')).toHaveTextContent('R-42');
        expect(screen.getByTestId('ea-intake-suggestion-supplier')).toHaveTextContent('Muster GmbH');
    });

    it('Ausgabe erfassen schließt nur die Vorschau und liefert einen editierbaren Entwurf', async () => {
        const user = userEvent.setup();
        const {onClose, onTarget} = renderDialog(payload());

        await user.click(screen.getByTestId('ea-intake-action-expense'));

        expect(onTarget).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
        const [direction, draft] = onTarget.mock.calls[0];
        expect(direction).toBe('expense');
        expect(draft).toMatchObject({
            kind: 'intake',
            month: 4,
            date: '2026-04-14',
            amountCents: 123456,
            receiptNo: 'R-42',
            description: 'beleg-2026-04-14',
            sourceFileName: 'beleg-2026-04-14.png',
        });
        expect(draft.file?.name).toBe('beleg-2026-04-14.png');
    });

    it('Einnahme erfassen öffnet denselben Entwurf für die andere Richtung', async () => {
        const user = userEvent.setup();
        const {onTarget} = renderDialog(payload());

        await user.click(screen.getByTestId('ea-intake-action-income'));

        expect(onTarget.mock.calls[0][0]).toBe('income');
        expect(onTarget.mock.calls[0][1].kind).toBe('intake');
    });

    it('Reisekosten erfassen reicht die Datei weiter, ohne zu buchen oder zu schließen', async () => {
        const user = userEvent.setup();
        const value = payload();
        const {onClose, onTarget, onTravel, onAsset, onSignature} = renderDialog(value);

        await user.click(screen.getByTestId('ea-intake-action-travel'));

        expect(onTravel).toHaveBeenCalledTimes(1);
        expect(onTravel).toHaveBeenCalledWith(value);
        expect(onClose).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onAsset).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    });

    it('Anlagegut anlegen reicht die Datei weiter, ohne zu buchen oder zu schließen', async () => {
        const user = userEvent.setup();
        const value = payload();
        const {onClose, onTarget, onTravel, onAsset, onSignature} = renderDialog(value);

        await user.click(screen.getByTestId('ea-intake-action-asset'));

        expect(onAsset).toHaveBeenCalledTimes(1);
        expect(onAsset).toHaveBeenCalledWith(value, 'business');
        expect(onClose).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    });

    // #391 (Owner Q2): die Verzeichniswahl ist eine Aktion im Upload-Bereich —
    // „Nutzungseinlage anlegen" öffnet denselben Dialog im NE-Verzeichnis.
    it('Nutzungseinlage anlegen reicht die Datei an das NE-Verzeichnis weiter', async () => {
        const user = userEvent.setup();
        const value = payload();
        const {onClose, onTarget, onTravel, onAsset, onSignature} = renderDialog(value);

        await user.click(screen.getByTestId('ea-intake-action-asset-ne'));

        expect(onAsset).toHaveBeenCalledTimes(1);
        expect(onAsset).toHaveBeenCalledWith(value, 'nutzungseinlage');
        expect(onClose).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
    });

    // #391/#398: eine signierte Monatsbericht-PDF darf nie zum Anlagegut (oder
    // zu irgendeiner Buchung) werden — die Vorschau bietet nur Abbrechen an.
    it('bietet für eine signierte Monatsbericht-PDF keine Zielaktion an', async () => {
        const user = userEvent.setup();
        const value = payload({
            decision: {
                kind: 'signed_monthly',
                year: 2026,
                month: 4,
                document_name: 'Monatsbericht-2026-04.pdf',
                similar_documents: [],
            },
            suggestions: null,
            reason: 'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.',
        });
        const {onClose, onTarget, onTravel, onAsset, onSignature} = renderDialog(value);

        for (const testid of [
            'ea-intake-action-travel', 'ea-intake-action-asset', 'ea-intake-action-asset-ne',
            'ea-intake-action-income', 'ea-intake-action-expense', 'ea-intake-action-signature',
        ]) {
            expect(screen.queryByTestId(testid)).not.toBeInTheDocument();
        }
        expect(screen.getByTestId('ea-intake-suggestions-signed-monthly'))
            .toHaveTextContent('signierte Monatsbericht-PDF');
        expect(screen.getByTestId('ea-intake-suggestions-signed-monthly'))
            .toHaveTextContent('keinem Anlagegut zugeordnet');

        await user.click(screen.getByRole('button', {name: 'Abbrechen'}));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onTarget).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onAsset).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
    });

    it('Abbrechen hat keine Zielaktion und keinen Schreibzugriff', async () => {
        const user = userEvent.setup();
        const {onClose, onTarget, onSignature, onTravel, onAsset} = renderDialog(payload());

        await user.click(screen.getByRole('button', {name: 'Abbrechen'}));

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onTarget).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onAsset).not.toHaveBeenCalled();
    });

    it('bietet für ein signiertes Portal-Dokument nur die ausdrückliche Signaturaktion an', async () => {
        const user = userEvent.setup();
        const value = signedPayload({signedDocumentId: 42});
        const {onClose, onTarget, onSignature, onTravel, onAsset} = renderDialog(
            value, undefined, undefined, undefined, undefined, undefined, 'Monatsbericht-2026-04.pdf',
        );

        expect(screen.queryByTestId('ea-intake-action-income')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-expense')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-travel')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-asset')).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-intake-signature-confirm'))
            .toHaveTextContent('Monatsbericht-2026-04.pdf');
        expect(screen.getByTestId('ea-intake-suggestions-signed'))
            .toHaveTextContent('keine Buchungsvorschläge gelesen');
        expect(screen.queryByTestId('ea-intake-suggestions-empty')).not.toBeInTheDocument();

        await user.click(screen.getByTestId('ea-intake-action-signature'));

        expect(onSignature).toHaveBeenCalledTimes(1);
        expect(onSignature).toHaveBeenCalledWith(42, value.file);
        expect(onClose).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onAsset).not.toHaveBeenCalled();
    });

    it('rendert die signierte Aktionsleiste mit voller Hinweiszeile vor Abbrechen und Signatur (#306/D-134)', () => {
        renderDialog(signedPayload({signedDocumentId: 42}));

        const actions = screen.getByTestId('ea-intake-actions');
        expect(actions).toHaveClass('form-actions');
        expect(actions.className).not.toContain('flex');
        const hint = screen.getByTestId('ea-intake-signature-confirm');
        expect(hint).toHaveClass('col-span-full');
        expect(actions.firstElementChild).toBe(hint);
    });

    it('rendert die Aktionsleiste ohne Signatur als Sechs-Aktionen-Raster (#306/D-134, #391)', () => {
        renderDialog(payload());

        const actions = screen.getByTestId('ea-intake-actions');
        expect(actions).toHaveClass('form-actions-6');
        expect(screen.getByTestId('ea-intake-action-asset')).toBeVisible();
        expect(screen.getByTestId('ea-intake-action-asset-ne')).toBeVisible();
        expect(screen.getByRole('button', { name: 'Abbrechen' })).not.toHaveClass('col-span-2');
    });

    it('erklärt eine signierte Datei ohne passenden Beleg und bietet nur Abbrechen an', () => {
        renderDialog(signedPayload({signedDocumentId: null}));

        expect(screen.getByTestId('ea-intake-signature-hint'))
            .toHaveTextContent('kein passender, noch nicht signierter Beleg');
        expect(screen.getByTestId('ea-intake-suggestions-signed')).toBeVisible();
        expect(screen.queryByTestId('ea-intake-action-signature')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-income')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-expense')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-travel')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-asset')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Abbrechen'})).toBeVisible();
    });

    it('#403 zeigt beide Spalten: vorhandene Datei mit Gründen und Buchungen gegen die neue Datei', () => {
        const similar = similarDocument();
        renderDialog(payload({similarDocuments: [similar]}));

        expect(screen.getByTestId('ea-intake-similar')).toBeVisible();
        expect(screen.getByTestId('ea-intake-similar-existing')).toHaveTextContent('Vorhandene Datei');
        expect(screen.getByTestId('ea-intake-similar-new')).toHaveTextContent('Neue Datei');
        expect(screen.getByTestId('ea-intake-similar-new')).toHaveTextContent('beleg-2026-04-14.png');

        const existing = screen.getByTestId('ea-intake-similar-77');
        expect(existing).toHaveTextContent('lieferant-april.pdf');
        expect(existing).toHaveTextContent('04/2026');
        expect(existing).toHaveTextContent('R-42');
        expect(existing).toHaveTextContent(/1\.234,56/);
        expect(existing).toHaveTextContent('Monat offen');
        expect(screen.getByTestId('ea-intake-similar-reasons-77'))
            .toHaveTextContent('Gleiche Belegnummer, gleicher Betrag und Datum innerhalb von 3 Tagen');
        expect(screen.getByTestId('ea-intake-similar-reasons-77'))
            .toHaveTextContent('Ähnlicher Inhalt (Textübereinstimmung 97 %)');
        expect(screen.getByTestId('ea-intake-similar-linked-501')).toHaveTextContent(/1\.234,56/);
        expect(screen.getByTestId('ea-intake-similar-linked-501')).toHaveTextContent('Software');
    });

    it('#403 „Bestehende verwenden“ meldet den Treffer und bucht ohne Datei über die vorhandene Belegnummer', async () => {
        const user = userEvent.setup();
        const similar = similarDocument({receipt_no: 'R-ALT-9'});
        const {onUseExisting, onTarget} = renderDialog(payload({similarDocuments: [similar]}));

        const useButton = screen.getByTestId('ea-intake-similar-use-77');
        expect(useButton).toHaveAttribute('aria-pressed', 'false');
        await user.click(useButton);

        expect(onUseExisting).toHaveBeenCalledTimes(1);
        expect(onUseExisting).toHaveBeenCalledWith(similar);
        expect(useButton).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByTestId('ea-intake-similar-selected')).toHaveTextContent('keine zweite Datei gespeichert');

        await user.click(screen.getByTestId('ea-intake-action-expense'));
        expect(onTarget).toHaveBeenCalledTimes(1);
        const draft = onTarget.mock.calls[0][1];
        expect(draft.existingDocumentId).toBe(77);
        expect(draft.file).toBeUndefined();
        expect(draft.receiptNo).toBe('R-ALT-9');
    });

    it('#403 ein Treffer ohne Belegnummer bietet kein „Bestehende verwenden“ an und erklärt, dass die neue Datei bleibt', async () => {
        const user = userEvent.setup();
        const similar = similarDocument({id: 79, receipt_no: null});
        const {onUseExisting, onTarget} = renderDialog(payload({similarDocuments: [similar]}));

        // Die Verknüpfung folgt der Belegnummer — ohne Nummer kein Angebot,
        // stattdessen der Hinweis mit der Abschlussvorbereitung.
        expect(screen.queryByTestId('ea-intake-similar-use-79')).not.toBeInTheDocument();
        expect(screen.queryByText(/Bestehende verwenden/)).not.toBeInTheDocument();
        const hint = screen.getByTestId('ea-intake-similar-no-receipt-no-79');
        expect(hint).toHaveTextContent('Der vorhandene Beleg hat noch keine Belegnummer');
        expect(hint).toHaveTextContent('Abschlussvorbereitung');
        expect(hint).toHaveTextContent('Die neue Datei kann behalten werden.');
        expect(screen.getByTestId('ea-intake-action-keep-new')).toBeVisible();
        expect(screen.queryByTestId('ea-intake-similar-selected')).not.toBeInTheDocument();

        await user.click(screen.getByTestId('ea-intake-action-expense'));

        expect(onUseExisting).not.toHaveBeenCalled();
        const draft = onTarget.mock.calls[0][1];
        expect(draft.file?.name).toBe('beleg-2026-04-14.png');
        expect(draft.existingDocumentId).toBeUndefined();
    });

    it('#403 Standard ist „neue Datei behalten“ — ohne Auswahl wird die Datei wie bisher übergeben', async () => {
        const user = userEvent.setup();
        const similar = similarDocument();
        const {onTarget, onKeepNew} = renderDialog(payload({similarDocuments: [similar]}));

        expect(screen.getByTestId('ea-intake-action-keep-new')).toBeVisible();
        await user.click(screen.getByTestId('ea-intake-action-expense'));

        const draft = onTarget.mock.calls[0][1];
        expect(draft.file?.name).toBe('beleg-2026-04-14.png');
        expect(draft.existingDocumentId).toBeUndefined();
        expect(onKeepNew).not.toHaveBeenCalled();
    });

    it('#403 „Neue Datei behalten“ nach einer Auswahl stellt die Standardwahl wieder her', async () => {
        const user = userEvent.setup();
        const similar = similarDocument();
        const {onTarget, onKeepNew} = renderDialog(payload({similarDocuments: [similar]}));

        await user.click(screen.getByTestId('ea-intake-similar-use-77'));
        expect(screen.getByTestId('ea-intake-similar-selected')).toBeVisible();
        await user.click(screen.getByTestId('ea-intake-action-keep-new'));

        expect(onKeepNew).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('ea-intake-similar-selected')).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-intake-similar-use-77')).toHaveAttribute('aria-pressed', 'false');

        await user.click(screen.getByTestId('ea-intake-action-income'));
        const draft = onTarget.mock.calls[0][1];
        expect(draft.file?.name).toBe('beleg-2026-04-14.png');
        expect(draft.existingDocumentId).toBeUndefined();
    });

    it('#403 ein schwacher Treffer ist nur ein Hinweis ohne Auswahl-Aktionen', () => {
        const weak = similarDocument({
            id: 78,
            similarity: 'weak',
            requires_choice: false,
            reasons: ['amount_adjacent_month'],
            text_score: null,
            sha256_match: false,
            linked_entry_ids: [],
            linked_entries: [],
            month_locked: true,
        });
        renderDialog(payload({similarDocuments: [weak]}));

        expect(screen.getByTestId('ea-intake-similar')).toHaveTextContent('Hinweis: ähnlicher Betrag in einem Nachbarmonat');
        expect(screen.getByTestId('ea-intake-similar-78')).toHaveTextContent('Gleicher Betrag in einem benachbarten Monat');
        expect(screen.getByTestId('ea-intake-similar-78')).toHaveTextContent('Monat abgeschlossen');
        expect(screen.getByTestId('ea-intake-similar-78')).toHaveTextContent('Keine verknüpfte Buchung');
        expect(screen.queryByTestId('ea-intake-similar-use-78')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-keep-new')).not.toBeInTheDocument();
        // Die regulären Zielaktionen bleiben verfügbar.
        expect(screen.getByTestId('ea-intake-action-expense')).toBeVisible();
    });

    it('#403 signierte Monats-PDF mit starkem Treffer: nur lesender Vergleich und genau zwei Aktionen', () => {
        const similar = similarDocument({
            id: 88,
            original_name: 'Monatsbericht-2026-10.pdf',
            year: 2026,
            month: 10,
            receipt_no: 'MB-2026-10',
            amount_cents: 234500,
            similarity: 'very_likely',
            requires_choice: true,
            reasons: ['amount_adjacent_month', 'text_similarity'],
            text_score: 0.9,
            month_locked: true,
            linked_entry_ids: [],
            linked_entries: [],
        });
        renderDialog(signedMonthlyPayload(similar));

        // Vorhandene Datei: Name, Monat/Jahr, Betrag, Belegnummer, Monatsstatus, Signalgründe.
        const existing = screen.getByTestId('ea-intake-similar-88');
        expect(existing).toHaveTextContent('Monatsbericht-2026-10.pdf');
        expect(existing).toHaveTextContent('10/2026');
        expect(existing).toHaveTextContent(/2\.345,00/);
        expect(existing).toHaveTextContent('MB-2026-10');
        expect(existing).toHaveTextContent('Monat abgeschlossen');
        expect(screen.getByTestId('ea-intake-similar-reasons-88'))
            .toHaveTextContent('Gleicher Betrag in einem benachbarten Monat');
        expect(screen.getByTestId('ea-intake-similar-reasons-88'))
            .toHaveTextContent('Ähnlicher Inhalt (Textübereinstimmung 90 %)');

        // Neue Monatsdatei: kanonischer Dokumentname und erkannter Zeitraum.
        const fresh = screen.getByTestId('ea-intake-similar-new');
        expect(fresh).toHaveTextContent('Monatsbericht-2026-11.pdf');
        expect(fresh).toHaveTextContent('11/2026');
        expect(fresh).not.toHaveTextContent('Vorschlag');

        // Genau zwei Aktionen: trotzdem hochladen oder abbrechen — keine Buchungs-/Auswahlwege.
        expect(screen.getByTestId('ea-intake-action-upload-monthly'))
            .toHaveTextContent('Neue Datei trotzdem hochladen');
        expect(screen.getByRole('button', {name: 'Abbrechen'})).toBeVisible();
        expect(screen.queryByTestId('ea-intake-action-income')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-expense')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-travel')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-asset')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-signature')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-similar-use-88')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-action-keep-new')).not.toBeInTheDocument();
        expect(screen.queryByText(/Bestehende verwenden/)).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-intake-suggestions-empty')).not.toBeInTheDocument();
    });

    it('#403 „Neue Datei trotzdem hochladen“ meldet den Monats-Upload genau einmal, ohne zu schließen', async () => {
        const user = userEvent.setup();
        const similar = similarDocument({id: 89, requires_choice: true, reasons: ['sha256'], sha256_match: true});
        const {onClose, onTarget, onSignature, onTravel, onAsset, onUploadSignedMonthly} =
            renderDialog(signedMonthlyPayload(similar));

        await user.click(screen.getByTestId('ea-intake-action-upload-monthly'));

        expect(onUploadSignedMonthly).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onAsset).not.toHaveBeenCalled();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:monthly');
    });

    // BV-12: die Klassifikation steht oben im Dialog; der Servergrund
    // („Datei mit Hinweis“) reist mit dem Badge statt erst unter den Aktionen.
    it('zeigt die Klassifikation und den Servergrund oben im Dialog (BV-12)', () => {
        renderDialog(payload({reason: 'Die Datei konnte nicht eindeutig zugeordnet werden.'}));

        expect(screen.getByTestId('ea-intake-classification')).toHaveTextContent('Datei mit Hinweis');
        expect(screen.getByTestId('ea-intake-preview-reason'))
            .toHaveTextContent('Die Datei konnte nicht eindeutig zugeordnet werden.');
    });

    it('zeigt bei unbekannter Datei die Vorschau-Klassifikation (BV-12)', () => {
        renderDialog(payload());

        expect(screen.getByTestId('ea-intake-classification')).toHaveTextContent('Unbekannte Datei — Vorschau');
    });

    it('zeigt beim signierten Portal-Dokument die Signatur-Klassifikation (BV-12)', () => {
        renderDialog(signedPayload({signedDocumentId: 9}));

        expect(screen.getByTestId('ea-intake-classification')).toHaveTextContent('Signiertes Portal-Dokument');
    });

    // BV-13: Einnahme/Ausgabe sind neutrale Buchungsaktionen — kein Erfolgsgrün
    // und kein Fehlerrot.
    it('rendert Einnahme und Ausgabe neutral ohne Erfolgs-/Fehlerfarbe (BV-13)', () => {
        renderDialog(payload());

        expect(screen.getByTestId('ea-intake-action-income')).toHaveClass('btn-outline');
        expect(screen.getByTestId('ea-intake-action-income')).not.toHaveClass('btn-success');
        expect(screen.getByTestId('ea-intake-action-expense')).toHaveClass('btn-outline');
        expect(screen.getByTestId('ea-intake-action-expense')).not.toHaveClass('btn-error');
    });

    it('#403 „Abbrechen“ im Monats-Vergleich lädt nichts hoch', async () => {
        const user = userEvent.setup();
        const similar = similarDocument({id: 90, requires_choice: true, reasons: ['sha256'], sha256_match: true});
        const {onClose, onTarget, onSignature, onTravel, onAsset, onUploadSignedMonthly} =
            renderDialog(signedMonthlyPayload(similar));

        await user.click(screen.getByRole('button', {name: 'Abbrechen'}));

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onUploadSignedMonthly).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onAsset).not.toHaveBeenCalled();
    });
});
