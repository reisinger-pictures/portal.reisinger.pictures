import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import ContractIdentityUpload from '../ContractIdentityUpload';
import { uploadIdentityDocument } from '../../logic/contractIdentityUpload';

vi.mock('../../logic/contractIdentityUpload', async importOriginal => {
    const actual = await importOriginal<typeof import('../../logic/contractIdentityUpload')>();
    return {...actual, uploadIdentityDocument: vi.fn()};
});

const mocks = vi.hoisted(() => ({
    createObjectURL: vi.fn(() => 'blob:ausweis'),
    revokeObjectURL: vi.fn(),
}));

describe('ContractIdentityUpload local preview (#354)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        Object.defineProperty(URL, 'createObjectURL', {
            value: mocks.createObjectURL, configurable: true, writable: true,
        });
        Object.defineProperty(URL, 'revokeObjectURL', {
            value: mocks.revokeObjectURL, configurable: true, writable: true,
        });
        vi.stubGlobal('FileReader', class {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            result = 'data:image/png;base64,cG5n';
            error = null;
            readAsDataURL() { this.onload?.(); }
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    const renderUpload = () => renderWithProviders(
        <ContractIdentityUpload personalToken="token" onVerified={vi.fn()} />,
    );

    it('shows the selected image as a data URL with its filename', async () => {
        const user = userEvent.setup();
        renderUpload();

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['png'], 'ausweis.png', {type: 'image/png'}),
        );

        expect(await screen.findByTestId('contract-identity-preview-image')).toHaveAttribute(
            'src', 'data:image/png;base64,cG5n',
        );
        expect(screen.getByTestId('contract-identity-preview')).toHaveTextContent('ausweis.png');
        expect(mocks.createObjectURL).not.toHaveBeenCalled();
    });

    it('frames a PDF and revokes its object URL when a new file replaces it', async () => {
        const user = userEvent.setup();
        renderUpload();

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['%PDF-1.4'], 'ausweis.pdf', {type: 'application/pdf'}),
        );
        expect(await screen.findByTestId('contract-identity-preview-frame')).toHaveAttribute(
            'src', 'blob:ausweis',
        );

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['png'], 'neuer-ausweis.png', {type: 'image/png'}),
        );

        expect(await screen.findByTestId('contract-identity-preview-image')).toBeInTheDocument();
        expect(screen.queryByTestId('contract-identity-preview-frame')).not.toBeInTheDocument();
        expect(screen.getByTestId('contract-identity-preview')).toHaveTextContent('neuer-ausweis.png');
        expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:ausweis');
    });

    // VT-14: a failed check must not throw the selection away — the signer
    // corrects the same photo instead of choosing the file again.
    it('keeps file and preview when verification is rejected', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadIdentityDocument).mockRejectedValueOnce(new Error('geprüft'));
        renderUpload();

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['png'], 'ausweis.png', {type: 'image/png'}),
        );
        expect(await screen.findByTestId('contract-identity-preview-image')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: 'Ausweis prüfen'}));

        expect(await screen.findByTestId('identity-rejection')).toBeInTheDocument();
        expect(screen.getByTestId('contract-identity-preview-image')).toBeInTheDocument();
        expect(screen.getByTestId('contract-identity-preview')).toHaveTextContent('ausweis.png');
        expect(screen.getByRole('button', {name: 'Ausweis prüfen'})).toBeEnabled();
    });

    it('offers a camera entry with capture and a way to open the chosen file (VT-04)', async () => {
        const user = userEvent.setup();
        renderUpload();

        const cameraInput = screen.getByLabelText('Mit Kamera fotografieren');
        expect(cameraInput).toHaveAttribute('capture', 'environment');
        expect(screen.getByText('Datei auswählen')).toHaveClass('min-h-11');
        expect(screen.getByRole('button', {name: 'Ausweis prüfen'})).toHaveClass('min-h-11');
        expect(screen.getByText(/vollständig, gerade und ohne Schatten oder Blendung/)).toBeInTheDocument();

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['png'], 'ausweis.png', {type: 'image/png'}),
        );
        expect(await screen.findByTestId('contract-identity-preview-image')).toBeInTheDocument();

        // Ready feedback (with honest size) appears before the check click.
        expect(screen.getByTestId('identity-file-ready')).toHaveTextContent('Datei bereit zur Prüfung');
        expect(screen.getByTestId('identity-file-ready')).toHaveTextContent('höchstens 10 MB');

        const openLink = screen.getByTestId('contract-identity-open-preview');
        expect(openLink).toHaveAttribute('href', 'data:image/png;base64,cG5n');
        expect(openLink).toHaveAttribute('target', '_blank');
        expect(openLink).toHaveTextContent('Bild in voller Größe öffnen');
        expect(openLink).toHaveClass('min-h-11');
    });

    it('gives a PDF an explicit open affordance next to the frame (VT-04)', async () => {
        const user = userEvent.setup();
        renderUpload();

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['%PDF-1.4'], 'ausweis.pdf', {type: 'application/pdf'}),
        );
        expect(await screen.findByTestId('contract-identity-preview-frame')).toBeInTheDocument();

        const openLink = screen.getByTestId('contract-identity-open-preview');
        expect(openLink).toHaveAttribute('href', 'blob:ausweis');
        expect(openLink).toHaveTextContent('PDF öffnen');
    });

    it('marks an unsupported type on selection without building a preview (VT-14)', async () => {
        renderUpload();

        // user-event refuses files the accept attribute excludes, so fire the
        // change directly — browsers with a weakened picker reach the same path.
        fireEvent.change(screen.getByLabelText(/Ausweisdokument/), {
            target: {files: [new File(['gif'], 'ausweis.gif', {type: 'image/gif'})]},
        });

        expect(await screen.findByTestId('identity-rejection')).toHaveTextContent('Dieses Dateiformat wird nicht unterstützt.');
        expect(screen.queryByTestId('contract-identity-preview')).not.toBeInTheDocument();
        expect(screen.queryByTestId('identity-file-ready')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Ausweis prüfen'})).toBeDisabled();
        expect(screen.getByText('ausweis.gif')).toBeInTheDocument();
        expect(vi.mocked(uploadIdentityDocument)).not.toHaveBeenCalled();
    });

    it('revokes a PDF object URL on unmount', async () => {
        const user = userEvent.setup();
        const {unmount} = renderUpload();

        await user.upload(
            screen.getByLabelText(/Ausweisdokument/),
            new File(['%PDF-1.4'], 'ausweis.pdf', {type: 'application/pdf'}),
        );
        expect(await screen.findByTestId('contract-identity-preview-frame')).toBeInTheDocument();

        unmount();

        expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:ausweis');
    });
});
