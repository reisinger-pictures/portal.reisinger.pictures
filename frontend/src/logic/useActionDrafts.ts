import { t } from '@lingui/core/macro';
import useSWR, { useSWRConfig } from 'swr';
import {
    createActionDraft as createActionDraftRequest,
    deleteActionDraft as deleteActionDraftRequest,
    fetchActionDraft,
    fetchActionDrafts,
    updateActionDraft as updateActionDraftRequest,
    type ActionDraft,
    type ActionDraftAction,
    type ActionDraftDetail,
    type ActionDraftCreateInput,
    type ActionDraftStatus,
    type ActionDraftUpdateInput,
} from '../api';
import { sanitizeHtml } from './sanitizeHtml';

export const ACTION_DRAFTS_KEY = '/api/management/action-drafts';
export const ACTION_DRAFT_ACTION_VALUES = [
    'quote',
    'invite',
    'gallery_mail',
    'collective_invoice',
    'contract_close',
] as const satisfies readonly ActionDraftAction[];

/** German labels for the enum; an unknown future action keeps its raw id. */
export function actionDraftActionLabel(action: string): string {
    switch (action) {
        case 'quote': return t`Angebot`;
        case 'invite': return t`Einladung`;
        case 'gallery_mail': return t`Galerie-Mail`;
        case 'collective_invoice': return t`Sammelrechnung`;
        case 'contract_close': return t`Vertragsabschluss`;
        default: return action || '—';
    }
}

export function actionDraftDisplayStatus(draft: Pick<ActionDraft, 'status' | 'sent_at'>): ActionDraftStatus {
    if (draft.status === 'draft' || draft.status === 'cancelled') return draft.status;
    if (draft.status === 'sent' || draft.status === 'published') return draft.status;
    if (draft.sent_at !== null && draft.sent_at !== undefined && draft.sent_at !== '') return 'sent';
    return 'draft';
}

export function actionDraftStatusLabel(status: string): string {
    switch (status) {
        case 'draft': return t`Noch nicht ausgeführt`;
        case 'sent':
        case 'published': return t`Bereits ausgeführt`;
        case 'cancelled': return t`Abgebrochen`;
        default: return status || '—';
    }
}

/** Sent or published drafts are done: no business-action CTA is offered. */
export function isExecutedActionDraft(draft: Pick<ActionDraft, 'status' | 'sent_at'>): boolean {
    const status = actionDraftDisplayStatus(draft);
    return status === 'sent' || status === 'published';
}

export function formatActionDraftDate(value: string | null | undefined): string {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('de-DE');
}

export function formatActionDraftDateTime(value: string | null | undefined): string {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('de-DE');
}

/**
 * Compact list excerpt: sanitize first, drop tags, collapse whitespace and
 * truncate to 120 characters. The full, sanitized preview belongs on the
 * detail page only; this list has no inline preview surface.
 */
export function actionDraftExcerpt(value: string | null | undefined, limit = 120): string {
    if (!value) return '';
    const text = sanitizeHtml(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, limit).trimEnd()} …` : text;
}

/**
 * SWR state for the action-draft overview. `enabled` is false until the
 * management guard resolves, so an unauthorised render issues no reads.
 * Create/update only store a draft; releasing it happens in the domain UI.
 */
export function useActionDrafts(enabled: boolean) {
    const { mutate } = useSWRConfig();
    const drafts = useSWR<{ drafts: ActionDraft[] }>(enabled ? ACTION_DRAFTS_KEY : null, fetchActionDrafts, {
        shouldRetryOnError: false,
    });

    const revalidate = async () => {
        await mutate(ACTION_DRAFTS_KEY);
    };

    /** Edit needs the stored payload; the compact list row intentionally omits it. */
    const loadDraft = async (id: string): Promise<ActionDraftDetail> =>
        (await fetchActionDraft(id)).draft;

    const createDraft = async (input: ActionDraftCreateInput): Promise<ActionDraft> => {
        const response = await createActionDraftRequest(input);
        await revalidate();
        return response.draft;
    };

    const updateDraft = async (id: string, input: ActionDraftUpdateInput): Promise<void> => {
        await updateActionDraftRequest(id, input);
        await revalidate();
    };

    const deleteDraft = async (id: string): Promise<void> => {
        await deleteActionDraftRequest(id);
        await revalidate();
    };

    return {
        drafts: drafts.data?.drafts ?? [],
        error: drafts.error,
        isLoading: drafts.isLoading,
        reload: () => drafts.mutate(),
        loadDraft,
        createDraft,
        updateDraft,
        deleteDraft,
    };
}
