import {screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {renderWithProviders} from '../../test-setup';
import {useContract, type Contract} from '../useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const contract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'active',
    title: 'Herbstshooting 2026',
    billing_details: null,
    items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 14900}],
    discounts: [],
    total: 14900,
    terms_html: '<p>Vertragstext</p>',
    identity_document_required: false,
    join_token: null,
    closes_at: null,
    template_id: null,
    expires_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};

// Mirrors `ContractController::show`, which wraps its response in `{contract}`.
vi.mock('../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api')>();
    return {...actual, fetcher: vi.fn(async () => ({contract}))};
});

function ContractProbe() {
    const {contract: loaded, isLoading} = useContract(CONTRACT_ID);
    if (isLoading) return <p>Loading</p>;
    if (!loaded) return <p>Missing</p>;
    return <p data-testid="unwrapped">{`${loaded.id}:${loaded.items.length}:${loaded.title ?? ''}`}</p>;
}

describe('useContract (#531 read-only detail view)', () => {
    it('unwraps the {contract} response from the single-contract endpoint', async () => {
        renderWithProviders(<ContractProbe />);
        expect(await screen.findByTestId('unwrapped'))
            .toHaveTextContent(`${CONTRACT_ID}:1:Herbstshooting 2026`);
    });
});
