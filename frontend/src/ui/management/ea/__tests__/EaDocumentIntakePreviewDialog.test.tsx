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

function renderDialog(
    value: EaIntakePreviewPayload,
    onClose = vi.fn(),
    onTarget = vi.fn(),
    onSignature = vi.fn(),
) {
    renderWithProviders(
        <EaDocumentIntakePreviewDialog
            payload={value}
            onClose={onClose}
            onTarget={onTarget}
            onSignature={onSignature}
        />,
    );
    return {onClose, onTarget, onSignature};
}

beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(URL, 'revokeObjectURL', {value: vi.fn(), configurable: true});
});

describe('EaDocumentIntakePreviewDialog · Vorschau und Zielwahl (#296)', () => {
    it('zeigt die echte Dateivorschau samt Name, Größe und Typ', () => {
        renderDialog(payload());

        expect(screen.getByTestId('ea-intake-preview-dialog')).toBeVisible();
        expect(screen.getByTestId('ea-intake-preview-image')).toHaveAttribute('src', 'blob:preview');
        expect(screen.getByTestId('ea-intake-preview-filename')).toHaveTextContent('beleg-2026-04-14.png');
        expect(screen.getByTestId('ea-intake-preview-meta')).toHaveTextContent('2 KB');
        expect(screen.getByTestId('ea-intake-preview-meta')).toHaveTextContent('image/png');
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

    it('Abbrechen hat keine Zielaktion und keinen Schreibzugriff', async () => {
        const user = userEvent.setup();
        const {onClose, onTarget, onSignature} = renderDialog(payload());

        await user.click(screen.getByRole('button', {name: 'Abbrechen'}));

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onTarget).not.toHaveBeenCalled();
        expect(onSignature).not.toHaveBeenCalled();
    });

    it('bietet Signatur hochladen nur bei einem passenden Beleg an', async () => {
        const user = userEvent.setup();
        const signedPayload = payload({
            fingerprint: {
                kind: 'monthly', year: 2026, month: 4,
                sha256: 'abc', pre_marker_sha256: 'def',
            },
            signedDocumentId: 42,
            suggestions: null,
        });
        const {onSignature, onTarget} = renderDialog(signedPayload, undefined, undefined, undefined);

        await user.click(screen.getByTestId('ea-intake-action-signature'));

        expect(onSignature).toHaveBeenCalledWith(42, signedPayload.file);
        expect(onTarget).not.toHaveBeenCalled();
    });

    it('erklärt eine signierte Datei ohne passenden Beleg und bleibt in der Vorschau', () => {
        const signedPayload = payload({
            fingerprint: {
                kind: 'monthly', year: 2026, month: 4,
                sha256: 'abc', pre_marker_sha256: 'def',
            },
            signedDocumentId: null,
        });
        renderDialog(signedPayload);

        expect(screen.getByTestId('ea-intake-signature-hint')).toHaveTextContent('kein passender, noch nicht signierter Beleg');
        expect(screen.queryByTestId('ea-intake-action-signature')).not.toBeInTheDocument();
    });
});
