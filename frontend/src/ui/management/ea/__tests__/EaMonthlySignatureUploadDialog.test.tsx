import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {fireEvent, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {apiDownload} from '../../../../api';
import {ensureSignableMonthlyDocument} from '../../../../logic/eaMonthlySignatureUpload';
import {
    revalidateEa,
    uploadSignedEaDocument,
    type EaDocument,
} from '../../../../logic/useEa';
import {renderWithProviders} from '../../../../test-setup';
import EaMonthlySignatureUploadDialog from '../EaMonthlySignatureUploadDialog';

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, revalidateEa: vi.fn(), uploadSignedEaDocument: vi.fn()};
});

vi.mock('../../../../logic/eaMonthlySignatureUpload', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/eaMonthlySignatureUpload')>();
    return {...actual, ensureSignableMonthlyDocument: vi.fn()};
});

const existing = {
    id: 7,
    year: 2026,
    month: 5,
    original_name: 'Monatsbericht-2026-05.pdf',
    signed_at: null,
} as EaDocument;

function renderDialog(documents: EaDocument[] = [existing]) {
    const onClose = vi.fn();
    const onRevalidated = vi.fn();
    renderWithProviders(
        <EaMonthlySignatureUploadDialog
            year={2026}
            month={5}
            documents={documents}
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

describe('EaMonthlySignatureUploadDialog — expliziter Upload (#309)', () => {
    beforeEach(() => {
        vi.mocked(apiDownload).mockReset();
        vi.mocked(revalidateEa).mockReset().mockResolvedValue(undefined);
        vi.mocked(uploadSignedEaDocument).mockReset();
        vi.mocked(ensureSignableMonthlyDocument).mockReset().mockResolvedValue(existing);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('offers exactly two explicit German actions and explains the signable source', () => {
        renderDialog();

        expect(screen.getByRole('dialog', {name: 'Signierte Monats-PDF hochladen'})).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-download')).toHaveTextContent(
            'Signierbares Monats-PDF herunterladen',
        );
        expect(screen.getByTestId('ea-monthly-signature-upload')).toHaveTextContent('Signierte PDF hochladen');
        expect(screen.getByTestId('ea-monthly-signature-source-hint')).toHaveTextContent(
            'Es wird ein vorhandenes signierbares Monats-PDF wiederverwendet.',
        );
        expect(fileInput()).toHaveAttribute('accept', 'application/pdf,.pdf');
    });

    it('downloads the marked bytes from the authenticated document URL', async () => {
        const user = userEvent.setup();
        const blob = new Blob(['%PDF-1.4 marker'], {type: 'application/pdf'});
        vi.mocked(apiDownload).mockResolvedValue({blob, filename: 'Monatsbericht-2026-05.pdf'});
        const createObjectURL = vi.fn(() => 'blob:signable');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        renderDialog();

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/documents/7/download'));
        expect(ensureSignableMonthlyDocument).toHaveBeenCalledWith([existing], 2026, 5);
        expect(createObjectURL).toHaveBeenCalledWith(blob);
        expect(click).toHaveBeenCalledTimes(1);
        expect(revokeObjectURL).toHaveBeenCalledWith('blob:signable');
        expect(screen.getByTestId('ea-monthly-signature-success')).toHaveTextContent(
            'Die signierbare Monats-PDF wurde heruntergeladen.',
        );
        // A reuse is read-only; no revalidation is needed.
        expect(revalidateEa).not.toHaveBeenCalled();
    });

    it('revalidates EA data after creating a new signable document', async () => {
        const user = userEvent.setup();
        const created = {...existing, id: 9, original_name: 'Monatsbericht-2026-05.pdf'};
        vi.mocked(ensureSignableMonthlyDocument).mockResolvedValue(created);
        vi.mocked(apiDownload).mockResolvedValue({
            blob: new Blob(['%PDF'], {type: 'application/pdf'}),
            filename: 'Monatsbericht-2026-05.pdf',
        });
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL: () => 'blob:new', revokeObjectURL: vi.fn()}));
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const {onRevalidated} = renderDialog([]);

        await user.click(screen.getByTestId('ea-monthly-signature-download'));

        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
        expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/documents/9/download');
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
        expect(uploadSignedEaDocument).not.toHaveBeenCalled();
    });

    it('uploads the signed PDF to the resolved document and revalidates', async () => {
        const signed = new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'});
        vi.mocked(uploadSignedEaDocument).mockResolvedValue({document: existing});
        const {onRevalidated} = renderDialog();

        chooseFile(signed);

        await waitFor(() => expect(uploadSignedEaDocument).toHaveBeenCalledWith(7, signed));
        await waitFor(() => expect(revalidateEa).toHaveBeenCalledOnce());
        expect(onRevalidated).toHaveBeenCalledOnce();
        expect(screen.getByTestId('ea-monthly-signature-success')).toHaveTextContent('Die Signatur wurde hochgeladen.');
    });

    it('shows the German rejection and the same-dialog download hint for a PDF without a marker', async () => {
        vi.mocked(uploadSignedEaDocument).mockRejectedValue({
            info: {
                error: 'Der Beleg-Marker fehlt in der hochgeladenen Datei.',
                action: 'Laden Sie die PDF-Datei aus diesem Portal erneut herunter.',
                reason: 'marker_missing',
            },
        });
        renderDialog();

        chooseFile(new File(['%PDF-1.4 standard'], 'monatsbericht.pdf', {type: 'application/pdf'}));

        const alert = await screen.findByTestId('ea-monthly-signature-error');
        expect(alert).toHaveTextContent('Der Beleg-Marker fehlt in der hochgeladenen Datei.');
        expect(alert).toHaveTextContent('Signierbares Monats-PDF herunterladen');
        expect(alert).not.toHaveTextContent('and 1 more error');
    });

    it('shows the server message without the download hint for an already signed document', async () => {
        vi.mocked(uploadSignedEaDocument).mockRejectedValue({
            status: 409,
            info: {
                error: 'Dieser Beleg ist bereits signiert. Eine erneute Signatur ist nicht möglich.',
                action: 'Erstellen Sie eine Berichtigung über „Beleg berichtigen".',
                reason: 'already_signed',
            },
        });
        renderDialog();

        chooseFile(new File(['%PDF-1.4 signed'], 'signiert.pdf', {type: 'application/pdf'}));

        const alert = await screen.findByTestId('ea-monthly-signature-error');
        expect(alert).toHaveTextContent('Dieser Beleg ist bereits signiert.');
        expect(alert).not.toHaveTextContent('Signierbares Monats-PDF herunterladen');
    });
});
