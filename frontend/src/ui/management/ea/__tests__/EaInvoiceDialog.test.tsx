import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { apiUpload } from '../../../../api';
import {
    createEaInvoicePreparation,
    deleteEaInvoicePreparation,
    markEaInvoicePreparationPaid,
    useEaInvoicePreparations,
    useEaNextInvoiceNumber,
    type EaInvoicePreparation,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaInvoiceDialog from '../EaInvoiceDialog';
import {stubPreviewUrls} from './previewUrlStub';

// Die drei API-Hooks bzw. Mutationsfunktionen werden vollständig gemockt: der
// Dialog soll hier ohne Netzwerk und ohne echten SWR-Cache geprüft werden.
vi.mock('../../../../logic/useEa', () => ({
    useEaInvoicePreparations: vi.fn(),
    useEaNextInvoiceNumber: vi.fn(),
    createEaInvoicePreparation: vi.fn(),
    markEaInvoicePreparationPaid: vi.fn(),
    deleteEaInvoicePreparation: vi.fn(),
}));

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {...actual, apiUpload: vi.fn()};
});

const onClose = vi.fn();
const onCreated = vi.fn();
const previewMutate = vi.fn();
const previewNumber = 'R-2026-004';
const duplicateMessage = 'Für diese Rechnungsnummer existiert bereits eine Rechnungsvorbereitung.';

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: previewMutate} as unknown as R;
}

function preparationsResult(preparations: EaInvoicePreparation[]) {
    return swrResult<ReturnType<typeof useEaInvoicePreparations>>({preparations});
}

/** Fehlgeschlagene Revalidierung: SWR behält die alten Daten bei gesetztem Fehler. */
function nextNumberError() {
    const result = swrResult<ReturnType<typeof useEaNextInvoiceNumber>>({invoice_number: previewNumber});
    return {...result, error: new Error('preview failed')};
}

function nextNumberResult(number: string, loading = false) {
    const result = swrResult<ReturnType<typeof useEaNextInvoiceNumber>>(
        loading ? undefined : {invoice_number: number},
    );
    return {...result, isLoading: loading};
}

function renderDialog() {
    return renderWithProviders(
        <EaInvoiceDialog year={2026} month={5} onClose={onClose} onCreated={onCreated}/>,
    );
}

