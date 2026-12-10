import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useSWR from 'swr';
import { renderWithProviders } from '../../../../test-setup';
import {IDENTITY_DOCUMENT_ACCEPT} from '../../../../logic/identityDocumentRules';
import CustomerModal from '../CustomerModal';
import type { Customer } from '../../../../api';

vi.mock('swr', () => ({default: vi.fn()}));

const mocks = vi.hoisted(() => ({
    upload: vi.fn(),
    download: vi.fn(),
    save: vi.fn(),
    createObjectURL: vi.fn(() => 'blob:ausweis'),
    revokeObjectURL: vi.fn(),
}));

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {
        ...actual,
        uploadCustomerIdentityDocument: mocks.upload,
        downloadCustomerIdentityDocument: mocks.download,
    };
});

vi.mock('../../../../logic/saveDownloadedFile', () => ({saveDownloadedFile: mocks.save}));

const customer: Customer = {
    id: 'customer-anna',
    name: 'Anna Müller',
    company: null,
    email: 'anna@example.test',
    has_identity_document: false,
    has_model_age_proof: true,
};

describe('CustomerModal identity document (#351/#354)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useSWR).mockReturnValue({
            data: [],
            error: undefined,
            isValidating: false,
            mutate: vi.fn(),
        } as never);
        Object.defineProperty(URL, 'createObjectURL', {
            value: mocks.createObjectURL, configurable: true, writable: true,
        });
        Object.defineProperty(URL, 'revokeObjectURL', {
            value: mocks.revokeObjectURL, configurable: true, writable: true,
        });
        // Deterministic FileReader: the CSP forbids blob: images, so the
        // preview must be a data: URL produced by readAsDataURL.
        vi.stubGlobal('FileReader', class {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            result = 'data:image/png;base64,cG5n';
            error = null;
            readAsDataURL() { this.onload?.(); }
        });
    });

    it('offers the upload only for an existing customer record', () => {
        const { rerender } = renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} />,
        );

        expect(screen.queryByTestId('customer-identity-document')).not.toBeInTheDocument();

        rerender(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        expect(screen.getByTestId('customer-identity-document')).toBeInTheDocument();
        expect(screen.getByText('Kein Ausweisdokument hinterlegt')).toBeInTheDocument();
        expect(screen.getByLabelText('Ausweis hochladen'))
            .toHaveAttribute('accept', IDENTITY_DOCUMENT_ACCEPT.join(','));
    });

    // KV-03/KV-05/KV-06: the format + 10-MB cap is stated before picking a
    // file, identity actions are 44px targets, and the dialog bounds its body
    // (scrollableBody) so the footer stays reachable on short viewports.
    it('states the format bound before selection and keeps identity actions at 44px in a bounded dialog', () => {
        renderWithProviders(
            <CustomerModal
                isOpen
                onClose={vi.fn()}
                onSave={vi.fn()}
                editingCustomer={{ ...customer, has_identity_document: true }}
            />,
        );

        expect(screen.getByTestId('customer-identity-format-hint')).toHaveTextContent('PNG, JPEG, WebP oder PDF, maximal 10 MB');
        expect(screen.getByRole('button', { name: 'Ausweis ansehen' })).toHaveClass('min-h-11');
        expect(screen.getByTestId('customer-identity-download')).toHaveClass('min-h-11');

        const box = screen.getByRole('dialog').querySelector('.modal-box');
        // ModalShell puts the bounded body inside the <form> (flex chain),
        // so it is a descendant of the box, not a direct child.
        const body = box?.querySelector('.flex.flex-col.flex-1.min-h-0 > .overflow-y-auto');
        expect(body).not.toBeNull();
        expect(body).toHaveTextContent('Ausweisdokument');
        expect(body?.querySelector('button[type="submit"]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Speichern' })).toBeInTheDocument();
    });

    it('uploads the encrypted document and reports the new presence flag', async () => {
        const user = userEvent.setup();
        const onUploaded = vi.fn();
        mocks.upload.mockResolvedValue({...customer, has_identity_document: true});

        renderWithProviders(
            <CustomerModal
                isOpen
                onClose={vi.fn()}
                onSave={vi.fn()}
                editingCustomer={customer}
                onIdentityDocumentUploaded={onUploaded}
            />,
        );

        const file = new File(['png'], 'ausweis.png', {type: 'image/png'});
        await user.upload(screen.getByLabelText('Ausweis hochladen'), file);

        await waitFor(() => expect(mocks.upload).toHaveBeenCalledWith('customer-anna', file));
        expect(await screen.findByText('Ausweisdokument hinterlegt')).toBeInTheDocument();
        expect(onUploaded).toHaveBeenCalledTimes(1);
    });

    // #399/R7: accept + 10-MiB pre-check at the picker — German inline error,
    // no preview build and no upload request for a file that cannot pass.
    it('rejects a wrong file type at the identity picker with the German inline error', async () => {
        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        const file = new File(['txt'], 'notizen.txt', {type: 'text/plain'});
        fireEvent.change(screen.getByLabelText('Ausweis hochladen'), {target: {files: [file]}});

        expect(await screen.findByText(
            'Bitte laden Sie ein PNG-, JPEG-, WebP- oder PDF-Dokument hoch, das höchstens 10 MB groß ist.',
        )).toBeInTheDocument();
        expect(mocks.upload).not.toHaveBeenCalled();
        expect(screen.queryByTestId('customer-identity-preview')).not.toBeInTheDocument();
    });

    it('rejects an oversized identity file at the picker before any upload (#399/R7)', async () => {
        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        const file = new File(['png'], 'ausweis.png', {type: 'image/png'});
        Object.defineProperty(file, 'size', {value: 10 * 1024 * 1024 + 1});
        fireEvent.change(screen.getByLabelText('Ausweis hochladen'), {target: {files: [file]}});

        expect(await screen.findByText('Die Datei ist zu groß. Maximal 10 MB erlaubt.')).toBeInTheDocument();
        expect(mocks.upload).not.toHaveBeenCalled();
    });

    it('keeps the previous state and shows the German error when the upload fails', async () => {
        const user = userEvent.setup();
        mocks.upload.mockRejectedValue(new Error('Das Dokument konnte nicht gespeichert werden.'));

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        await user.upload(
            screen.getByLabelText('Ausweis hochladen'),
            new File(['%PDF-1.4'], 'ausweis.pdf', {type: 'application/pdf'}),
        );

        expect(await screen.findByText('Das Dokument konnte nicht gespeichert werden.')).toBeInTheDocument();
        expect(screen.getByText('Kein Ausweisdokument hinterlegt')).toBeInTheDocument();
    });

    it('shows a local data-URL preview as soon as a file is selected', async () => {
        const user = userEvent.setup();
        mocks.upload.mockResolvedValue({...customer, has_identity_document: true});

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        await user.upload(
            screen.getByLabelText('Ausweis hochladen'),
            new File(['png'], 'ausweis.png', {type: 'image/png'}),
        );

        const preview = await screen.findByTestId('customer-identity-preview');
        expect(
            screen.getByTestId('customer-identity-preview-image').getAttribute('src'),
        ).toMatch(/^data:image\/png;/);
        expect(preview).toHaveTextContent('ausweis.png');
        expect(mocks.upload).toHaveBeenCalledWith('customer-anna', expect.any(File));
        expect(mocks.createObjectURL).not.toHaveBeenCalled();
    });

    it('keeps the newest preview when two selections finish out of order (#354)', async () => {
        const user = userEvent.setup();
        mocks.upload.mockResolvedValue({...customer, has_identity_document: true});

        // Both selections stay pending until the test completes their readers;
        // the newest one is resolved first to reproduce the stale-completion race.
        const readers: Array<{filename: string; finish: () => void}> = [];
        vi.stubGlobal('FileReader', class {
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            result = '';
            error = null;
            filename = '';
            readAsDataURL(blob: Blob) {
                this.filename = blob instanceof File ? blob.name : '';
                readers.push({
                    filename: this.filename,
                    finish: () => {
                        this.result = this.filename === 'neuest.png'
                            ? 'data:image/png;base64,bmV1ZXN0'
                            : 'data:image/png;base64,YWVsdGVy';
                        this.onload?.();
                    },
                });
            }
        });

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        const input = screen.getByLabelText('Ausweis hochladen');
        await user.upload(input, new File(['old'], 'aelter.png', {type: 'image/png'}));
        await user.upload(input, new File(['new'], 'neuest.png', {type: 'image/png'}));

        expect(readers.map(reader => reader.filename)).toEqual(['aelter.png', 'neuest.png']);
        expect(mocks.upload).not.toHaveBeenCalled();

        const older = readers.find(reader => reader.filename === 'aelter.png');
        const newest = readers.find(reader => reader.filename === 'neuest.png');
        if (!older || !newest) throw new Error('Zwei ausstehende FileReader erwartet');

        await act(async () => { newest.finish(); });
        expect(screen.getByTestId('customer-identity-preview')).toHaveTextContent('neuest.png');
        expect(screen.getByTestId('customer-identity-preview-image')).toHaveAttribute(
            'src', 'data:image/png;base64,bmV1ZXN0',
        );
        expect(mocks.upload).toHaveBeenCalledTimes(1);
        expect(mocks.upload).toHaveBeenCalledWith('customer-anna', expect.objectContaining({name: 'neuest.png'}));

        await act(async () => { older.finish(); });
        expect(screen.getByTestId('customer-identity-preview')).toHaveTextContent('neuest.png');
        expect(screen.getByTestId('customer-identity-preview-image')).toHaveAttribute(
            'src', 'data:image/png;base64,bmV1ZXN0',
        );
        expect(mocks.upload).toHaveBeenCalledTimes(1);
    });

    it('keeps the identity upload keyboard-focusable with a 44px label target (KV-01)', async () => {
        const user = userEvent.setup();

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={customer} />,
        );

        const input = screen.getByLabelText('Ausweis hochladen');
        expect(input).toHaveClass('sr-only');
        expect(input).not.toHaveClass('hidden');

        const label = input.closest('label');
        expect(label).toHaveClass('min-h-11');
        expect(label?.className).toContain('focus-within:ring-2');

        for (let attempt = 0; attempt < 40 && document.activeElement !== input; attempt += 1) {
            await user.tab();
        }
        expect(input).toHaveFocus();
    });

    it('asks for confirmation before replacing a stored document and uploads only on confirm (KV-02)', async () => {
        const user = userEvent.setup();
        const stored = {...customer, has_identity_document: true};
        mocks.upload.mockResolvedValue({...stored});

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={stored} />,
        );

        expect(screen.getByText('Ausweisdokument hinterlegt')).toBeInTheDocument();

        const file = new File(['png'], 'neuer-ausweis.png', {type: 'image/png'});
        await user.upload(screen.getByLabelText('Ausweis ersetzen'), file);

        const confirmation = await screen.findByTestId('customer-identity-replace-confirm');
        expect(confirmation).toHaveTextContent('Das bisherige Ausweisdokument wird durch neuer-ausweis.png ersetzt');
        expect(mocks.upload).not.toHaveBeenCalled();

        await user.click(within(confirmation).getByRole('button', {name: 'Abbrechen'}));

        expect(screen.queryByTestId('customer-identity-replace-confirm')).not.toBeInTheDocument();
        expect(mocks.upload).not.toHaveBeenCalled();
        expect(screen.getByText('Ausweisdokument hinterlegt')).toBeInTheDocument();

        await user.upload(screen.getByLabelText('Ausweis ersetzen'), file);
        await screen.findByTestId('customer-identity-replace-confirm');
        await user.click(screen.getByRole('button', {name: 'Ausweis ersetzen'}));

        await waitFor(() => expect(mocks.upload).toHaveBeenCalledWith('customer-anna', file));
    });

    it('previews a stored document through the authenticated delivery endpoint', async () => {
        const user = userEvent.setup();
        const stored = {...customer, has_identity_document: true};
        mocks.download.mockResolvedValue({
            blob: new Blob(['png'], {type: 'image/png'}),
            filename: 'ausweis.png',
        });

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={stored} />,
        );

        await user.click(screen.getByRole('button', {name: 'Ausweis ansehen'}));

        expect(await screen.findByTestId('customer-identity-preview-image')).toHaveAttribute(
            'src', 'data:image/png;base64,cG5n',
        );
        expect(mocks.download).toHaveBeenCalledWith('customer-anna', false);
    });

    it('frames a stored PDF with a blob URL and revokes it when the preview closes', async () => {
        const user = userEvent.setup();
        const stored = {...customer, has_identity_document: true};
        mocks.download.mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: 'ausweis.pdf',
        });

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={stored} />,
        );

        await user.click(screen.getByRole('button', {name: 'Ausweis ansehen'}));
        expect(await screen.findByTestId('customer-identity-preview-frame')).toHaveAttribute(
            'src', 'blob:ausweis',
        );

        await user.click(screen.getByRole('button', {name: 'Vorschau schließen'}));
        expect(screen.queryByTestId('customer-identity-preview')).not.toBeInTheDocument();
        expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:ausweis');
    });

    it('downloads a stored document with the attachment flag', async () => {
        const user = userEvent.setup();
        const stored = {...customer, has_identity_document: true};
        const blob = new Blob(['png'], {type: 'image/png'});
        mocks.download.mockResolvedValue({blob, filename: 'ausweis.png'});

        renderWithProviders(
            <CustomerModal isOpen onClose={vi.fn()} onSave={vi.fn()} editingCustomer={stored} />,
        );

        await user.click(screen.getByTestId('customer-identity-download'));

        await waitFor(() => expect(mocks.download).toHaveBeenCalledWith('customer-anna', true));
        expect(mocks.save).toHaveBeenCalledWith(blob, 'ausweis.png', 'ausweis.bin');
    });
});
