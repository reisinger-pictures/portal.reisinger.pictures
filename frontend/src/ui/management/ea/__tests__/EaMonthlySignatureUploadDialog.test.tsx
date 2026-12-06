import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {apiDownload} from '../../../../api';
import {revalidateEa, uploadSignedMonthlyEaDocument} from '../../../../logic/useEa';
import UIProvider from '../../../components/UIProvider';
import {renderWithProviders} from '../../../../test-setup';
import EaMonthlySignatureUploadDialog from '../EaMonthlySignatureUploadDialog';

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, revalidateEa: vi.fn(), uploadSignedMonthlyEaDocument: vi.fn()};
});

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
