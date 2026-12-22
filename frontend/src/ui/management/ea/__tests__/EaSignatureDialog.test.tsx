import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaSignature,
    prepareEaClosing,
    type EaClosingPreparationResponse,
    type EaDocument,
    type EaSignature,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import { expectNoRequiredFieldError } from './eaAssertions';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import EaSignatureDialog from '../EaSignatureDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaSignature: vi.fn(), prepareEaClosing: vi.fn()};
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 0, ne: 0, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
    year: 2026,
    month: 5,
};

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
        // #392-F3: die Vorbereitung läuft vor jeder Signatur.
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
    });

    it('nennt Monat und Jahr und beschreibt das Erfassen der vorhandenen Signatur', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-signature-dialog');
        expect(dialog).toHaveTextContent(/Signatur für Mai 2026 erfassen/);
        expect(dialog).toHaveTextContent(/dokumentiert die vorhandene/);
        expect(screen.getByTestId('ea-signature-confirm')).toHaveTextContent(/Vorhandene Signatur erfassen/);
        // MS-16: der zugängliche Name ist die sichtbare Überschrift (mit Monat/Jahr).
        const heading = screen.getByRole('heading', {name: 'Signatur für Mai 2026 erfassen'});
        expect(dialog).toHaveAttribute('aria-labelledby', heading.id);
        expect(screen.getByRole('dialog', {name: 'Signatur für Mai 2026 erfassen'})).toBe(dialog);
    });

    it('bietet genau eine Icon-only-Schließen-Aktion im Kopf (#176, #293, #468)', async () => {
        const user = userEvent.setup();
        const {onClose} = renderDialog();
        const dialog = screen.getByRole('dialog', {name: 'Signatur für Mai 2026 erfassen'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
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
        expectNoRequiredFieldError(dialog, ['Bitte einen Anbieter wählen']);
    });

    it('zeigt den Pflichtfeldfehler nach Berühren und Verlassen des Feldes (#99)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-signature-dialog');
        const provider = within(dialog).getByLabelText(/Anbieter/);
        await user.click(provider);
        await user.tab();

        const error = await within(dialog).findByText('Bitte einen Anbieter wählen');
        expect(error).toBeVisible();
        // MS-16: der Feldfehler ist per aria-describedby/aria-invalid zugeordnet.
        expect(provider).toHaveAttribute('aria-describedby', error.id);
        expect(provider).toHaveAttribute('aria-invalid', 'true');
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

    // MS-04: Escape (und ✕/Abbrechen) schließen während der Speicherung nicht;
    // nach Erfolg schließt der Dialog direkt, ohne Rückfrage.
    it('schließt bei Escape während der Speicherung nicht und nach Erfolg direkt', async () => {
        const user = userEvent.setup();
        let resolvePrepare: (value: EaClosingPreparationResponse) => void = () => undefined;
        vi.mocked(prepareEaClosing).mockImplementationOnce(() => new Promise<EaClosingPreparationResponse>((resolve) => {
            resolvePrepare = resolve;
        }));
        const {onClose, onSigned} = renderDialog();

        await user.selectOptions(screen.getByLabelText(/Anbieter/), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(prepareEaClosing).toHaveBeenCalledTimes(1));
        expect(screen.getByRole('button', {name: 'Schließen'})).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Abbrechen'})).toBeDisabled();
        // MS-06/MS-07/MS-12: 44-px-Ziele, begrenzte scrollbare Box mit sticky
        // Fußzeile und sichtbarer Arbeitszustand am Confirm-Knopf.
        const confirmButton = screen.getByTestId('ea-signature-confirm');
        expect(confirmButton).toHaveClass('min-h-11', 'md:min-h-0');
        expect(confirmButton).toHaveAttribute('aria-busy', 'true');
        expect(confirmButton).toHaveTextContent(/Signatur wird erfasst/);
        expect(screen.getByTestId('ea-signature-dialog')).toHaveClass('max-h-90dvh', 'overflow-y-auto');
        expect(confirmButton.closest('.form-actions')).toHaveClass('sticky', 'bottom-0');
        await user.keyboard('{Escape}');
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByTestId('ea-signature-dialog')).toBeVisible();

        resolvePrepare(preparationResponse);

        await waitFor(() => expect(onSigned).toHaveBeenCalledWith(false));
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    // MS-11: eine getippte Notiz geht per Escape nicht kommentarlos verloren.
    it('fragt vor dem Verwerfen einer getippten Notiz nach', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderWithProviders(
            <ModalConfirmContext.Provider value={{confirm}}>
                <EaSignatureDialog
                    year={2026}
                    month={5}
                    documents={[]}
                    onClose={onClose}
                    onSigned={vi.fn()}
                />
            </ModalConfirmContext.Provider>,
        );

        await user.type(screen.getByLabelText(/Notiz/), 'Nicht verlieren');
        await user.keyboard('{Escape}');

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByLabelText(/Notiz/)).toHaveValue('Nicht verlieren');

        confirm.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await expect.poll(() => onClose.mock.calls.length).toBe(1);
    });
});

/** #249: vier gleich benannte Interne Ausgaben müssen im Dropdown unterscheidbar sein. */
describe('EaSignatureDialog · Vorbereitung vor der Signatur (#392-F3)', () => {
    beforeEach(() => {
        vi.mocked(createEaSignature).mockReset();
        vi.mocked(createEaSignature).mockResolvedValue({signature: signature(), is_test: false});
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
    });

    it('bereitet den Monat vor dem Erfassen vor', async () => {
        const user = userEvent.setup();
        const {onSigned} = renderDialog();

        await user.selectOptions(screen.getByLabelText('Anbieter'), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        await waitFor(() => expect(createEaSignature).toHaveBeenCalledTimes(1));
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 5);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(createEaSignature).mock.invocationCallOrder[0]);
        expect(onSigned).toHaveBeenCalledWith(false);
    });

    it('signiert nicht, wenn die Vorbereitung mit der deutschen Sperre ablehnt', async () => {
        const user = userEvent.setup();
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Request failed'),
            {
                status: 409,
                info: {error: 'Der signierte Monat 2026-05 ist gesperrt; die Abschlussvorbereitung schreibt nichts.'},
            },
        ));
        const {onClose} = renderDialog();

        await user.selectOptions(screen.getByLabelText('Anbieter'), 'signaturdienst');
        await user.click(screen.getByTestId('ea-signature-confirm'));

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Der signierte Monat 2026-05 ist gesperrt; die Abschlussvorbereitung schreibt nichts.');
        expect(createEaSignature).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });
});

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
