import useSWR, { useSWRConfig } from 'swr';
import {
    fetchTrash as fetchTrashRequest,
    restoreTrashItem as restoreTrashItemRequest,
    TRASH_ENDPOINT,
    type TrashDomain,
    type TrashItem,
    type TrashListResponse,
} from '../api';

export const TRASH_DOMAINS = [
    'workflow_project',
    'workflow_photo_job',
    'action_draft',
    'ea_invoice_preparation',
    'ea_entry',
    'gallery_group',
    'product',
    'text_snippet',
    'coupon',
    'lightroom_catalog',
] as const satisfies readonly TrashDomain[];

export const trashKey = (domain: TrashDomain): string =>
    `${TRASH_ENDPOINT}?domain=${encodeURIComponent(domain)}`;

/** German relative time for recent deletions, an absolute date beyond seven days. */
export function formatTrashDate(value: string | null | undefined, now: Date = new Date()): string {
    if (!value) return '—';
    const date = new Date(value);
    const diff = date.getTime() - now.getTime();
    if (Number.isNaN(diff)) return '—';

    const formatter = new Intl.RelativeTimeFormat('de', {numeric: 'auto'});
    const absolute = Math.abs(diff);
    if (absolute < 60_000) return formatter.format(Math.round(diff / 1000), 'second');
    if (absolute < 3_600_000) return formatter.format(Math.round(diff / 60_000), 'minute');
    if (absolute < 86_400_000) return formatter.format(Math.round(diff / 3_600_000), 'hour');
    if (absolute < 7 * 86_400_000) return formatter.format(Math.round(diff / 86_400_000), 'day');
    return new Intl.DateTimeFormat('de-DE', {dateStyle: 'medium'}).format(date);
}

/**
 * SWR state for the management trash page. `enabled` is false until the guard
 * has resolved a management user, so an unauthorised render issues no reads.
 * Restoring is a separate, explicit action: nothing reaches the restore
 * endpoint until the view's confirmation has been accepted.
 */
export function useTrash(domain: TrashDomain, enabled = true) {
    const { mutate } = useSWRConfig();
    const key = enabled ? trashKey(domain) : null;
    const list = useSWR<TrashListResponse>(key, () => fetchTrashRequest(domain), {
        shouldRetryOnError: false,
    });

    /** Only call this from the explicit, confirmed human restore action. */
    const restoreItem = async (item: TrashItem): Promise<TrashItem> => {
        const response = await restoreTrashItemRequest(item.domain, item.id);
        if (key !== null) await mutate(key);
        return response.item;
    };

    return {
        items: list.data?.items ?? [],
        error: list.error,
        isLoading: list.isLoading,
        reload: () => list.mutate(),
        restoreItem,
    };
}
