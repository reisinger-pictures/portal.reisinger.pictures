import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaSignature, type EaDocument, type EaSignature } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaSignatureDialog from '../EaSignatureDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaSignature: vi.fn()};
});

const signature = (overrides: Partial<EaSignature> = {}): EaSignature => ({
    id: 7,
    year: 2026,
    month: 5,
    ea_document_id: null,
    provider: 'signaturdienst',
    status: 'signed',
    signed_at: '2026-05-31T10:00:00+02:00',
    note: null,
    ...overrides,
});

function renderDialog(overrides: {
    documents?: EaDocument[];
    onClose?: () => void;
    onSigned?: (isTest: boolean) => void;
    onOpenReceipts?: () => void;
    onOpenMonth?: () => void;
    missingReceipts?: {receipts: string[]; count: number} | null;
} = {}) {
    const onClose = overrides.onClose ?? vi.fn();
    const onSigned = overrides.onSigned ?? vi.fn();
    renderWithProviders(
        <EaSignatureDialog
            year={2026}
            month={5}
            documents={overrides.documents ?? []}
            missingReceipts={overrides.missingReceipts}
            onClose={onClose}
            onSigned={onSigned}
            onOpenReceipts={overrides.onOpenReceipts}
            onOpenMonth={overrides.onOpenMonth}
        />,
    );
    return {onClose, onSigned};
}

describe('EaSignatureDialog (#91)', () => {
    beforeEach(() => {
        vi.mocked(createEaSignature).mockReset();
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature(), is_test: false});
    });

    it('nennt Monat und Jahr und beschreibt das Erfassen der vorhandenen Signatur', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-signature-dialog');
        expect(dialog).toHaveTextContent(/Signatur für Mai 2026 erfassen/);
        expect(dialog).toHaveTextContent(/dokumentiert die vorhandene/);
        expect(screen.getByTestId('ea-signature-confirm')).toHaveTextContent(/Vorhandene Signatur erfassen/);
    });

    it('bietet genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        const {onClose} = renderDialog();
        const dialog = screen.getByRole('dialog', {name: 'Signatur erfassen'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('verlangt einen Anbieter, bevor gespeichert wird', async () => {
        const user = userEvent.setup();
        renderDialog();

        // #123: the submit button itself blocks an incomplete form.
        expect(screen.getByTestId('ea-signature-confirm')).toBeDisabled();
        await user.click(screen.getByTestId('ea-signature-confirm'));

        expect(createEaSignature).not.toHaveBeenCalled();
    });

    it('aktiviert das Erfassen erst bei gültigem Formular (#123)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const confirm = screen.getByTestId('ea-signature-confirm');
        expect(confirm).toBeDisabled();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');

        expect(confirm).toBeEnabled();
    });

    it('zeigt beim Öffnen noch keinen Pflichtfeldfehler (#99)', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-signature-dialog');
        expect(within(dialog).queryByText('Bitte einen Anbieter wählen')).not.toBeInTheDocument();
    });

    it('zeigt den Pflichtfeldfehler nach Berühren und Verlassen des Feldes (#99)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-signature-dialog');
        const provider = within(dialog).getByLabelText(/Anbieter/);
        await user.click(provider);
        await user.tab();

        expect(await within(dialog).findByText('Bitte einen Anbieter wählen')).toBeVisible();
        expect(createEaSignature).not.toHaveBeenCalled();
    });

    it('erfasst die Signatur mit status signed und meldet den Erfolg nach oben', async () => {
        const user = userEvent.setup();
        const {onClose, onSigned} = renderDialog();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.type(screen.getByLabelText(/Notiz/), 'Extern signiert');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(createEaSignature).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            ea_document_id: null,
            provider: 'signaturdienst',
            status: 'signed',
            note: 'Extern signiert',
        }));
        expect(onSigned).toHaveBeenCalledWith(false);
        expect(onClose).toHaveBeenCalled();
    });

    it('kennzeichnet einen Testanbieter sichtbar und reicht is_test weiter', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature({
            provider: 'test-signaturdienst',
        }), is_test: true});
        const {onSigned} = renderDialog();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'test-signaturdienst');
        expect(screen.getByRole('status')).toHaveTextContent(/Testsignatur/);

        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(onSigned).toHaveBeenCalledWith(true));
    });

    it('zeigt bei unvollständiger Beleglage die inhaltliche 422-Meldung statt eines generischen Fehlers', async () => {
        const user = userEvent.setup();
        const message = 'Der Monat 05/2026 ist unvollständig: 1 Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor der Signatur.';
        vi.mocked(createEaSignature).mockRejectedValue(Object.assign(new Error('Unvollständige Beleglage: 1 Beleg(e) ohne Dokument.'), {
            status: 422,
            info: {
                message,
                error: 'Unvollständige Beleglage: 1 Beleg(e) ohne Dokument.',
                missing_receipts: ['R-7'],
                count: 1,
            },
        }));
        const onOpenReceipts = vi.fn();
        const onOpenMonth = vi.fn();
        renderDialog({onOpenReceipts, onOpenMonth});

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(message);
        expect(alert).toHaveTextContent(/Fehlende Belege: R-7/);
        expect(alert).toHaveTextContent(/interne Ausgabe/i);
        expect(alert).not.toHaveTextContent(/Die Signatur konnte nicht erfasst werden/);

        await user.click(screen.getByTestId('ea-signature-open-receipts'));
        expect(onOpenReceipts).toHaveBeenCalled();
        expect(onOpenMonth).not.toHaveBeenCalled();
    });

    it('prüft die geladenen Belege vorab und nennt die fehlenden Nummern, ohne die API zu rufen (#123)', async () => {
        const user = userEvent.setup();
        renderDialog({missingReceipts: {receipts: ['R-1', 'R-2'], count: 2}});

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent(
            'Der Monat 05/2026 ist unvollständig: 2 Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor der Signatur.',
        );
        expect(alert).toHaveTextContent(/Fehlende Belege: R-1, R-2/);
        expect(createEaSignature).not.toHaveBeenCalled();
    });
});

