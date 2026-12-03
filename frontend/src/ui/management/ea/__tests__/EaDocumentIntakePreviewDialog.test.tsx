import {beforeEach, describe, expect, it, vi} from 'vitest';
import {screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {renderWithProviders} from '../../../../test-setup';
import type {EaIntakePreviewPayload} from '../../../../logic/useEaDocumentIntake';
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
        />,
    );
    return {onClose, onTarget, onSignature, onTravel, onAsset};
}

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
        expect(onAsset).toHaveBeenCalledWith(value);
        expect(onClose).not.toHaveBeenCalled();
        expect(onTarget).not.toHaveBeenCalled();
        expect(onTravel).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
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
        expect(actions).not.toHaveClass('form-actions-4');
        expect(actions.className).not.toContain('flex');
        const hint = screen.getByTestId('ea-intake-signature-confirm');
        expect(hint).toHaveClass('col-span-full');
        expect(actions.firstElementChild).toBe(hint);
    });

    it('rendert die Aktionsleiste ohne Signatur als Fünf-Spalten-Raster (#306/D-134)', () => {
        renderDialog(payload());

        const actions = screen.getByTestId('ea-intake-actions');
        expect(actions).toHaveClass('form-actions-5');
        expect(screen.getByRole('button', { name: 'Abbrechen' })).toHaveClass('col-span-2', 'sm:col-span-1');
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
});
