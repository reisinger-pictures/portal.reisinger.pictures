import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const draftContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'draft',
    billing_details: null,
    items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 10000}],
    discounts: [],
    total: 10000,
    terms_html: '<p>Hallo</p>',
    available_roles: ['Model'],
    allow_multiple_roles_per_signer: false,
    identity_document_required: false,
    join_token: null,
    closes_at: null,
    template_id: null,
    expires_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};

const mocks = vi.hoisted(() => ({
    contracts: [] as Contract[],
    createContract: vi.fn(),
    updateContract: vi.fn(),
    mutateList: vi.fn(),
    showToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: mocks.mutateList}),
        createContract: mocks.createContract,
        updateContract: mocks.updateContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/AutocompleteInput', () => ({
    default: ({label, onSelect}: {label?: string; onSelect: (customer: unknown) => void}) => (
        <button
            type="button"
            onClick={() => onSelect({
                id: 'customer-anna',
                name: 'Anna Müller',
                company: null,
                email: 'anna@example.test',
                is_model: true,
                has_identity_document: false,
                has_model_age_proof: true,
            })}
        >
            {label}
        </button>
    ),
}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));

function renderAt(path: string) {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-contracts" element={<ManagementContractView />} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractView identity document switch', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [];
        mocks.createContract.mockResolvedValue(draftContract);
        mocks.updateContract.mockResolvedValue(draftContract);
        mocks.mutateList.mockResolvedValue(undefined);
    });

    it('starts off and sends the field when the checkbox is checked', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));
        // VT-01: a contract can only be saved with at least one role.
        await user.type(screen.getByPlaceholderText('z.B. Fotograf, Model, Agentur'), 'Model');
        await user.click(screen.getByRole('button', {name: /Hinzufügen/}));
        const checkbox = screen.getByTestId('identity-document-required');
        expect(checkbox).not.toBeChecked();
        await user.click(checkbox);
        expect(checkbox).toBeChecked();

        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));
        await waitFor(() => expect(mocks.createContract).toHaveBeenCalledWith(
            expect.objectContaining({identity_document_required: true, available_roles: ['Model']}),
        ));
    });

    it('never derives the switch from a category list in the payload', async () => {
        // The editor does not know the shooting category; an incoming category
        // list must neither create a hint nor preselect the persisted switch (#352).
        mocks.contracts = [{...draftContract, shooting_categories: ['akt', 'boudoir']} as Contract];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.queryByTestId('identity-document-hint')).not.toBeInTheDocument();
        expect(screen.getByTestId('identity-document-required')).not.toBeChecked();
    });

    it('sends the staff-chosen takeover source and shows its document status', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));
        // VT-01: a contract can only be saved with at least one role.
        await user.type(screen.getByPlaceholderText('z.B. Fotograf, Model, Agentur'), 'Model');
        await user.click(screen.getByRole('button', {name: /Hinzufügen/}));
        await user.click(screen.getByTestId('identity-document-required'));

        await user.click(screen.getByRole('button', {name: 'Kunde oder Modell suchen'}));

        const source = screen.getByTestId('identity-document-source');
        expect(source).toHaveTextContent('Anna Müller');
        expect(source).toHaveTextContent('Ausweisdokument hinterlegt');

        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));
        await waitFor(() => expect(mocks.createContract).toHaveBeenCalledWith(
            expect.objectContaining({
                identity_document_required: true,
                identity_document_source_customer_id: 'customer-anna',
                available_roles: ['Model'],
            }),
        ));
    });

    it('sends null when the takeover source is cleared', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{
            ...draftContract,
            identity_document_required: true,
            identity_document_source: {
                customer_id: 'customer-anna',
                name: 'Anna Müller',
                company: null,
                is_model: true,
                has_identity_document: true,
                has_model_age_proof: false,
            },
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByTestId('identity-document-source-clear'));
        await user.click(screen.getByRole('button', {name: /Entwurf speichern/}));

        await waitFor(() => expect(mocks.updateContract).toHaveBeenCalledWith(
            CONTRACT_ID,
            expect.objectContaining({identity_document_source_customer_id: null}),
        ));
    });

    it('shows the persisted switch when the contract already requires an identity document', async () => {
        mocks.contracts = [{...draftContract, identity_document_required: true}];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByTestId('identity-document-required')).toBeChecked();
    });

    it('shows the German finality message when saving the flag fails', async () => {
        const user = userEvent.setup();
        mocks.contracts = [draftContract];
        mocks.updateContract.mockRejectedValue(new Error(
            'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.',
        ));

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByTestId('identity-document-required'));
        await user.click(screen.getByRole('button', {name: /Entwurf speichern/}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
            'error',
            'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.',
        ));
        expect(mocks.updateContract).toHaveBeenCalledWith(
            CONTRACT_ID,
            expect.objectContaining({identity_document_required: true}),
        );
    });

    // VT-13: the signing phase must not start without a contract text (draft
    // saving stays free), and the editor says so at the terms field.
    it('blocks opening the contract without a contract text before confirmation (VT-13)', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...draftContract, terms_html: ''}];
        mocks.confirm.mockResolvedValue(true);

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByTestId('contract-terms-hint')).toHaveTextContent('Ohne Vertragstext kann der Vertrag nicht zur Unterschrift geöffnet werden.');
        expect(screen.getByTestId('contract-terms-missing-hint')).toHaveTextContent('Noch kein Vertragstext hinterlegt.');

        await user.click(screen.getByRole('button', {name: /Vertrag jetzt unterzeichnen/}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
            'error',
            'Bitte hinterlege zuerst einen Vertragstext (Allgemeine Vertragsbedingungen), bevor du den Vertrag zur Unterschrift öffnest.',
        ));
        expect(mocks.confirm).not.toHaveBeenCalled();
    });

    // Austrian FAGG: one classification select replaces the old consumer
    // switch. A new contract defaults to a consumer distance contract.
    it('defaults to a consumer distance contract and hides the exclusion select', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));

        const classification = screen.getByTestId('contract-legal-classification');
        expect(classification).toHaveValue('consumer_distance');
        expect(screen.queryByTestId('contract-withdrawal-exclusion')).not.toBeInTheDocument();
        expect(screen.queryByTestId('consumer-contract')).not.toBeInTheDocument();
    });

    it('offers the exclusion select only for a consumer contract without withdrawal right', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));
        const classification = screen.getByTestId('contract-legal-classification');

        await user.selectOptions(classification, 'consumer_off_premises');
        expect(screen.queryByTestId('contract-withdrawal-exclusion')).not.toBeInTheDocument();

        await user.selectOptions(classification, 'consumer_no_withdrawal');
        const exclusion = screen.getByTestId('contract-withdrawal-exclusion');
        expect(exclusion).toBeInTheDocument();

        await user.selectOptions(exclusion, 'sec18_1_10_leisure_fixed_date');

        // VT-01: a contract can only be saved with at least one role.
        await user.type(screen.getByPlaceholderText('z.B. Fotograf, Model, Agentur'), 'Model');
        await user.click(screen.getByRole('button', {name: /Hinzufügen/}));
        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));

        await waitFor(() => expect(mocks.createContract).toHaveBeenCalledWith(
            expect.objectContaining({
                legal_classification: 'consumer_no_withdrawal',
                withdrawal_exclusion_basis: 'sec18_1_10_leisure_fixed_date',
            }),
        ));
        expect(mocks.createContract).not.toHaveBeenCalledWith(
            expect.objectContaining({is_consumer_contract: true}),
        );
    });

    it('drops the exclusion basis when the classification is not consumer_no_withdrawal', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));
        await user.selectOptions(screen.getByTestId('contract-legal-classification'), 'consumer_no_withdrawal');
        await user.selectOptions(screen.getByTestId('contract-withdrawal-exclusion'), 'sec18_1_11_digital_content');
        await user.selectOptions(screen.getByTestId('contract-legal-classification'), 'business');

        await user.type(screen.getByPlaceholderText('z.B. Fotograf, Model, Agentur'), 'Model');
        await user.click(screen.getByRole('button', {name: /Hinzufügen/}));
        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));

        await waitFor(() => expect(mocks.createContract).toHaveBeenCalledWith(
            expect.objectContaining({
                legal_classification: 'business',
                withdrawal_exclusion_basis: null,
            }),
        ));
    });

    it('shows the assigned contract number and the incomplete-data warning', async () => {
        mocks.contracts = [{
            ...draftContract,
            legal_classification: 'consumer_distance',
            contract_number: 'RF-2026-0007',
            withdrawal_instruction_incomplete: true,
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByTestId('contract-number')).toHaveTextContent('RF-2026-0007');
        expect(screen.getByTestId('contract-legal-classification-value')).toHaveTextContent('Fernabsatzvertrag (Verbraucher)');
        expect(screen.getByTestId('withdrawal-instruction-incomplete'))
            .toHaveTextContent('Angaben für die Widerrufsbelehrung unvollständig (Unternehmensdaten in den Einstellungen prüfen).');
    });

    it('shows a whole-contract withdrawal banner', async () => {
        mocks.contracts = [{
            ...draftContract,
            legal_classification: 'consumer_distance',
            withdrawal: { received_at: '2026-01-03T10:15:00Z', request_count: 1 },
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByTestId('contract-withdrawn'))
            .toHaveTextContent('Der Widerruf betrifft den gesamten Vertrag.');
    });

    it('warns for unclear contracts when either early-performance declaration is missing', async () => {
        mocks.contracts = [{
            ...draftContract,
            status: 'active',
            legal_classification: 'unclear',
            signers: [{
                id: 'signer-1',
                contract_id: CONTRACT_ID,
                name: 'Anna Verbraucherin',
                email: 'anna@example.test',
                roles: ['Model'],
                status: 'signed',
                signed_at: '2026-01-02T00:00:00Z',
                created_at: '2026-01-01T00:00:00Z',
                early_performance_requested: true,
                early_performance_acknowledged: false,
                withdrawal: {
                    available: true,
                    ends_at: '2026-01-16T00:00:00Z',
                    ends_at_label: '16.01.2026',
                    open: true,
                    request_status: null,
                },
            }],
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByTestId('early-performance-missing-warning'))
            .toHaveTextContent('Keine Erklärung zum vorzeitigen Leistungsbeginn. Die Leistung darf vor Ablauf der Rücktrittsfrist (bis 16.01.2026) nicht beginnen.');
    });
});