/** #249: vier gleich benannte Interne Ausgaben müssen im Dropdown unterscheidbar sein. */
describe('EaSignatureDialog Belegauswahl (#249)', () => {
    const document = (id: number, receiptNo: string | null, month: number | null = 4): EaDocument => ({
        id,
        year: 2026,
        month,
        receipt_no: receiptNo,
        original_name: 'Interne Ausgabe-04-2026.pdf',
        mime_type: 'application/pdf',
        size_bytes: 1024,
        status: 'uploaded',
        sha256: `hash-${id}`,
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
    });

    function options(documents: EaDocument[]): HTMLElement[] {
        renderDialog({documents});
        const select = screen.getByTestId('ea-signature-document-select');
        return Array.from(select.querySelectorAll('option'));
    }

    it('gibt jeder Belegoption bei gleichem Dateinamen ein eindeutiges Label', () => {
        const docs = [
            document(1, 'EB-04-2026-1'),
            document(2, 'EB-04-2026-2'),
            document(3, 'EB-04-2026-3'),
            document(4, 'EB-04-2026-4'),
        ];

        const rendered = options(docs);
        const labels = rendered.slice(1).map((option) => option.textContent ?? '');
        expect(labels).toHaveLength(4);
        expect(new Set(labels).size).toBe(4);
        for (const doc of docs) {
            expect(labels.some((label) => label.includes(doc.receipt_no ?? ''))).toBe(true);
        }
    });

    it('nutzt Monat/Jahr und zuletzt die Belegnummer, wenn Belegnummern gleich sind', () => {
        const docs = [
            document(11, 'EB-04', 4),
            document(12, 'EB-04', 5),
            document(13, 'EB-04', 4),
        ];

        const labels = options(docs).slice(1).map((option) => option.textContent ?? '');
        expect(new Set(labels).size).toBe(3);
        expect(labels.some((label) => label.includes('04/2026'))).toBe(true);
        expect(labels.some((label) => label.includes('05/2026'))).toBe(true);
        // Der letzte gleich gebliebene Beleg erhält die ID — unabhängig von der
        // Sortierreihenfolge der ansonsten identischen Namen.
        expect(labels.some((label) => / · Beleg (11|13)$/.test(label))).toBe(true);
    });

    it('behält die Beleg-ID als Optionswert', () => {
        const rendered = options([document(21, 'EB-21'), document(22, 'EB-22')]);
        expect(rendered.slice(1).map((option) => option.getAttribute('value'))).toEqual(['21', '22']);
    });
});
