import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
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

    it('clears the preview when verification is rejected', async () => {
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
        expect(screen.queryByTestId('contract-identity-preview')).not.toBeInTheDocument();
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
