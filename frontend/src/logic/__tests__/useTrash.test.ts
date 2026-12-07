import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TRASH_ENDPOINT, type TrashItem } from '../../api';

const mocks = vi.hoisted(() => ({
    fetchTrash: vi.fn(),
    restoreTrashItem: vi.fn(),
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

import { formatTrashDate, trashKey, useTrash } from '../useTrash';

const item: TrashItem = {
    id: 42,
    label: 'Rechnung 12',
    deleted_at: '2026-12-01T10:00:00Z',
    deleted_by: 'Ada',
    domain: 'ea_entry',
};

describe('useTrash', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.useSWR.mockReturnValue({ data: { items: [item] }, error: undefined, isLoading: false });
        mocks.fetchTrash.mockResolvedValue({ items: [item] });
        mocks.restoreTrashItem.mockResolvedValue({ restored: true, item });
        mocks.mutate.mockResolvedValue(undefined);
    });

    it('builds one domain query key per domain and fetches that domain', async () => {
        for (const domain of ['workflow_project', 'coupon', 'lightroom_catalog'] as const) {
            mocks.useSWR.mockClear();
            mocks.fetchTrash.mockClear();
            renderHook(() => useTrash(domain, true));

            expect(trashKey(domain)).toBe(`${TRASH_ENDPOINT}?domain=${domain}`);
            expect(mocks.useSWR).toHaveBeenCalledWith(
                `${TRASH_ENDPOINT}?domain=${domain}`,
                expect.any(Function),
                expect.objectContaining({ shouldRetryOnError: false }),
            );
            const fetcher = mocks.useSWR.mock.calls[0][1] as () => Promise<unknown>;
            await fetcher();
            expect(mocks.fetchTrash).toHaveBeenCalledWith(domain);
        }
    });

    it('does not fetch while disabled', () => {
        renderHook(() => useTrash('coupon', false));
        expect(mocks.useSWR).toHaveBeenCalledWith(null, expect.any(Function), expect.any(Object));
        expect(mocks.fetchTrash).not.toHaveBeenCalled();
    });

    it('posts a restore for the item domain and revalidates the active key', async () => {
        const { result } = renderHook(() => useTrash('ea_entry', true));
        await act(async () => {
            await expect(result.current.restoreItem(item)).resolves.toEqual(item);
        });
        expect(mocks.restoreTrashItem).toHaveBeenCalledWith('ea_entry', 42);
        expect(mocks.mutate).toHaveBeenCalledWith(trashKey('ea_entry'));
    });

    it('does not revalidate a disabled key after a restore', async () => {
        const { result } = renderHook(() => useTrash('ea_entry', false));
        await act(async () => {
            await result.current.restoreItem(item);
        });
        expect(mocks.restoreTrashItem).toHaveBeenCalledWith('ea_entry', 42);
        expect(mocks.mutate).not.toHaveBeenCalled();
    });
});

describe('formatTrashDate', () => {
    const now = new Date('2026-12-07T12:00:00Z');

    it('uses German relative dates and falls back to an absolute date beyond seven days', () => {
        expect(formatTrashDate(null, now)).toBe('—');
        expect(formatTrashDate('', now)).toBe('—');
        expect(formatTrashDate('not-a-date', now)).toBe('—');
        expect(formatTrashDate('2026-12-07T11:58:00Z', now)).toBe('vor 2 Minuten');
        expect(formatTrashDate('2026-12-05T12:00:00Z', now)).toBe('vorgestern');
        expect(formatTrashDate('2026-01-02T12:00:00Z', now)).toBe('02.01.2026');
    });
});
