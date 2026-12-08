import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderWithProviders} from '../../test-setup';
import ContractSignView from '../ContractSignView';
import {fetchSignContract, submitSign, type SignContractResponse} from '../../logic/useContractJoin';

vi.mock('react-router-dom', () => ({
    useParams: () => ({token: 'identity-token'}),
    useNavigate: () => vi.fn(),
}));
vi.mock('../../logic/useContractJoin', () => ({
    fetchSignContract: vi.fn(),
    submitSign: vi.fn(),
    sendPageExit: vi.fn(),
}));
vi.mock('../../logic/useContractHeartbeat', () => ({useContractHeartbeat: vi.fn()}));
vi.mock('../components/PageLayout', () => ({
    default: ({children}: {children: React.ReactNode}) => <div data-testid="page-layout">{children}</div>,
}));
vi.mock('../components/ErrorMessage', () => ({
    default: ({message}: {message: string}) => <div data-testid="error-message">{message}</div>,
}));

const baseData: SignContractResponse = {
    contract: {
        id: 'contract-1',
        terms_html: '<p>Vertrag</p>',
        items: [],
        discounts: [],
        total: 0,
        billing_details: null,
        available_roles: ['Model'],
        content_version: 3,
    },
    signer: {
        id: 'signer-1',
        name: 'Anna Test',
        email: 'anna@example.com',
        roles: ['Model'],
        status: 'joined',
    },
};

describe('ContractSignView identity document display', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shows the payload flag as info but does not block signing', async () => {
        const user = userEvent.setup();
        vi.mocked(fetchSignContract).mockResolvedValueOnce({
            ...baseData,
            contract: {...baseData.contract, identity_document_required: true},
        });
        vi.mocked(submitSign).mockResolvedValueOnce({success: true, message: 'Vertrag erfolgreich unterschrieben'});

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByText('Für diesen Vertrag ist ein Ausweisdokument erforderlich.')).toBeInTheDocument();
        await user.click(screen.getByRole('checkbox'));
        await user.click(screen.getByRole('button', {name: /Vertrag verbindlich abschließen/}));
        await waitFor(() => expect(submitSign).toHaveBeenCalledWith('identity-token', 3));
        expect(await screen.findByText('Vertrag unterschrieben!')).toBeInTheDocument();
    });

    it('shows no info when the flag is off', async () => {
        vi.mocked(fetchSignContract).mockResolvedValueOnce(baseData);

        renderWithProviders(<ContractSignView />);

        expect(await screen.findByText('Anna Test')).toBeInTheDocument();
        expect(screen.queryByText('Für diesen Vertrag ist ein Ausweisdokument erforderlich.')).not.toBeInTheDocument();
    });
});
