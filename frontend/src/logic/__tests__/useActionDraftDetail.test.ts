import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionDraftDetail } from '../../api';
import { actionDraftDetailKey, useActionDraftDetail } from '../useActionDraftDetail';
import { ACTION_DRAFTS_KEY } from '../useActionDrafts';

const mocks = vi.hoisted(() => ({
    fetchActionDraft: vi.fn(),
    previewActionDraft: vi.fn(),
    useSWR: vi.fn(),
    detailMutate: vi.fn(),
    previewMutate: vi.fn(),
}));

vi.mock('swr', () => ({ default: (...args: unknown[]) => mocks.useSWR(...args) }));
vi.mock('../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api')>();
    return { ...actual, ...mocks };
});

const detail: ActionDraftDetail = {
    id: 'draft-1',
    action: 'collective_invoice',
    status: 'draft',
    summary: 'Sammelrechnung KW 2',
    created_at: '2026-01-02T10:00:00Z',
    created_by: 'user-1',
    sent_at: null,
    payload: { order_ids: [7, 8] },
};

describe('useActionDraftDetail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.useSWR.mockImplementation((key: unknown) => ({
            data: typeof key === 'string' && key.endsWith('/preview')
                ? {
                    action: 'collective_invoice',
                    summary: 'Sammelrechnung KW 2',
                    payload_preview: '<p>Betrag 100 €</p>',
                    confirmation_url: '/admin-invoices?draft=draft-1',
                }
                : { draft: detail, confirmation_url: '/aktionen/draft-1' },
            error: undefined,
            isLoading: false,
            mutate: key === `${ACTION_DRAFTS_KEY}/draft-1/preview` ? mocks.previewMutate : mocks.detailMutate,
        }));
    });

    it('reads the detail and preview keys with separate reload actions', () => {
        const { result } = renderHook(() => useActionDraftDetail('draft-1', true));
        expect(mocks.useSWR).toHaveBeenCalledWith(
            actionDraftDetailKey('draft-1'),
            expect.any(Function),
            expect.any(Object),
        );
        expect(mocks.useSWR).toHaveBeenCalledWith(
            `${actionDraftDetailKey('draft-1')}/preview`,
            expect.any(Function),
            expect.any(Object),
        );
        expect(actionDraftDetailKey('draft-1')).toBe(`${ACTION_DRAFTS_KEY}/draft-1`);
        expect(result.current.draft).toEqual(detail);
        expect(result.current.confirmationUrl).toBe('/admin-invoices?draft=draft-1');
        expect(result.current.preview?.payload_preview).toBe('<p>Betrag 100 €</p>');
        expect(result.current).not.toHaveProperty('sendDraft');
        result.current.reloadDetail();
        result.current.reloadPreview();
        expect(mocks.detailMutate).toHaveBeenCalledOnce();
        expect(mocks.previewMutate).toHaveBeenCalledOnce();
    });

    it('reads no keys when disabled or without an id', () => {
        renderHook(() => useActionDraftDetail('', true));
        renderHook(() => useActionDraftDetail('draft-1', false));
        expect(mocks.useSWR).toHaveBeenCalledWith(null, expect.any(Function), expect.any(Object));
    });
});
