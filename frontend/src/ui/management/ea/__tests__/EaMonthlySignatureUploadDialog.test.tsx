import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {apiDownload} from '../../../../api';
import {
    prepareEaClosing,
    revalidateEa,
    uploadSignedEaDocument,
    uploadSignedMonthlyEaDocument,
    type EaClosingPreparationResponse,
} from '../../../../logic/useEa';
import {monthPdfFailure, type MonthPdfFailure} from '../../../../logic/eaMonthlySignatureUpload';
import UIProvider from '../../../components/UIProvider';
import {renderWithProviders} from '../../../../test-setup';
import EaMonthlySignatureUploadDialog from '../EaMonthlySignatureUploadDialog';

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        revalidateEa: vi.fn(),
        uploadSignedMonthlyEaDocument: vi.fn(),
        uploadSignedEaDocument: vi.fn(),
        prepareEaClosing: vi.fn(),
    };
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 1, ne: 1, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 1, ne_sammel: 0, afa_sammel: 0},
    year: 2026,
    month: 5,
};

function renderDialog() {
    const onClose = vi.fn();
    const onRevalidated = vi.fn();
    renderWithProviders(
        <UIProvider>
            <EaMonthlySignatureUploadDialog
                year={2026}
                month={5}
                onClose={onClose}
                onRevalidated={onRevalidated}
            />
        </UIProvider>,
    );
    return {onClose, onRevalidated};
}

const fileInput = () => screen.getByTestId('ea-monthly-signature-file');
const dialog = () => screen.getByRole('dialog', {name: 'Monat signieren'});

/** The global toast region lives outside the dialog in UIProvider. */
function globalAlert() {
    const region = document.querySelector('.toast-global');
    if (!(region instanceof HTMLElement)) throw new Error('global toast region is missing');
    return region;
}

function chooseFile(file: File) {
    fireEvent.change(fileInput(), {target: {files: [file]}});
}

/** #316: a drop anywhere on the dialog must take the same path as the picker. */
function dropFile(file: File) {
    const dataTransfer = {files: [file]};
    fireEvent.dragOver(dialog(), {dataTransfer});
    fireEvent.drop(dialog(), {dataTransfer});
}

