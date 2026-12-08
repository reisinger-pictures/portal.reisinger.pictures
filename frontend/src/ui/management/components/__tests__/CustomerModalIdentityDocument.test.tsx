import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import useSWR from 'swr';
import { renderWithProviders } from '../../../../test-setup';
import CustomerModal from '../CustomerModal';
import type { Customer } from '../../../../api';

vi.mock('swr', () => ({default: vi.fn()}));

const mocks = vi.hoisted(() => ({
    upload: vi.fn(),
}));

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {
        ...actual,
        uploadCustomerIdentityDocument: mocks.upload,
    };
});

const customer: Customer = {
    id: 'customer-anna',
    name: 'Anna Müller',
    company: null,
    email: 'anna@example.test',
    has_identity_document: false,
    has_model_age_proof: true,
};

describe('CustomerModal identity document (#351)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useSWR).mockReturnValue({
            data: [],
            error: undefined,
            isValidating: false,
            mutate: vi.fn(),
        } as never);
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

        const file = new File(['%PDF-1.4'], 'ausweis.pdf', {type: 'application/pdf'});
        await user.upload(screen.getByLabelText('Ausweis hochladen'), file);

        await waitFor(() => expect(mocks.upload).toHaveBeenCalledWith('customer-anna', file));
        expect(await screen.findByText('Ausweisdokument hinterlegt')).toBeInTheDocument();
        expect(onUploaded).toHaveBeenCalledTimes(1);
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
});