/** Lokaler Kalendertag wie im Dialog; `toISOString()` würde nach UTC umrechnen. */
function localTodayIso(): string {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const unpaidPreparation: EaInvoicePreparation = {
    id: 7,
    invoice_number: 'P-2026-0005-0001',
    year: 2026,
    month: 5,
    day: 1,
    amount_cents: 14900,
    document_id: 42,
    paid_at: null,
    note: null,
};

const paidPreparation: EaInvoicePreparation = {
    ...unpaidPreparation,
    paid_at: '2026-05-12',
};

describe('EaInvoiceDialog', () => {
    stubPreviewUrls();
    beforeEach(() => {
        vi.clearAllMocks();
        previewMutate.mockResolvedValue(undefined);
        vi.mocked(useEaInvoicePreparations).mockReturnValue(preparationsResult([]));
        vi.mocked(useEaNextInvoiceNumber).mockImplementation(
            (requestedYear) => nextNumberResult(`R-${requestedYear}-004`),
        );
        vi.mocked(createEaInvoicePreparation).mockResolvedValue({
            preparation: unpaidPreparation,
        });
        vi.mocked(markEaInvoicePreparationPaid).mockResolvedValue({
            preparation: paidPreparation,
        });
        vi.mocked(deleteEaInvoicePreparation).mockResolvedValue(undefined);
        vi.mocked(apiUpload).mockResolvedValue({document: {id: 99}});
    });

    it('übernimmt eine per Drag & Drop abgelegte PDF in dasselbe Upload-Feld', () => {
        renderDialog();

        fireEvent.drop(screen.getByTestId('ea-invoice-dialog-dropzone'), {
            dataTransfer: {files: [new File(['%PDF-1.4'], 'rechnung-drop.pdf', {type: 'application/pdf'})]},
        });

        expect(screen.getByText('Ausgewählt: rechnung-drop.pdf')).toBeVisible();
        expect(screen.queryByText(/Ohne Datei wird nur die Rechnung vorbereitet/)).not.toBeInTheDocument();
    });

    it('zeigt das ausgewählte Rechnungs-PDF vor dem Speichern als Vorschau (#298)', () => {
        renderDialog();

        fireEvent.change(screen.getByLabelText('Rechnung (PDF)'), {
            target: {files: [new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'})]},
        });

        const preview = screen.getByTestId('ea-invoice-dialog-preview');
        expect(preview.querySelector('iframe')).toHaveAttribute('src', 'blob:ea-preview');
        expect(screen.getByText('Ausgewählt: rechnung.pdf')).toBeVisible();
        fireEvent.click(within(preview).getByRole('button', {name: 'Auswahl entfernen'}));
        expect(screen.queryByTestId('ea-invoice-dialog-preview')).not.toBeInTheDocument();
        expect(apiUpload).not.toHaveBeenCalled();
    });

    it('legt eine vorbereitete Rechnung ohne Upload mit der vorbelegten Nummer und dem Monatsersten an', async () => {
        const user = userEvent.setup();
        renderDialog();

        expect(screen.getByLabelText('Rechnungsdatum')).toHaveValue('2026-05-01');
        expect(screen.getByTestId('ea-invoice-number')).toHaveTextContent(previewNumber);

        await user.type(screen.getByLabelText('Betrag (€)'), '149,00');
        await user.click(screen.getByRole('button', {name: 'Rechnung vorbereiten'}));

        await waitFor(() => expect(createEaInvoicePreparation).toHaveBeenCalledWith({
            invoice_number: previewNumber,
            year: 2026,
            month: 5,
            day: 1,
            amount_cents: 14900,
            document_id: null,
            note: null,
        }));
        expect(apiUpload).not.toHaveBeenCalled();
        expect(onCreated).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('lädt das PDF mit der vorbelegten Nummer hoch und verknüpft die zurückgegebene Dokument-ID', async () => {
        const user = userEvent.setup();
        renderDialog();

        const pdf = new File(['%PDF-1.4'], 'rechnung-0001.pdf', {type: 'application/pdf'});
        await user.upload(screen.getByLabelText('Rechnung (PDF)'), pdf);
        await user.type(screen.getByLabelText('Betrag (€)'), '149,00');
        await user.type(screen.getByLabelText('Notiz'), 'Anzahlung Projekt April');
        await user.click(screen.getByRole('button', {name: 'Rechnung vorbereiten'}));

        await waitFor(() => expect(apiUpload).toHaveBeenCalledTimes(1));
        const [url, body] = vi.mocked(apiUpload).mock.calls[0];
        expect(url).toBe('/api/management/ea/documents');
        expect(body).toBeInstanceOf(FormData);
        expect(body.get('file')).toBe(pdf);
        expect(body.get('year')).toBe('2026');
        expect(body.get('month')).toBe('5');
        expect(body.get('receipt_no')).toBe(previewNumber);

        await waitFor(() => expect(createEaInvoicePreparation).toHaveBeenCalledWith({
            invoice_number: previewNumber,
            year: 2026,
            month: 5,
            day: 1,
            amount_cents: 14900,
            document_id: 99,
            note: 'Anzahlung Projekt April',
        }));
        expect(onCreated).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('#265: zeigt die Nummer schreibgeschützt mit Hinweis und ohne Textfeld', () => {
        renderDialog();

        const dialog = screen.getByRole('dialog', {name: 'Rechnung vorbereiten'});
        expect(within(dialog).getByText('Rechnungsnummer')).toBeVisible();
        expect(within(dialog).getByTestId('ea-invoice-number')).toHaveTextContent(/^R-2026-\d{3,}$/);
        expect(within(dialog).getByText('Die Nummer wird beim Speichern verbindlich.')).toBeVisible();
        expect(within(dialog).queryByRole('textbox', {name: 'Rechnungsnummer'})).not.toBeInTheDocument();
        expect(dialog.querySelector('input[name="invoiceNumber"]')).toBeNull();
    });

    it('#265: zeigt während des Ladens einen Status und sperrt das Speichern', () => {
        vi.mocked(useEaNextInvoiceNumber).mockReturnValue(nextNumberResult('', true));
        renderDialog();

        expect(screen.getByRole('status')).toHaveTextContent('Nächste Rechnungsnummer wird geladen …');
        expect(screen.getByRole('button', {name: 'Rechnung vorbereiten'})).toBeDisabled();
    });

    it('#265: eine fehlgeschlagene Vorschau sperrt das Speichern auch mit alten Daten', () => {
        vi.mocked(useEaNextInvoiceNumber).mockReturnValue(nextNumberError());
        renderDialog();

        expect(screen.getByRole('alert'))
            .toHaveTextContent('Die nächste Rechnungsnummer konnte nicht geladen werden.');
        expect(screen.queryByTestId('ea-invoice-number')).toBeNull();
        expect(screen.getByRole('button', {name: 'Rechnung vorbereiten'})).toBeDisabled();
    });

    it('#265: holt die Vorschau beim Jahreswechsel des Rechnungsdatums neu', async () => {
        renderDialog();
        expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(2026);
        expect(screen.getByTestId('ea-invoice-number')).toHaveTextContent('R-2026-004');

        fireEvent.change(screen.getByLabelText('Rechnungsdatum'), {target: {value: '2027-01-15'}});

        await waitFor(() => expect(useEaNextInvoiceNumber).toHaveBeenCalledWith(2027));
        expect(screen.getByTestId('ea-invoice-number')).toHaveTextContent('R-2027-004');
    });

    it('#265: behält das Formular bei einer Duplikatmeldung und frischt die Vorschau auf', async () => {
        vi.mocked(createEaInvoicePreparation).mockRejectedValue(new Error(duplicateMessage));
        const user = userEvent.setup();
        renderDialog();

        await user.type(screen.getByLabelText('Betrag (€)'), '149,00');
        await user.click(screen.getByRole('button', {name: 'Rechnung vorbereiten'}));

        expect(await screen.findByRole('alert')).toHaveTextContent(duplicateMessage);
        expect(previewMutate).toHaveBeenCalledOnce();
        expect(screen.getByLabelText('Betrag (€)')).toHaveValue('149,00');
        expect(screen.getByTestId('ea-invoice-number')).toHaveTextContent(previewNumber);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('zeigt den Unbezahlt-Status und markiert die Rechnung mit dem Zahlungsdatum als bezahlt', async () => {
        vi.mocked(useEaInvoicePreparations).mockReturnValue(preparationsResult([unpaidPreparation]));
        const user = userEvent.setup();
        renderDialog();

        expect(screen.getAllByText('Unbezahlt')[0]).toBeVisible();
        expect(screen.getByText(/149,00\s*€/)).toBeVisible();

        await user.click(screen.getByRole('button', {name: 'Als bezahlt markieren'}));
        const payDate = screen.getByLabelText('Zahlungsdatum');
        expect(payDate).toHaveValue(localTodayIso());

        fireEvent.change(payDate, {target: {value: '2026-05-12'}});
        await user.click(screen.getByRole('button', {name: 'Zahlung speichern'}));

        await waitFor(() => expect(markEaInvoicePreparationPaid).toHaveBeenCalledWith(7, '2026-05-12'));
        expect(onCreated).toHaveBeenCalledOnce();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('zeigt bezahlte Rechnungen mit Zahlungsdatum und ohne Aktionen', () => {
        vi.mocked(useEaInvoicePreparations).mockReturnValue(preparationsResult([paidPreparation]));
        renderDialog();

        expect(screen.getByText('Bezahlt')).toBeVisible();
        expect(screen.getByText(/Bezahlt seit 12\.05\.2026/)).toBeVisible();
        expect(screen.queryByRole('button', {name: 'Als bezahlt markieren'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Löschen'})).not.toBeInTheDocument();
    });

    it('löscht nur eine unbezahlte Rechnung nach Bestätigung', async () => {
        vi.mocked(useEaInvoicePreparations).mockReturnValue(preparationsResult([unpaidPreparation]));
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByRole('button', {name: 'Löschen'}));
        expect(deleteEaInvoicePreparation).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', {name: 'Löschen bestätigen'}));

        await waitFor(() => expect(deleteEaInvoicePreparation).toHaveBeenCalledWith(7));
        expect(onCreated).toHaveBeenCalledOnce();
    });

    it('validiert den Betrag auf Deutsch ohne API-Aufruf', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByRole('button', {name: 'Rechnung vorbereiten'}));

        expect(await screen.findByText('Bitte einen gültigen Rechnungsbetrag über null angeben')).toBeVisible();
        expect(createEaInvoicePreparation).not.toHaveBeenCalled();
        expect(apiUpload).not.toHaveBeenCalled();
    });
});

describe('EaInvoiceDialog · einheitliche Wortwahl (#199)', () => {
    it('nennt Titel und Hinweis „Rechnung vorbereiten“ und kündigt die Buchung erst mit dem Zahlungsdatum an', () => {
        renderDialog();

        const dialog = screen.getByRole('dialog', {name: 'Rechnung vorbereiten'});
        expect(within(dialog).getByRole('heading', {name: 'Rechnung vorbereiten'})).toBeVisible();
        expect(within(dialog).getByRole('note')).toHaveTextContent(
            'Die Buchung entsteht erst, wenn Sie das Zahlungsdatum setzen.',
        );
        expect(within(dialog).queryByText('Rechnung erstellen')).not.toBeInTheDocument();
    });
});

describe('EaInvoiceDialog · Schließen-Konvention (#176)', () => {
    it('bietet genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByRole('dialog', {name: 'Rechnung vorbereiten'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
