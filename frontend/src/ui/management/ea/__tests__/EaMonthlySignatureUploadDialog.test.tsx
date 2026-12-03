import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {apiDownload} from '../../../../api';
import {revalidateEa, uploadSignedMonthlyEaDocument} from '../../../../logic/useEa';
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
        <EaMonthlySignatureUploadDialog
            year={2026}
            month={5}
            onClose={onClose}
            onRevalidated={onRevalidated}
        />,
    );
    return {onClose, onRevalidated};
}

const fileInput = () => screen.getByTestId('ea-monthly-signature-file');

function chooseFile(file: File) {
    fireEvent.change(fileInput(), {target: {files: [file]}});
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

        expect(screen.getByRole('dialog', {name: 'Signierte Monats-PDF hochladen'})).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-download')).toHaveTextContent(
            'Aktuellen Monatsbericht herunterladen',
        );
        expect(screen.getByTestId('ea-monthly-signature-upload')).toHaveTextContent('Signierte PDF hochladen');
        expect(screen.getByTestId('ea-monthly-signature-source-hint')).toHaveTextContent(
            'Es entsteht kein Dokument, solange keine gültige signierte Monats-PDF hochgeladen wird.',
        );
        expect(fileInput()).toHaveAttribute('accept', 'application/pdf,.pdf');
    });

    it('downloads the side-effect-free month report and saves the server filename', async () => {
        const user = userEvent.setup();
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: 'Monatsbericht-2026-05.pdf'});
        const createObjectURL = vi.fn(() => 'blob:monthly');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(
            '/api/management/ea/pdf/month?year=2026&month=5',
        ));
        expect(createObjectURL).toHaveBeenCalledWith(blob);
        expect(click).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:monthly');
        expect(screen.getByTestId('ea-monthly-signature-success')).toHaveTextContent(
            'Der aktuelle Monatsbericht wurde heruntergeladen.',
        );
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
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
    });

    it('uploads year, month and file to the new endpoint and revalidates', async () => {
        const signed = new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'});
        const {onRevalidated} = renderDialog();

        chooseFile(signed);

        await waitFor(() => expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            file: signed,
        }));
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
        expect(screen.getByTestId('ea-monthly-signature-success')).toHaveTextContent('Die Signatur wurde hochgeladen.');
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
    });
});
