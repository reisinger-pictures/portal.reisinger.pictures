import {act, renderHook, waitFor} from '@testing-library/react';
import {MemoryRouter} from 'react-router-dom';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {useContractPrefill} from '../useContractPrefill';

const mocks = vi.hoisted(() => ({
    fetchActionDraft: vi.fn(),
    completeActionDraft: vi.fn(),
}));

vi.mock('../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api')>();
    return {...actual, ...mocks};
});

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const DRAFT_ID = '02a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const draftResponse = (contractId: unknown = CONTRACT_ID) => ({
    draft: {
        id: DRAFT_ID,
        action: 'contract_close',
        status: 'sent',
        summary: 'Vertrag schließen',
        created_at: '2026-01-02T10:00:00Z',
        created_by: 'user-1',
        sent_at: null,
        payload: {contract_id: contractId},
    },
    confirmation_url: `/admin-contracts?closeDraft=${DRAFT_ID}`,
});

function renderAt(path: string) {
    return renderHook(() => useContractPrefill(), {
        wrapper: ({children}) => <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>,
    });
}

describe('useContractPrefill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.fetchActionDraft.mockResolvedValue(draftResponse());
        mocks.completeActionDraft.mockResolvedValue({});
    });

    it('uses a direct ?contract id without loading a draft', () => {
        const {result} = renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(result.current.targetContractId).toBe(CONTRACT_ID);
        expect(result.current.draftId).toBeNull();
        expect(result.current.error).toBeNull();
        expect(mocks.fetchActionDraft).not.toHaveBeenCalled();
    });

    it('loads the contract_id from a close draft', async () => {
        const {result} = renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);

        await waitFor(() => expect(result.current.targetContractId).toBe(CONTRACT_ID));
        expect(mocks.fetchActionDraft).toHaveBeenCalledWith(DRAFT_ID);
        expect(result.current.draftId).toBe(DRAFT_ID);
        expect(result.current.error).toBeNull();
    });

    it('completes the draft when the human confirms the action', async () => {
        const {result} = renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        await waitFor(() => expect(result.current.targetContractId).toBe(CONTRACT_ID));

        await act(async () => {
            await result.current.completeDraft();
        });

        expect(mocks.completeActionDraft).toHaveBeenCalledWith(DRAFT_ID);
    });

    it('tolerates a 409 and reports it as a hint', async () => {
        const conflict = Object.assign(new Error('Konflikt'), {status: 409});
        mocks.completeActionDraft.mockRejectedValueOnce(conflict);
        const {result} = renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        await waitFor(() => expect(result.current.targetContractId).toBe(CONTRACT_ID));

        await act(async () => {
            await expect(result.current.completeDraft()).resolves.toBeUndefined();
        });

        expect(result.current.error).toMatch(/bereits abgeschlossen/);
    });

    it('reports an invalid id instead of fetching it', () => {
        const {result} = renderAt('/admin-contracts?contract=not-a-contract');

        expect(result.current.targetContractId).toBeNull();
        expect(result.current.error).toMatch(/gültige/);
        expect(mocks.fetchActionDraft).not.toHaveBeenCalled();
    });
});
