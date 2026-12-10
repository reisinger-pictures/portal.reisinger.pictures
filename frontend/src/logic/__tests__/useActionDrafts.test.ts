import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionDraft } from '../../api';

const mocks = vi.hoisted(() => ({
    fetchActionDrafts: vi.fn(),
    fetchActionDraft: vi.fn(),
    createActionDraft: vi.fn(),
    updateActionDraft: vi.fn(),
    deleteActionDraft: vi.fn(),
    useSWR: vi.fn(),
    mutate: vi.fn(),
}));

vi.mock('swr', () => ({
    default: (...args: unknown[]) => mocks.useSWR(...args),
    useSWRConfig: () => ({ mutate: mocks.mutate }),
}));

vi.mock('../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../api')>();
    return { ...actual, ...mocks };
});

import {
    actionDraftActionLabel,
    actionDraftDisplayStatus,
    actionDraftExcerpt,
    actionDraftStatusLabel,
    isExecutedActionDraft,
    ACTION_DRAFTS_KEY,
    useActionDrafts,
} from '../useActionDrafts';

const draft: ActionDraft = {
    id: 'draft-1',
    action: 'quote',
    status: 'draft',
    summary: 'Angebot 42',
    created_at: '2026-01-02T10:00:00Z',
    created_by: 'user-1',
    sent_at: null,
};
const sentDraft: ActionDraft = { ...draft, id: 'draft-2', status: 'sent', sent_at: '2026-01-03T10:00:00Z' };

describe('action draft display derivation', () => {
    it('maps every action enum value to its German label and keeps unknown ids visible', () => {
        expect(actionDraftActionLabel('quote')).toBe('Angebot');
        expect(actionDraftActionLabel('invite')).toBe('Einladung');
        expect(actionDraftActionLabel('gallery_mail')).toBe('Galerie-Mail');
        expect(actionDraftActionLabel('collective_invoice')).toBe('Sammelrechnung');
        expect(actionDraftActionLabel('contract_close')).toBe('Vertragsabschluss');
        expect(actionDraftActionLabel('future.action')).toBe('future.action');
    });

    it('labels draft as not yet executed and sent/published as already executed', () => {
        expect(actionDraftStatusLabel('draft')).toBe('Noch nicht ausgeführt');
        expect(actionDraftStatusLabel('sent')).toBe('Bereits ausgeführt');
        expect(actionDraftStatusLabel('published')).toBe('Bereits ausgeführt');
        expect(actionDraftStatusLabel('cancelled')).toBe('Abgebrochen');
        expect(actionDraftDisplayStatus(draft)).toBe('draft');
        expect(actionDraftDisplayStatus(sentDraft)).toBe('sent');
        expect(actionDraftDisplayStatus({ ...draft, status: 'published' })).toBe('published');
        expect(actionDraftDisplayStatus({ ...draft, status: 'queued', sent_at: '2026-01-03T10:00:00Z' })).toBe('sent');
        expect(isExecutedActionDraft(draft)).toBe(false);
        expect(isExecutedActionDraft(sentDraft)).toBe(true);
        expect(isExecutedActionDraft({ ...draft, status: 'published' })).toBe(true);
    });

    it('produces a sanitized, collapsed excerpt truncated at 120 characters', () => {
        expect(actionDraftExcerpt('<p>Hallo <strong>Welt</strong></p><p>  zweite   Zeile </p>'))
            .toBe('Hallo Welt zweite Zeile');
        expect(actionDraftExcerpt('<p>Hallo <script>alert(1)</script> Welt</p>')).toBe('Hallo Welt');
        expect(actionDraftExcerpt(null)).toBe('');
        expect(actionDraftExcerpt(`<p>${'x'.repeat(130)}</p>`)).toHaveLength(122);
    });
});

describe('useActionDrafts overview actions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.useSWR.mockReturnValue({
            data: { drafts: [draft, sentDraft] },
            error: undefined,
            isLoading: false,
            mutate: mocks.mutate,
        });
        mocks.createActionDraft.mockResolvedValue({ draft, confirmation_url: '/aktionen/draft-1' });
        mocks.updateActionDraft.mockResolvedValue({ draft });
        mocks.deleteActionDraft.mockResolvedValue({ success: true });
        mocks.fetchActionDraft.mockResolvedValue({ draft: { ...draft, payload: { order_id: 7 } } });
        mocks.mutate.mockResolvedValue(undefined);
    });

    it('reads the list and exposes no send action', () => {
        const { result } = renderHook(() => useActionDrafts(true));
        expect(mocks.useSWR).toHaveBeenCalledWith(ACTION_DRAFTS_KEY, mocks.fetchActionDrafts, expect.any(Object));
        expect(result.current.drafts).toEqual([draft, sentDraft]);
        expect(result.current).not.toHaveProperty('sendDraft');
        expect(result.current).not.toHaveProperty('previewDraft');

        mocks.useSWR.mockClear();
        renderHook(() => useActionDrafts(false));
        expect(mocks.useSWR).toHaveBeenCalledWith(null, mocks.fetchActionDrafts, expect.any(Object));
    });

    it('creates, updates and loads drafts', async () => {
        const { result } = renderHook(() => useActionDrafts(true));
        await act(async () => {
            await result.current.createDraft({ action: 'quote', payload: { order_id: 7 }, summary: 'Angebot 42' });
        });
        expect(mocks.createActionDraft).toHaveBeenCalledWith({
            action: 'quote', payload: { order_id: 7 }, summary: 'Angebot 42',
        });

        await act(async () => {
            await result.current.updateDraft(draft.id, { summary: 'Angebot 43', payload: { order_id: 8 } });
        });
        expect(mocks.updateActionDraft).toHaveBeenCalledWith(draft.id, {
            summary: 'Angebot 43', payload: { order_id: 8 },
        });

        let loaded: unknown;
        await act(async () => {
            loaded = await result.current.loadDraft(draft.id);
        });
        expect(mocks.fetchActionDraft).toHaveBeenCalledWith(draft.id);
        expect(loaded).toEqual({ ...draft, payload: { order_id: 7 } });
    });

    it('deletes and revalidates the draft list', async () => {
        const { result } = renderHook(() => useActionDrafts(true));
        mocks.mutate.mockClear();
        await act(async () => { await result.current.deleteDraft(draft.id); });
        expect(mocks.deleteActionDraft).toHaveBeenCalledWith(draft.id);
        expect(mocks.mutate).toHaveBeenCalledWith(ACTION_DRAFTS_KEY);
    });

    it('exposes an explicit list reload', async () => {
        const { result } = renderHook(() => useActionDrafts(true));
        await act(async () => { await result.current.reload(); });
        expect(mocks.mutate).toHaveBeenCalledOnce();
    });
});
