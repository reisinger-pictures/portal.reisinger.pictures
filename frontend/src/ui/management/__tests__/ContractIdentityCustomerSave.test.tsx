import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderWithProviders} from '../../../test-setup';
import ContractIdentityCustomerSave from '../ContractIdentityCustomerSave';
import type {ContractSigner} from '../../../logic/useContractManagement';
import type {ApiError} from '../../../api';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const signer: ContractSigner = {
    id: 'signer-1',
    contract_id: CONTRACT_ID,
    name: 'Anna Müller',
    email: 'anna@example.test',
    party_kind: 'customer',
    status: 'joined',
    signed_at: null,
    created_at: '2026-01-01T00:00:00Z',
    identity_document_status: 'verified',
    identity_document_valid: true,
    identity_document_invalidated_at: null,
};

const mocks = vi.hoisted(() => ({
    save: vi.fn(),
    onSaved: vi.fn(async () => undefined),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        saveContractSignerCustomer: mocks.save,
    };
});

function render(signerOverride: Partial<ContractSigner> = {}) {
    return renderWithProviders(
        <ContractIdentityCustomerSave
            contractId={CONTRACT_ID}
            signer={{...signer, ...signerOverride}}
            onSaved={mocks.onSaved}
        />,
    );
}

function apiError(message: string, info: unknown): ApiError {
    const error = new Error(message) as ApiError;
    error.info = info;
    return error;
}

