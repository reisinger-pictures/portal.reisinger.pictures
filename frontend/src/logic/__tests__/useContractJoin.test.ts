import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    fetchJoinContract,
    normalizeSignContractResponse,
    saveSignPartyData,
    submitJoin,
    type SignContractApiResponse,
} from '../useContractJoin';

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

describe('fetchJoinContract', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls fetcher with correct URL', async () => {
        const { fetcher } = await import('../../api');

        vi.mocked(fetcher).mockResolvedValue({
            contract_id: 'c1',
            status: 'active',
            available_roles: ['Model'],
            allow_multiple_roles: false,
            terms_html: '<p>Terms</p>',
        });

        const result = await fetchJoinContract('token-abc');

        expect(fetcher).toHaveBeenCalledWith('/api/contracts/join/token-abc');
        expect(result.contract_id).toBe('c1');
        expect(result.status).toBe('active');
        expect(result.available_roles).toEqual(['Model']);
    });

    it('passes errors from fetcher', async () => {
        const { fetcher } = await import('../../api');

        vi.mocked(fetcher).mockRejectedValue(new Error('API Error'));

        await expect(fetchJoinContract('bad-token')).rejects.toThrow('API Error');
    });

    it('handles different token values', async () => {
        const { fetcher } = await import('../../api');

        vi.mocked(fetcher).mockResolvedValue({ contract_id: 'c2', status: 'pending', available_roles: [], allow_multiple_roles: false, terms_html: '' });

        await fetchJoinContract('another-token');
        expect(fetcher).toHaveBeenCalledWith('/api/contracts/join/another-token');
    });
});

describe('sign contract response normalization', () => {
    it('fills the explicit legacy response boundary with the ordered authoritative calculation', () => {
        const legacyResponse: SignContractApiResponse = {
            contract: {
                id: 'legacy',
                terms_html: '',
                items: [{ type: 'item', description: 'Leistung', notes: '', qty: 2, price: 5000 }],
                discounts: [
                    { type: 'discount_percent', description: '10%', notes: '', price: 1000 },
                    { type: 'discount_fixed', description: 'Bonus', notes: '', price: 500 },
                ],
                billing_details: null,
                available_roles: [],
                content_version: 0,
            },
            signer: { id: 'signer', name: 'Signer', email: 'signer@example.com', roles: [], status: 'joined' },
        };

        const result = normalizeSignContractResponse(legacyResponse);

        expect(result.contract.total).toBe(8500);
    });
});

describe('submitJoin', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('calls apiMutate with correct URL, method and body', async () => {
        const { apiMutate } = await import('../../api');

        vi.mocked(apiMutate).mockResolvedValue({
            success: true,
            name: 'Max Mustermann',
            roles: ['Kunde'],
        });

        const result = await submitJoin('token-abc', 'Max Mustermann', 'max@test.com');

        expect(apiMutate).toHaveBeenCalledWith(
            '/api/contracts/join/token-abc',
            'POST',
            { name: 'Max Mustermann', email: 'max@test.com' },
        );
        expect(result.success).toBe(true);
        expect(result.name).toBe('Max Mustermann');
    });

    it('propagates API errors', async () => {
        const { apiMutate } = await import('../../api');

        vi.mocked(apiMutate).mockRejectedValue(new Error('Submission failed'));

        await expect(submitJoin('token-abc', 'Max', 'max@test.com')).rejects.toThrow('Submission failed');
    });

    it('sends optional party details without changing the required identity fields', async () => {
        const { apiMutate } = await import('../../api');

        vi.mocked(apiMutate).mockResolvedValue({success: true, name: 'Max Mustermann'});

        await submitJoin('token-abc', 'Max Mustermann', 'max@test.com', {
            company: 'Muster GmbH',
            street: 'Musterweg 1',
            zip: '1010',
            city: 'Wien',
            country: 'Österreich',
            uid: 'ATU123',
        });

        expect(apiMutate).toHaveBeenCalledWith(
            '/api/contracts/join/token-abc',
            'POST',
            {
                name: 'Max Mustermann',
                email: 'max@test.com',
                company: 'Muster GmbH',
                street: 'Musterweg 1',
                zip: '1010',
                city: 'Wien',
                country: 'Österreich',
                uid: 'ATU123',
            },
        );
    });
});

describe('saveSignPartyData', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('posts the party-data update through the personal token endpoint', async () => {
        const { apiMutate } = await import('../../api');
        const response = {
            party_data: {
                company: 'Kunden GmbH',
                street: 'Kundengasse 4',
                zip: '1010',
                city: 'Wien',
                country: 'Österreich',
                uid: null,
            },
            existing_customer_match: false,
            parties: [{kind: 'customer' as const, name: 'Max Mustermann', company: 'Kunden GmbH'}],
        };
        vi.mocked(apiMutate).mockResolvedValue(response);

        await expect(saveSignPartyData('personal-token', {adopt_existing: true})).resolves.toEqual(response);
        expect(apiMutate).toHaveBeenCalledWith(
            '/api/contracts/sign/personal-token/party-data',
            'POST',
            {adopt_existing: true},
        );
    });
});