describe('EaMonthlySignatureUploadDialog — content-checked upload (#311)', () => {
    beforeEach(() => {
        vi.mocked(apiDownload).mockReset();
        vi.mocked(revalidateEa).mockReset().mockResolvedValue(undefined);
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset();
        vi.mocked(uploadSignedEaDocument).mockReset();
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('offers the ordinary monthly PDF download and the signed upload', () => {
        renderDialog();

        expect(dialog()).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-dialog')).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-download')).toHaveTextContent(
            'Aktuellen Monatsbericht herunterladen',
        );
        expect(screen.getByTestId('ea-monthly-signature-upload')).toHaveTextContent('Signierte PDF hochladen');
        // MS-06/MS-07: 44-px-Ziele und begrenzte, intern scrollbare Dialogbox.
        expect(screen.getByTestId('ea-monthly-signature-download')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-monthly-signature-upload')).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByTestId('ea-monthly-signature-dialog')).toHaveClass('max-h-90dvh', 'overflow-y-auto');
        expect(screen.getByTestId('ea-monthly-signature-source-hint')).toHaveTextContent(
            'Es entsteht kein Dokument, solange keine gültige signierte Monats-PDF hochgeladen wird.',
        );
        expect(fileInput()).toHaveAttribute('accept', 'application/pdf,.pdf');
        expect(screen.getByTestId('ea-monthly-signature-drop')).toHaveTextContent('Datei hierher ziehen');
    });

    it('downloads the side-effect-free month report and saves the server filename', async () => {
        const user = userEvent.setup();
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: 'Monatsbericht-2026-05.pdf'});
        const createObjectURL = vi.fn(() => 'blob:monthly');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const {onClose} = renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(
            '/api/management/ea/pdf/month?year=2026&month=5',
        ));
        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 5);
        expect(createObjectURL).toHaveBeenCalledWith(blob);
        expect(click).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:monthly');
        expect(screen.getByTestId('ea-monthly-signature-success')).toHaveTextContent(
            'Der aktuelle Monatsbericht wurde heruntergeladen. Bitte signieren Sie diese Datei extern und legen Sie sie anschließend hier ab.',
        );
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(globalAlert()).toBeEmptyDOMElement();
    });

    it('prepares the closing exactly once before requesting the monthly PDF', async () => {
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: null});
        vi.stubGlobal('URL', Object.assign(URL, {
            createObjectURL: vi.fn(() => 'blob:monthly'),
            revokeObjectURL: vi.fn(),
        }));
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        await waitFor(() => expect(apiDownload).toHaveBeenCalledOnce());
        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 5);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(apiDownload).mock.invocationCallOrder[0]);
    });

    it('does not download when the closing preparation is locked and shows the German reason', async () => {
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Der Monat ist gesperrt.'),
            {
                status: 409,
                info: {
                    error: 'Der Monat 05/2026 ist signiert. Die Abschlussvorbereitung ist nicht mehr möglich.',
                },
            },
        ));
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        const alert = await screen.findByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent(
            'Der Monat 05/2026 ist signiert. Die Abschlussvorbereitung ist nicht mehr möglich.',
        );
        expect(apiDownload).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ea-monthly-signature-success')).not.toBeInTheDocument();
    });

    it('shows every missing receipt of a 422 month report download in the dialog', async () => {
        vi.mocked(apiDownload).mockRejectedValue(Object.assign(
            new Error('Unvollständige Beleglage'),
            {
                status: 422,
                info: {
                    message: 'Der Monatsbericht ist unvollständig.',
                    missing_receipts: ['2026-A2', 'N-2026-001', 'N-2026-002'],
                    count: 3,
                },
            },
        ));
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        const alert = await screen.findByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent('Der Monatsbericht ist unvollständig.');
        expect(alert).toHaveTextContent('Fehlende Belege: 2026-A2, N-2026-001, N-2026-002');
        for (const receipt of ['2026-A2', 'N-2026-001', 'N-2026-002']) {
            expect(alert).toHaveTextContent(receipt);
        }
        expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/pdf/month?year=2026&month=5');
        expect(screen.queryByTestId('ea-monthly-signature-success')).not.toBeInTheDocument();
    });

    it('keeps the count when the 422 download error carries only a count', async () => {
        vi.mocked(apiDownload).mockRejectedValue(Object.assign(
            new Error('Unvollständige Beleglage'),
            {
                status: 422,
                info: {message: 'Der Monatsbericht ist unvollständig.', count: 2},
            },
        ));
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        const alert = await screen.findByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent('Fehlende Belege: 2');
    });

    it('keeps the German fallback when the download fails without a JSON body', async () => {
        vi.mocked(apiDownload).mockRejectedValue('boom');
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        const alert = await screen.findByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent('Der Monatsbericht konnte nicht heruntergeladen werden.');
        expect(alert).not.toHaveTextContent('Fehlende Belege');
    });

    it('rejects a non-PDF and an oversized PDF before any request', async () => {
        renderDialog();

        chooseFile(new File(['text'], 'notizen.txt', {type: 'text/plain'}));
        expect(await screen.findByTestId('ea-monthly-signature-error')).toHaveTextContent(
            'Bitte wählen Sie eine PDF-Datei aus.',
        );

        chooseFile(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'gross.pdf', {type: 'application/pdf'}));
        expect(await screen.findByTestId('ea-monthly-signature-error')).toHaveTextContent(
            'Die Datei ist zu groß. Maximal 10 MB erlaubt.',
        );
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(globalAlert()).toBeEmptyDOMElement();
    });

    it('uploads year, month and file, then shows a global success toast and closes', async () => {
        const signed = new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'});
        const {onClose, onRevalidated} = renderDialog();

        chooseFile(signed);

        await waitFor(() => expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            file: signed,
        }));
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
        const toast = globalAlert().querySelector('.alert-success');
        expect(toast).toHaveTextContent(
            'Die Signatur wurde hochgeladen. Der Monat ist jetzt gegen Änderungen gesperrt.',
        );
        expect(screen.queryByTestId('ea-monthly-signature-success')).not.toBeInTheDocument();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('uploads a PDF dropped anywhere on the dialog, then shows a global success toast and closes', async () => {
        const signed = new File(['%PDF-1.4 dropped'], 'signiert.pdf', {type: 'application/pdf'});
        const {onClose, onRevalidated} = renderDialog();

        dropFile(signed);

        await waitFor(() => expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            file: signed,
        }));
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
        const toast = globalAlert().querySelector('.alert-success');
        expect(toast).toHaveTextContent(
            'Die Signatur wurde hochgeladen. Der Monat ist jetzt gegen Änderungen gesperrt.',
        );
        expect(screen.queryByTestId('ea-monthly-signature-success')).not.toBeInTheDocument();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('shows the drop hint while dragging and rejects a dropped non-PDF without a request', async () => {
        renderDialog();
        const text = new File(['text'], 'notizen.txt', {type: 'text/plain'});
        const dataTransfer = {files: [text]};

        fireEvent.dragOver(dialog(), {dataTransfer});
        expect(screen.getByTestId('ea-monthly-signature-drop-overlay')).toBeVisible();

        fireEvent.drop(dialog(), {dataTransfer});
        expect(await screen.findByTestId('ea-monthly-signature-error')).toHaveTextContent(
            'Bitte wählen Sie eine PDF-Datei aus.',
        );
        expect(screen.queryByTestId('ea-monthly-signature-drop-overlay')).not.toBeInTheDocument();
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
    });

    // BV-01: eine Mehrfach-Ablage darf nie still auf die erste Datei
    // reduziert werden — nichts wird hochgeladen, alle Namen stehen da.
    it('weist eine Mehrfach-Ablage ohne Upload mit allen Dateinamen ab (BV-01)', async () => {
        const {onClose} = renderDialog();
        const first = new File(['%PDF-1.4 a'], 'signiert-a.pdf', {type: 'application/pdf'});
        const second = new File(['%PDF-1.4 b'], 'signiert-b.pdf', {type: 'application/pdf'});

        fireEvent.drop(dialog(), {dataTransfer: {files: [first, second]}});

        expect(await screen.findByTestId('ea-monthly-signature-error')).toHaveTextContent(
            'Es wurden mehrere Dateien abgelegt: signiert-a.pdf, signiert-b.pdf. Es wurde keine Datei hochgeladen — bitte legen Sie die signierte Datei einzeln ab.',
        );
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(uploadSignedEaDocument).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(dialog()).toBeVisible();
    });

    it('shows the German stale-content message and the same-dialog download hint', async () => {
        vi.mocked(uploadSignedMonthlyEaDocument).mockRejectedValue({
            info: {
                error: 'Die hochgeladene PDF entspricht nicht dem aktuellen Monatsbericht für 05/2026.',
                action: 'Erzeugen Sie den Monatsbericht neu, signieren Sie die aktuelle Fassung und laden Sie sie erneut hoch.',
                reason: 'stale_content',
            },
        });
        renderDialog();

        chooseFile(new File(['%PDF-1.4 stale'], 'alt.pdf', {type: 'application/pdf'}));

        const alert = await screen.findByTestId('ea-monthly-signature-error');
        expect(alert).toHaveTextContent('Die hochgeladene PDF entspricht nicht dem aktuellen Monatsbericht für 05/2026.');
        expect(alert).toHaveTextContent('Aktuellen Monatsbericht herunterladen');
        expect(alert).not.toHaveTextContent('and 1 more error');
        expect(globalAlert()).toBeEmptyDOMElement();
    });

    it('shows the server message without a download hint for an invalid signature', async () => {
        vi.mocked(uploadSignedMonthlyEaDocument).mockRejectedValue({
            info: {
                error: 'Die hochgeladene PDF-Datei enthält keine gültige Signatur über ihren eigenen Inhalt.',
                reason: 'invalid_signature',
            },
        });
        renderDialog();

        chooseFile(new File(['%PDF-1.4 unsigned'], 'unsigned.pdf', {type: 'application/pdf'}));

        const alert = await screen.findByTestId('ea-monthly-signature-error');
        expect(alert).toHaveTextContent('keine gültige Signatur');
        expect(alert).not.toHaveTextContent('Aktuellen Monatsbericht herunterladen');
        expect(globalAlert()).toBeEmptyDOMElement();
    });
});