describe('ContractIdentityCustomerSave', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.onSaved.mockResolvedValue(undefined);
    });

    it('offers the checkbox only for a verified document that was not invalidated', () => {
        const {unmount} = render({identity_document_status: 'none'});
        expect(screen.queryByTestId('customer-save-checkbox-signer-1')).not.toBeInTheDocument();
        unmount();

        const rejected = render({identity_document_status: 'rejected'});
        expect(screen.queryByTestId('customer-save-checkbox-signer-1')).not.toBeInTheDocument();
        rejected.unmount();

        const invalidated = render({identity_document_invalidated_at: '2026-01-02T00:00:00Z'});
        expect(screen.queryByTestId('customer-save-checkbox-signer-1')).not.toBeInTheDocument();
        invalidated.unmount();

        render();
        expect(screen.getByTestId('customer-save-checkbox-signer-1')).toBeInTheDocument();
    });

    it('never offers the panel for the photographer party', () => {
        render({party_kind: 'photographer'});
        expect(screen.queryByTestId('customer-save-checkbox-signer-1')).not.toBeInTheDocument();
        expect(screen.queryByTestId('customer-save-panel-signer-1')).not.toBeInTheDocument();
    });

    it('warns about same-name customers, requires confirmation without an e-mail and saves afterwards', async () => {
        const user = userEvent.setup();
        mocks.save
            .mockRejectedValueOnce(apiError(
                'Ohne E-Mail-Adresse wird kein bestehender Kunde automatisch zugeordnet.',
                {
                    reason: 'confirmation_required',
                    confirmation: 'create_without_email',
                    duplicates: [{id: 'customer-1', name: 'Anna Müller', email: null}],
                },
            ))
            .mockResolvedValueOnce({
                success: true,
                signer_id: signer.id,
                customer: {id: 'customer-1', name: 'Anna Müller', email: null},
                created: true,
                duplicate_warning: 'Achtung: 1 bestehende(r) Kunde(n) mit ähnlichem Namen.',
                document: {id: 7, checked_at: '2026-01-03T00:00:00Z'},
            });

        render();
        await user.click(screen.getByTestId('customer-save-checkbox-signer-1'));
        const email = screen.getByTestId('customer-save-email-signer-1');
        expect(email).toHaveValue('anna@example.test');
        await user.clear(email);
        await user.click(screen.getByTestId('customer-save-submit-signer-1'));

        const duplicates = await screen.findByTestId('customer-save-duplicates-signer-1');
        expect(duplicates).toHaveTextContent('Anna Müller');
        expect(mocks.save).toHaveBeenCalledWith(CONTRACT_ID, signer.id, expect.objectContaining({
            save: true,
            email: null,
            confirm_create_without_email: false,
        }));

        const submit = screen.getByTestId('customer-save-submit-signer-1');
        expect(submit).toBeDisabled();

        await user.click(screen.getByTestId('customer-save-confirm-signer-1'));
        expect(submit).toBeEnabled();
        await user.click(submit);

        await waitFor(() => expect(mocks.save).toHaveBeenLastCalledWith(CONTRACT_ID, signer.id, expect.objectContaining({
            save: true,
            email: null,
            confirm_create_without_email: true,
        })));
        expect(await screen.findByTestId('customer-save-success-signer-1'))
            .toHaveTextContent('Ausweis beim Kunden gespeichert: Anna Müller');
        expect(screen.getByTestId('customer-save-duplicate-warning-signer-1')).toBeInTheDocument();
        expect(mocks.onSaved).toHaveBeenCalled();
    });

    it('requires an explicit confirmation before an existing customer document is replaced', async () => {
        const user = userEvent.setup();
        mocks.save
            .mockRejectedValueOnce(apiError(
                'Für diesen Kunden ist bereits ein Ausweisdokument gespeichert.',
                {
                    reason: 'confirmation_required',
                    confirmation: 'replace_identity_document',
                    existing_document: {
                        customer_id: 'customer-1',
                        sha256: 'abc123',
                        uploaded_at: '2026-01-02T00:00:00Z',
                    },
                },
            ))
            .mockResolvedValueOnce({
                success: true,
                signer_id: signer.id,
                customer: {id: 'customer-1', name: 'Anna Müller', email: 'anna@example.test'},
                created: false,
                duplicate_warning: null,
                document: {id: 8, checked_at: '2026-01-03T00:00:00Z'},
            });

        render();
        await user.click(screen.getByTestId('customer-save-checkbox-signer-1'));
        await user.click(screen.getByTestId('customer-save-submit-signer-1'));

        const replace = await screen.findByTestId('customer-save-replace-signer-1');
        expect(replace).toHaveTextContent('SHA-256: abc123');
        expect(replace).toHaveTextContent('2026-01-02T00:00:00Z');
        expect(mocks.save).toHaveBeenCalledWith(CONTRACT_ID, signer.id, expect.objectContaining({
            replace_identity_document: false,
        }));

        const submit = screen.getByTestId('customer-save-submit-signer-1');
        expect(submit).toBeDisabled();
        await user.click(screen.getByTestId('customer-save-replace-confirm-signer-1'));
        expect(submit).toBeEnabled();
        await user.click(submit);

        await waitFor(() => expect(mocks.save).toHaveBeenLastCalledWith(CONTRACT_ID, signer.id, expect.objectContaining({
            replace_identity_document: true,
        })));
        expect(await screen.findByTestId('customer-save-success-signer-1')).toBeInTheDocument();
    });

    it('shows the saved customer and reuses an existing one by e-mail', async () => {
        const user = userEvent.setup();
        mocks.save.mockResolvedValue({
            success: true,
            signer_id: signer.id,
            customer: {id: 'customer-9', name: 'Anna Müller', email: 'anna@example.test'},
            created: false,
            duplicate_warning: null,
            document: {id: 8, checked_at: '2026-01-03T00:00:00Z'},
        });

        render();
        await user.click(screen.getByTestId('customer-save-checkbox-signer-1'));
        await user.click(screen.getByTestId('customer-save-submit-signer-1'));

        expect(await screen.findByTestId('customer-save-success-signer-1'))
            .toHaveTextContent('Ausweis beim Kunden gespeichert: Anna Müller');
        expect(screen.getByTestId('customer-save-success-signer-1')).toHaveTextContent('Bestehender Kunde verwendet.');
        expect(mocks.save).toHaveBeenCalledWith(CONTRACT_ID, signer.id, expect.objectContaining({
            email: 'anna@example.test',
            confirm_create_without_email: false,
        }));
    });

    it('shows a server error verbatim and keeps the form open', async () => {
        const user = userEvent.setup();
        mocks.save.mockRejectedValue(apiError(
            'Für diesen Unterzeichner liegt kein gültiges, verifiziertes Ausweisdokument vor.',
            {reason: 'not_verified'},
        ));

        render();
        await user.click(screen.getByTestId('customer-save-checkbox-signer-1'));
        await user.click(screen.getByTestId('customer-save-submit-signer-1'));

        expect(await screen.findByTestId('customer-save-error-signer-1'))
            .toHaveTextContent('Für diesen Unterzeichner liegt kein gültiges, verifiziertes Ausweisdokument vor.');
        expect(screen.queryByTestId('customer-save-success-signer-1')).not.toBeInTheDocument();
        expect(mocks.onSaved).not.toHaveBeenCalled();
    });

    it('shows the linked CRM customer state', () => {
        render({customer_id: 'customer-1'});
        expect(screen.getByTestId('customer-save-linked-signer-1')).toHaveTextContent('Mit CRM-Kunde verknüpft.');
    });
});
