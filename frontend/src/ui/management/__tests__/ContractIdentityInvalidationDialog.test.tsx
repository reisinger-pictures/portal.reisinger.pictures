import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderWithProviders} from '../../../test-setup';
import ContractIdentityInvalidationDialog from '../ContractIdentityInvalidationDialog';
import {invalidateContractIdentity, type ContractSigner} from '../../../logic/useContractManagement';

vi.mock('../../../logic/useContractManagement', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {...actual, invalidateContractIdentity: vi.fn()};
});

const signer: ContractSigner = {
    id: 'signer-1',
    contract_id: 'contract-1',
    name: 'Anna Müller',
    email: 'anna@example.com',
    roles: ['Model'],
    personal_token: 'secret-token',
    status: 'signed',
    signed_at: '2026-12-08T10:00:00+00:00',
    created_at: '2026-12-07T10:00:00+00:00',
    identity_document_status: 'verified',
    identity_document_valid: true,
};

const mocks = vi.hoisted(() => ({onInvalidated: vi.fn()}));

function renderDialog(signerOverride: ContractSigner = signer) {
    return renderWithProviders(
        <ContractIdentityInvalidationDialog
            contractId="contract-1"
            signer={signerOverride}
            onInvalidated={mocks.onInvalidated}
        />,
    );
}

describe('ContractIdentityInvalidationDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.onInvalidated.mockResolvedValue(undefined);
        vi.mocked(invalidateContractIdentity).mockResolvedValue({
            success: true,
            resign_deadline_at: '2026-12-10T10:00:00+00:00',
            document_ids: [1],
            restart: false,
        });
    });

    it('requires a reason and a ten-character explanation before calling the API', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('identity-invalidate-button'));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(screen.getByTestId('identity-invalidation-reason')).toBeRequired();
        expect(screen.getByTestId('identity-invalidation-text')).toBeRequired();

        await user.click(screen.getByTestId('identity-invalidation-confirm'));
        expect(screen.getByTestId('identity-invalidation-error')).toHaveTextContent('Bitte wählen Sie einen Grund aus.');
        expect(invalidateContractIdentity).not.toHaveBeenCalled();

        await user.selectOptions(screen.getByTestId('identity-invalidation-reason'), 'age_proof_incorrect');
        await user.type(screen.getByTestId('identity-invalidation-text'), 'zu kurz');
        await user.click(screen.getByTestId('identity-invalidation-confirm'));
        expect(screen.getByTestId('identity-invalidation-error')).toHaveTextContent('Die Begründung muss mindestens 10 Zeichen lang sein.');
        expect(invalidateContractIdentity).not.toHaveBeenCalled();
        expect(mocks.onInvalidated).not.toHaveBeenCalled();
    });

    it('sends the reason, trimmed explanation and restart flag, then refreshes', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByTestId('identity-invalidate-button'));
        await user.selectOptions(screen.getByTestId('identity-invalidation-reason'), 'document_incorrect');
        await user.type(screen.getByTestId('identity-invalidation-text'), '  Der Name stimmt nicht.  ');
        await user.click(screen.getByTestId('identity-invalidation-restart'));
        await user.click(screen.getByTestId('identity-invalidation-confirm'));

        await waitFor(() => expect(invalidateContractIdentity).toHaveBeenCalledWith('contract-1', 'signer-1', {
            reason_code: 'document_incorrect',
            reason_text: 'Der Name stimmt nicht.',
            restart: true,
        }));
        await waitFor(() => expect(mocks.onInvalidated).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    // VT-09: ModalShell owns the focus trap — first field is focused,
    // Escape closes, and focus returns to the trigger.
    it('focuses the first field, shows the length hint/counter and closes on Escape (VT-09)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const trigger = screen.getByTestId('identity-invalidate-button');
        expect(trigger).toHaveClass('min-h-11');

        await user.click(trigger);

        const dialog = screen.getByRole('dialog', {name: 'Ausweis für ungültig erklären'});
        expect(dialog).toBeInTheDocument();
        expect(screen.getByTestId('identity-invalidation-reason')).toHaveFocus();
        expect(screen.getByTestId('identity-invalidation-reason-count')).toHaveTextContent('Mindestens 10 Zeichen');

        await user.type(screen.getByTestId('identity-invalidation-text'), '  Der Name stimmt nicht.  ');
        expect(screen.getByTestId('identity-invalidation-reason-count')).toHaveTextContent('Der Name stimmt nicht.'.length + ' / 10 Zeichen');

        await user.click(screen.getByTestId('identity-invalidation-restart'));
        expect(screen.getByText(/Die Frist von 48 Stunden beginnt mit dieser Aktion neu/)).toBeInTheDocument();

        await user.keyboard('{Escape}');
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(trigger).toHaveFocus();
        expect(invalidateContractIdentity).not.toHaveBeenCalled();
    });

    // VT-10: without a currently valid document there is nothing to offer —
    // an honest explanation replaces the button (no guaranteed 422 round trip).
    it('offers no invalidation without a valid document and explains why (VT-10)', () => {
        renderDialog({...signer, identity_document_valid: false, identity_document_status: 'none'});

        expect(screen.queryByTestId('identity-invalidate-button')).not.toBeInTheDocument();
        expect(screen.getByTestId('identity-invalidate-unavailable')).toHaveTextContent('Kein gültiges Ausweisdokument vorhanden');
    });

    it('offers no repeated invalidation for an already invalidated document (VT-10)', () => {
        renderDialog({...signer, identity_document_valid: false, identity_document_invalidated_at: '2026-12-08T11:00:00+00:00'});

        expect(screen.queryByTestId('identity-invalidate-button')).not.toBeInTheDocument();
        expect(screen.getByTestId('identity-invalidate-unavailable')).toHaveTextContent('Bereits für ungültig erklärt');
    });

    it('shows the server error verbatim and does not refresh on failure', async () => {
        const user = userEvent.setup();
        vi.mocked(invalidateContractIdentity).mockRejectedValue(new Error(
            'Der Unterzeichner hat bereits erneut unterschrieben. Die Frist kann nicht neu gestartet werden.',
        ));
        renderDialog();

        await user.click(screen.getByTestId('identity-invalidate-button'));
        await user.selectOptions(screen.getByTestId('identity-invalidation-reason'), 'document_incorrect');
        await user.type(screen.getByTestId('identity-invalidation-text'), 'Der Ausweis ist nicht lesbar.');
        await user.click(screen.getByTestId('identity-invalidation-confirm'));

        await waitFor(() => expect(screen.getByTestId('identity-invalidation-error')).toHaveTextContent(
            'Der Unterzeichner hat bereits erneut unterschrieben. Die Frist kann nicht neu gestartet werden.',
        ));
        expect(screen.getByRole('dialog')).toBeInTheDocument();
        expect(mocks.onInvalidated).not.toHaveBeenCalled();
    });
});
