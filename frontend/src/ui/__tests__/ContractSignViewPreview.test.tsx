import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import ContractSignView from '../ContractSignView';
import {
    fetchPreviewContract,
    fetchSignContract,
    sendPageExit,
    type SignContractResponse,
} from '../../logic/useContractJoin';
import { useContractHeartbeat } from '../../logic/useContractHeartbeat';

const routerState = vi.hoisted(() => ({
    params: {contractId: 'contract-preview-1'} as {token?: string; contractId?: string},
    navigate: vi.fn(),
}));

vi.mock('react-router-dom', () => ({
    useParams: () => routerState.params,
    useNavigate: () => routerState.navigate,
}));

vi.mock('../../logic/useContractJoin', () => ({
    fetchPreviewContract: vi.fn(),
    fetchSignContract: vi.fn(),
    submitSign: vi.fn(),
    sendPageExit: vi.fn(),
}));

vi.mock('../../logic/useContractHeartbeat', () => ({
    useContractHeartbeat: vi.fn(),
}));

vi.mock('../components/PublicPageLayout', () => ({
    default: ({children}: {children: React.ReactNode}) => <div data-testid="page-layout">{children}</div>,
}));

const previewData: SignContractResponse = {
    contract: {
        id: 'contract-1',
        terms_html: '<p>Vorschau-Inhalt</p>',
        items: [],
        discounts: [],
        total: 0,
        billing_details: null,
        content_version: 3,
        identity_document_required: true,
        legal_classification: 'consumer_distance',
        withdrawal: {
            available: true,
            ends_at: null,
            ends_at_label: null,
            open: false,
            instruction_text: null,
            function_url: '/vertrag-widerrufen',
        },
        early_performance: {
            request_text: 'Vorzeitiger Leistungsbeginn verlangen',
            acknowledgement_text: 'Kenntnisnahme vom Erlöschen',
        },
    },
    signer: {
        id: null,
        name: 'Vorschau',
        email: null,
        roles: ['Kunde'],
        status: 'joined',
    },
};

const tokenData: SignContractResponse = {
    ...previewData,
    signer: {
        id: 'signer-1',
        name: 'Anna Kunde',
        email: 'anna@example.com',
        roles: ['Kunde'],
        status: 'joined',
    },
};

describe('ContractSignView preview (#517)', () => {
    beforeEach(() => {
        routerState.params = {contractId: 'contract-preview-1'};
        vi.mocked(fetchPreviewContract).mockReset();
        vi.mocked(fetchSignContract).mockReset();
        vi.mocked(sendPageExit).mockReset();
        vi.mocked(useContractHeartbeat).mockReset();
        routerState.navigate.mockReset();
    });

    it('loads the preview endpoint and shows the preview banner', async () => {
        vi.mocked(fetchPreviewContract).mockResolvedValueOnce(previewData);

        renderWithProviders(<ContractSignView preview />);

        expect(await screen.findByText('Vorschau-Inhalt')).toBeInTheDocument();
        expect(screen.getByTestId('contract-preview-banner')).toHaveTextContent(
            'Vorschau: So sieht der Kunde den Vertrag. Es wird nichts unterschrieben oder versendet.',
        );
        expect(fetchPreviewContract).toHaveBeenCalledWith('contract-preview-1');
        expect(fetchSignContract).not.toHaveBeenCalled();
        expect(screen.getByText('Vorschau')).toBeInTheDocument();
    });

    it('hides accept, early-performance, sign, identity upload and withdrawal request', async () => {
        vi.mocked(fetchPreviewContract).mockResolvedValueOnce(previewData);

        renderWithProviders(<ContractSignView preview />);

        await screen.findByText('Vorschau-Inhalt');
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-early-performance-consent')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: /Verbindlich unterschreiben/})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: /Zahlungspflichtig abschließen/})).not.toBeInTheDocument();
        expect(screen.queryByTestId('identity-upload')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-withdrawal')).not.toBeInTheDocument();
        expect(screen.queryByTestId('contract-download')).not.toBeInTheDocument();
        expect(screen.getByTestId('contract-preview-readonly')).toBeInTheDocument();
        // The explainer and legal links stay part of what the customer sees.
        expect(screen.getByTestId('contract-identity-required-explainer')).toBeInTheDocument();
        expect(screen.getByTestId('contract-legal-links')).toBeInTheDocument();
    });

    it('does not poll or send page-exit telemetry in preview', async () => {
        vi.mocked(fetchPreviewContract).mockResolvedValueOnce(previewData);

        renderWithProviders(<ContractSignView preview />);
        await screen.findByText('Vorschau-Inhalt');

        expect(vi.mocked(useContractHeartbeat).mock.calls[0][0]).toBeUndefined();

        Object.defineProperty(document, 'visibilityState', {value: 'hidden', configurable: true});
        try {
            document.dispatchEvent(new Event('visibilitychange'));
            expect(sendPageExit).not.toHaveBeenCalled();
        } finally {
            Object.defineProperty(document, 'visibilityState', {value: 'visible', configurable: true});
        }
    });

    it('keeps the real token flow unchanged', async () => {
        routerState.params = {token: 'personal-token'};
        vi.mocked(fetchSignContract).mockResolvedValueOnce(tokenData);

        renderWithProviders(<ContractSignView />);

        await screen.findByText('Vorschau-Inhalt');
        expect(fetchSignContract).toHaveBeenCalledWith('personal-token');
        expect(fetchPreviewContract).not.toHaveBeenCalled();
        expect(vi.mocked(useContractHeartbeat).mock.calls[0][0]).toBe('personal-token');
        expect(screen.getByRole('checkbox', {name: /Ich habe den oben angezeigten Vertrag/})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: /Verbindlich unterschreiben/})).toBeInTheDocument();
        expect(screen.queryByTestId('contract-preview-banner')).not.toBeInTheDocument();
    });
});