describe('EaMonthlySignatureUploadDialog — Berichtigung mode (D-136)', () => {
    function renderCorrection(
        documentId: number | null = 42,
        preparationError: MonthPdfFailure | null = null,
    ) {
        const onClose = vi.fn();
        const onRevalidated = vi.fn();
        renderWithProviders(
            <UIProvider>
                <EaMonthlySignatureUploadDialog
                    year={2026}
                    month={5}
                    mode="correction"
                    documentId={documentId}
                    preparationError={preparationError}
                    onClose={onClose}
                    onRevalidated={onRevalidated}
                />
            </UIProvider>,
        );
        return {onClose, onRevalidated};
    }

    beforeEach(() => {
        vi.mocked(apiDownload).mockReset();
        vi.mocked(revalidateEa).mockReset().mockResolvedValue(undefined);
        vi.mocked(uploadSignedEaDocument).mockReset();
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset();
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('names the Berichtigung and downloads its unsigned document, not the month report', async () => {
        const user = userEvent.setup();
        const blob = new Blob(['%PDF-1.4 berichtigung'], {type: 'application/pdf'});
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: null});
        const createObjectURL = vi.fn(() => 'blob:berichtigung');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        renderCorrection();

        expect(screen.getByRole('dialog', {name: 'Berichtigung signieren'})).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-download')).toHaveTextContent('Berichtigung herunterladen');
        expect(screen.getByTestId('ea-monthly-signature-source-hint')).toHaveTextContent('alle steuerlich relevanten Änderungen');

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/documents/42/download');
        expect(apiDownload).not.toHaveBeenCalledWith('/api/management/ea/pdf/month?year=2026&month=5');
        // D-136: die Berichtigung wurde beim Öffnen serverseitig vorbereitet.
        expect(prepareEaClosing).not.toHaveBeenCalled();
        expect(click).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId('ea-monthly-signature-success')).toHaveTextContent(
            'Die Berichtigung wurde heruntergeladen.',
        );
    });

    it('uploads the signed Berichtigung to its document, revalidates, toasts and closes', async () => {
        const signed = new File(['%PDF-1.4 signed berichtigung'], 'signiert.pdf', {type: 'application/pdf'});
        const {onClose, onRevalidated} = renderCorrection();

        chooseFile(signed);

        await waitFor(() => expect(uploadSignedEaDocument).toHaveBeenCalledWith(42, signed));
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
        expect(globalAlert().querySelector('.alert-success')).toHaveTextContent(
            'Die signierte Berichtigung wurde hochgeladen. Der Monat ist wieder abgeschlossen.',
        );
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('takes the same correction upload path for a dropped file', async () => {
        const signed = new File(['%PDF-1.4 dropped berichtigung'], 'signiert.pdf', {type: 'application/pdf'});
        renderCorrection();
        const dialogElement = screen.getByTestId('ea-monthly-signature-dialog');
        const dataTransfer = {files: [signed]};

        fireEvent.dragOver(dialogElement, {dataTransfer});
        fireEvent.drop(dialogElement, {dataTransfer});

        await waitFor(() => expect(uploadSignedEaDocument).toHaveBeenCalledWith(42, signed));
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
    });

    it('shows the German 422 reason when no changes happened after the signature', () => {
        const preparationError = monthPdfFailure(
            Object.assign(new Error('Keine Änderungen seit der Signatur.'), {
                status: 422,
                info: {
                    message: 'Seit der Signatur gibt es keine Änderungen. Es wird kein Berichtigungs-PDF erzeugt.',
                    error: 'Keine Änderungen seit der Signatur.',
                },
            }),
            'Die Berichtigung konnte nicht erstellt werden.',
        );
        renderCorrection(42, preparationError);

        const alert = screen.getByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent('Seit der Signatur gibt es keine Änderungen.');
        expect(alert).not.toHaveTextContent('and 1 more error');
        expect(screen.getByTestId('ea-monthly-signature-download')).toBeEnabled();
        expect(uploadSignedEaDocument).not.toHaveBeenCalled();
    });

    it('lists every missing receipt of a German 422 correction PDF download', async () => {
        vi.mocked(apiDownload).mockRejectedValue(Object.assign(
            new Error('Unvollständige Beleglage'),
            {
                status: 422,
                info: {
                    message: 'Der Monat ist unvollständig.',
                    missing_receipts: ['R-1', 'R-2'],
                    count: 2,
                },
            },
        ));
        const user = userEvent.setup();
        renderCorrection();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        const alert = await screen.findByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent('Der Monat ist unvollständig.');
        expect(alert).toHaveTextContent('Fehlende Belege: R-1, R-2');
    });

    it('shows a German upload failure without closing or revalidating', async () => {
        vi.mocked(uploadSignedEaDocument).mockRejectedValue({
            info: {
                error: 'Die hochgeladene Berichtigung entspricht nicht dem aktuellen Nachweis.',
                reason: 'stale_content',
            },
        });
        const {onClose, onRevalidated} = renderCorrection();

        chooseFile(new File(['%PDF-1.4 stale'], 'alt.pdf', {type: 'application/pdf'}));

        const alert = await screen.findByTestId('ea-monthly-signature-error');
        expect(alert).toHaveTextContent('Die hochgeladene Berichtigung entspricht nicht dem aktuellen Nachweis.');
        expect(alert).toHaveTextContent('Berichtigung herunterladen');
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(onRevalidated).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
        expect(globalAlert()).toBeEmptyDOMElement();
    });

    // MS-05: ohne Berichtigung bleiben auch Upload-Knopf und Dropzone inaktiv,
    // und der Grund steht als sichtbarer deutscher Text im Dialog.
    it('disables download, upload and dropzone when the caller could not create a Berichtigung', () => {
        renderCorrection(null, {
            message: 'Keine Änderungen seit der Signatur.',
            missingReceipts: [],
            missingCount: null,
        });

        expect(screen.getByTestId('ea-monthly-signature-download')).toBeDisabled();
        expect(screen.getByTestId('ea-monthly-signature-upload')).toBeDisabled();
        expect(screen.getByTestId('ea-monthly-signature-file')).toBeDisabled();
        expect(screen.getByTestId('ea-monthly-signature-drop')).toHaveClass('cursor-not-allowed');
        expect(screen.getByTestId('ea-monthly-signature-correction-missing')).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-correction-missing')).toHaveTextContent(
            'Keine Berichtigung vorhanden. Bitte schließen Sie den Dialog und erzeugen Sie die Berichtigung erneut.',
        );
    });

    // MS-05: ein Drop im blockierten Zustand zeigt den Grund statt still nichts zu tun.
    it('shows the German reason on a drop when no Berichtigung exists', async () => {
        renderCorrection(null, {
            message: 'Keine Änderungen seit der Signatur.',
            missingReceipts: [],
            missingCount: null,
        });
        const signed = new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'});

        fireEvent.drop(screen.getByTestId('ea-monthly-signature-dialog'), {
            dataTransfer: {files: [signed]},
        });

        expect(await screen.findByTestId('ea-monthly-signature-error')).toHaveTextContent(
            'Keine Berichtigung vorhanden.',
        );
        expect(uploadSignedEaDocument).not.toHaveBeenCalled();
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
    });
});

