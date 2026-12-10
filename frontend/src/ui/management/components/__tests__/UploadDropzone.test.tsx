import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import UploadDropzone from '../UploadDropzone';

const { apiUploadMock, showToastMock } = vi.hoisted(() => ({
    apiUploadMock: vi.fn(),
    showToastMock: vi.fn(),
}));

vi.mock('../../../../api', () => ({
    apiUpload: apiUploadMock,
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: showToastMock }),
}));

describe('UploadDropzone', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        apiUploadMock.mockResolvedValue({ success: true });
    });

    it('sends each selected file through the shared multipart API helper', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]');
        expect(input).not.toBeNull();
        const picker = screen.getByText('Dateien auswählen');
        expect(picker).toBeVisible();
        expect(picker).toHaveClass('min-h-11');
        const openPicker = vi.spyOn(input as HTMLInputElement, 'click');
        fireEvent.click(picker);
        expect(openPicker).toHaveBeenCalledTimes(1);
        openPicker.mockRestore();

        const file = new File(['image'], 'photo.jpg', {type: 'image/jpeg'});
        await user.upload(input as HTMLInputElement, file);

        await waitFor(() => expect(apiUploadMock).toHaveBeenCalledTimes(1));
        const [url, body] = apiUploadMock.mock.calls[0];
        expect(url).toBe('/api/management/upload');
        expect(body).toBeInstanceOf(FormData);
        expect(body.get('gallery_id')).toBe('gallery-1');
        expect(body.get('replace')).toBe('0');
        expect(body.get('file')).toBe(file);
        await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1));
        expect(showToastMock).toHaveBeenCalledWith('success', '1 Bild(er) hochgeladen');
        expect(screen.queryByText('Lade hoch... Bitte warten.')).not.toBeInTheDocument();
    });

    // #399/R7: picker and drop share the accept/size pre-check — a wrong type
    // never reaches the multipart request.
    it('rejects a non-JPEG file at the picker with the German toast and no upload', () => {
        const onUploadComplete = vi.fn();
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;

        // fireEvent statt user.upload: userEvent filtert nach `accept` und
        // würde die Guard-Meldung selbst umgehen.
        const file = new File(['png'], 'photo.png', {type: 'image/png'});
        fireEvent.change(input, {target: {files: [file]}});

        expect(apiUploadMock).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', 'Bitte laden Sie eine gültige Datei hoch.');
        expect(onUploadComplete).not.toHaveBeenCalled();
    });

    it('rejects a file over the 20 MiB server limit before the request (#399/R7)', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;

        const file = new File(['image'], 'too-big.jpg', {type: 'image/jpeg'});
        Object.defineProperty(file, 'size', {value: 20 * 1024 * 1024 + 1});
        await user.upload(input, file);

        expect(apiUploadMock).not.toHaveBeenCalled();
        expect(showToastMock).toHaveBeenCalledWith('error', 'Die Datei ist zu groß. Maximal 20 MB erlaubt.');
        expect(onUploadComplete).not.toHaveBeenCalled();
    });

    // GA-01/owner decision 2026-12-10: all files sequentially, one visible
    // result per file, summary counts, and the input resets for a re-pick.
    it('lädt drei Dateien nacheinander hoch und zeigt je Datei ein Ergebnis', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        const uploadedNames: string[] = [];
        apiUploadMock.mockImplementation(async (_url: string, body: FormData) => {
            const file = body.get('file') as File;
            uploadedNames.push(file.name);
            if (file.name === 'zwei.jpg') throw new Error('Die Datei ist ungültig.');
            return {success: true};
        });
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;
        const first = new File(['image'], 'eins.jpg', {type: 'image/jpeg'});
        const second = new File(['image'], 'zwei.jpg', {type: 'image/jpeg'});
        const third = new File(['image'], 'drei.jpg', {type: 'image/jpeg'});

        await user.upload(input, [first, second, third]);

        await waitFor(() => expect(screen.getByTestId('gallery-upload-result-2')).toBeVisible());
        expect(uploadedNames).toEqual(['eins.jpg', 'zwei.jpg', 'drei.jpg']);
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('eins.jpg');
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('hochgeladen');
        expect(screen.getByTestId('gallery-upload-result-1')).toHaveTextContent('zwei.jpg');
        expect(screen.getByTestId('gallery-upload-result-1')).toHaveTextContent('Die Datei ist ungültig.');
        expect(screen.getByTestId('gallery-upload-result-2')).toHaveTextContent('drei.jpg');
        expect(screen.getByTestId('gallery-upload-result-2')).toHaveTextContent('hochgeladen');
        expect(screen.getByTestId('gallery-upload-summary'))
            .toHaveTextContent('2 Bild(er) hochgeladen, 1 fehlgeschlagen.');
        expect(onUploadComplete).toHaveBeenCalledTimes(1);
        // Input reset: the same file can be chosen again.
        expect(input.value).toBe('');
        await user.upload(input, new File(['image'], 'eins.jpg', {type: 'image/jpeg'}));
        await waitFor(() => expect(uploadedNames).toEqual(['eins.jpg', 'zwei.jpg', 'drei.jpg', 'eins.jpg']));
    });

    // GA-04: the picker is a real labelled button (the only entry on touch
    // devices); the drag hint is secondary text next to it.
    it('bietet den Upload über einen beschrifteten Button an', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );

        const picker = screen.getByLabelText('Dateien auswählen');
        expect(picker).toHaveAttribute('type', 'file');
        expect(screen.getByText('Dateien auswählen')).toBeVisible();
        expect(screen.getByText('Bilder hochladen')).toBeVisible();

        await user.upload(picker as HTMLInputElement, new File(['image'], 'per-button.jpg', {type: 'image/jpeg'}));
        await waitFor(() => expect(apiUploadMock).toHaveBeenCalledTimes(1));
    });

    // GA-09: the replace checkbox reaches the request as replace=1.
    it('sendet replace=1, wenn Überschreiben aktiviert ist', async () => {
        const user = userEvent.setup();
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={vi.fn()} />,
        );

        await user.click(screen.getByRole('checkbox', {name: /Dateinamen überschreiben/}));
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;
        await user.upload(input, new File(['image'], 'photo.jpg', {type: 'image/jpeg'}));

        await waitFor(() => expect(apiUploadMock).toHaveBeenCalledTimes(1));
        expect(apiUploadMock.mock.calls[0][1].get('replace')).toBe('1');
    });

    // GA-09: a dropped non-JPEG is rejected locally (no request) and reported
    // per file in the result list instead of vanishing.
    it('lehnt eine gedroppte PNG lokal ab und listet sie als Fehler', async () => {
        const onUploadComplete = vi.fn();
        renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const dropArea = screen.getByText(/oder Bilder hierher ziehen/).closest('div');

        fireEvent.drop(dropArea as HTMLElement, {
            dataTransfer: {files: [new File(['png'], 'drop.png', {type: 'image/png'})]},
        });

        await waitFor(() => expect(screen.getByTestId('gallery-upload-result-0')).toBeVisible());
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('drop.png');
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('Bitte laden Sie eine gültige Datei hoch.');
        expect(apiUploadMock).not.toHaveBeenCalled();
        expect(onUploadComplete).not.toHaveBeenCalled();
    });

    it('zeigt auch für einen Drop je Datei ein Ergebnis', async () => {
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={vi.fn()} />,
        );
        const dropArea = screen.getByText(/oder Bilder hierher ziehen/).closest('div');

        fireEvent.drop(dropArea as HTMLElement, {
            dataTransfer: {files: [
                new File(['image'], 'drop-eins.jpg', {type: 'image/jpeg'}),
                new File(['image'], 'drop-zwei.jpg', {type: 'image/jpeg'}),
            ]},
        });

        await waitFor(() => expect(screen.getByTestId('gallery-upload-result-1')).toBeVisible());
        expect(apiUploadMock).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('drop-eins.jpg');
        expect(screen.getByTestId('gallery-upload-result-1')).toHaveTextContent('drop-zwei.jpg');
        expect(container.querySelector('input[type="file"]')).not.toBeNull();
    });

    // FE-3 regression: a rejected upload (e.g. HTTP 422) must surface an error
    // toast instead of silently no-oping.
    it('shows the thrown error message and skips onUploadComplete when every file fails', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        apiUploadMock.mockRejectedValue(new Error('Die Datei ist ungültig.'));
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]');

        const file = new File(['image'], 'photo.jpg', {type: 'image/jpeg'});
        await user.upload(input as HTMLInputElement, file);

        await waitFor(() => expect(apiUploadMock).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(showToastMock).toHaveBeenCalledWith('error', 'Die Datei ist ungültig.'));
        expect(onUploadComplete).not.toHaveBeenCalled();
        expect(showToastMock).not.toHaveBeenCalledWith('success', expect.anything());
    });

    // GA-02 regression: a running batch shows a counter and can be aborted.
    // The abort stops the in-flight request (signal reaches apiUpload), the
    // remaining files are reported as aborted in the result list instead of
    // vanishing, and the already-uploaded file still counts as success.
    it('zeigt den Fortschritt und bricht auf Wunsch ab, ohne Dateien still zu verlieren', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        apiUploadMock.mockImplementation(async (_url: string, body: FormData, options: {signal: AbortSignal}) => {
            const file = body.get('file') as File;
            if (file.name === 'eins.jpg') return {success: true};
            return new Promise((_resolve, reject) => {
                options.signal.addEventListener('abort', () => {
                    reject(Object.assign(new Error('The operation was aborted.'), {name: 'AbortError'}));
                });
            });
        });
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;

        await user.upload(input, [
            new File(['image'], 'eins.jpg', {type: 'image/jpeg'}),
            new File(['image'], 'zwei.jpg', {type: 'image/jpeg'}),
            new File(['image'], 'drei.jpg', {type: 'image/jpeg'}),
        ]);

        // Counter while the second of three files is in flight.
        await waitFor(() => expect(screen.getByText(/Bild 2 von 3 wird hochgeladen/)).toBeVisible());
        // The transport receives the abort signal.
        expect(apiUploadMock.mock.calls[1][2].signal).toBeInstanceOf(AbortSignal);

        await user.click(screen.getByRole('button', {name: 'Upload abbrechen'}));

        await waitFor(() => expect(screen.getByTestId('gallery-upload-result-2')).toBeVisible());
        expect(apiUploadMock).toHaveBeenCalledTimes(2);
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('eins.jpg');
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('hochgeladen');
        expect(screen.getByTestId('gallery-upload-result-1')).toHaveTextContent('zwei.jpg');
        expect(screen.getByTestId('gallery-upload-result-1')).toHaveTextContent('Upload abgebrochen.');
        expect(screen.getByTestId('gallery-upload-result-2')).toHaveTextContent('drei.jpg');
        expect(screen.getByTestId('gallery-upload-result-2')).toHaveTextContent('Upload abgebrochen.');
        expect(screen.getByTestId('gallery-upload-summary'))
            .toHaveTextContent('1 Bild(er) hochgeladen, 2 fehlgeschlagen.');
        expect(onUploadComplete).toHaveBeenCalledTimes(1);
        // No phantom progress after the abort settled.
        expect(screen.queryByText(/wird hochgeladen/)).not.toBeInTheDocument();
    });

    // GA-01 completion: failed files of a batch can be retried without
    // re-picking them; only the failed files are sent again.
    it('versucht fehlgeschlagene Dateien erneut, ohne sie neu auszuwählen', async () => {
        const user = userEvent.setup();
        const onUploadComplete = vi.fn();
        const attempts: Record<string, number> = {};
        apiUploadMock.mockImplementation(async (_url: string, body: FormData) => {
            const file = body.get('file') as File;
            attempts[file.name] = (attempts[file.name] ?? 0) + 1;
            if (file.name === 'zwei.jpg' && attempts[file.name] === 1) {
                throw new Error('Die Datei ist ungültig.');
            }
            return {success: true};
        });
        const {container} = renderWithProviders(
            <UploadDropzone galleryId="gallery-1" onUploadComplete={onUploadComplete} />,
        );
        const input = container.querySelector('input[type="file"]') as HTMLInputElement;

        await user.upload(input, [
            new File(['image'], 'eins.jpg', {type: 'image/jpeg'}),
            new File(['image'], 'zwei.jpg', {type: 'image/jpeg'}),
        ]);
        await waitFor(() => expect(screen.getByTestId('gallery-upload-result-1')).toHaveTextContent('Die Datei ist ungültig.'));

        await user.click(screen.getByRole('button', {name: 'Fehlgeschlagene erneut versuchen'}));

        await waitFor(() => expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('zwei.jpg'));
        expect(attempts).toEqual({'eins.jpg': 1, 'zwei.jpg': 2});
        expect(screen.getByTestId('gallery-upload-result-0')).toHaveTextContent('hochgeladen');
        expect(screen.queryByRole('button', {name: 'Fehlgeschlagene erneut versuchen'})).not.toBeInTheDocument();
    });
});
