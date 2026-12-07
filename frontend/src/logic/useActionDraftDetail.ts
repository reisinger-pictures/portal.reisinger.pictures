import useSWR from 'swr';
import { fetchActionDraft, previewActionDraft, type ActionDraftDetailResponse, type ActionDraftPreview } from '../api';
import { ACTION_DRAFTS_KEY } from './useActionDrafts';

export const actionDraftDetailKey = (id: string): string =>
    `${ACTION_DRAFTS_KEY}/${encodeURIComponent(id)}`;

/**
 * Read-only detail state for one action draft: the stored payload and the
 * sanitized preview are fetched separately. The business-action URL comes from
 * the backend; this hook exposes no send/release operation.
 */
export function useActionDraftDetail(id: string, enabled: boolean) {
    const active = enabled && id !== '';
    const detail = useSWR<ActionDraftDetailResponse>(
        active ? actionDraftDetailKey(id) : null,
        () => fetchActionDraft(id),
        { shouldRetryOnError: false },
    );
    const preview = useSWR<ActionDraftPreview>(
        active ? `${actionDraftDetailKey(id)}/preview` : null,
        () => previewActionDraft(id),
        { shouldRetryOnError: false },
    );

    return {
        draft: detail.data?.draft ?? null,
        preview: preview.data ?? null,
        confirmationUrl: preview.data?.confirmation_url ?? detail.data?.confirmation_url ?? '',
        error: detail.error ?? preview.error,
        isLoading: detail.isLoading || preview.isLoading,
    };
}