describe('EaMonthlySignatureUploadDialog — close guard and accessible name (MS-04/MS-16)', () => {
    beforeEach(() => {
        vi.mocked(apiDownload).mockReset();
        vi.mocked(revalidateEa).mockReset().mockResolvedValue(undefined);
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset();
        vi.mocked(uploadSignedEaDocument).mockReset();
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('names the dialog by its visible heading via aria-labelledby', () => {
        renderDialog();

        const element = screen.getByTestId('ea-monthly-signature-dialog');
        const heading = screen.getByRole('heading', {name: 'Monat signieren'});
        expect(element).toHaveAttribute('aria-labelledby', heading.id);
        expect(screen.getByRole('dialog', {name: 'Monat signieren'})).toBe(element);
    });

    // MS-04: Escape schließt während des laufenden Uploads nicht; danach direkt.
    it('does not close on Escape while the upload runs, then closes directly', async () => {
        const user = userEvent.setup();
        type UploadResult = Awaited<ReturnType<typeof uploadSignedMonthlyEaDocument>>;
        let resolveUpload: (value: UploadResult) => void = () => undefined;
        vi.mocked(uploadSignedMonthlyEaDocument).mockReturnValue(new Promise<UploadResult>((resolve) => {
            resolveUpload = resolve;
        }));
        const {onClose, onRevalidated} = renderDialog();

        chooseFile(new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'}));

        expect(await screen.findByTestId('ea-monthly-signature-working')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Schließen'})).toBeDisabled();
        await user.keyboard('{Escape}');
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByTestId('ea-monthly-signature-dialog')).toBeVisible();

        await act(async () => {
            resolveUpload({} as UploadResult);
        });

        await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
    });
});
