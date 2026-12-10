import { useState } from 'react';
import useSWR from 'swr';
import {
    cancelActionDraft,
    completeActionDraft,
    fetchActionDraft,
    previewActionDraft,
    type ActionDraftDetailResponse,
    type ActionDraftPreview,
} from '../api';
import { ACTION_DRAFTS_KEY } from './useActionDrafts';

export const actionDraftDetailKey = (id: string): string =>
    `${ACTION_DRAFTS_KEY}/${encodeURIComponent(id)}`;

/**
 * Detail state for one action draft: the stored payload and the sanitized
 * preview are fetched separately. `complete`/`cancel` record the human
 * confirmation; they never send anything themselves.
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
    const [isMutating, setIsMutating] = useState(false);
    const [mutationError, setMutationError] = useState<Error | null>(null);

    const run = async (operation: (draftId: string) => Promise<ActionDraftDetailResponse>): Promise<boolean> => {
        if (!active) return false;
        setIsMutating(true);
        setMutationError(null);
        try {
            await operation(id);
            await Promise.all([detail.mutate(), preview.mutate()]);
            return true;
        } catch (cause) {
            setMutationError(cause instanceof Error ? cause : new Error(String(cause)));
            return false;
        } finally {
            setIsMutating(false);
        }
    };

    return {
        draft: detail.data?.draft ?? null,
        preview: preview.data ?? null,
        confirmationUrl: preview.data?.confirmation_url ?? detail.data?.confirmation_url ?? '',
        detailError: detail.error,
        previewError: preview.error,
        reloadDetail: () => detail.mutate(),
        reloadPreview: () => preview.mutate(),
        isLoading: detail.isLoading || preview.isLoading,
        complete: () => run(completeActionDraft),
        cancel: () => run(cancelActionDraft),
        isMutating,
        mutationError,
    };
}
