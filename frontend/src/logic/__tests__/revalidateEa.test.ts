import { describe, expect, it, vi } from 'vitest';

vi.mock('swr', () => ({
    default: vi.fn(),
    mutate: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
    apiUpload: vi.fn(),
}));

import { mutate } from 'swr';
import { revalidateEa } from '../useEa';

describe('revalidateEa', () => {
    it('only revalidates matching keys and never writes undefined into the SWR cache', async () => {
        await revalidateEa();

        // A single argument is SWR's revalidate-only path. The three-argument
        // form with `data === undefined` populates the cache with undefined,
        // which makes every EUR panel report isLoading and unmount its rows —
        // dropping the inline confirmation of the write just performed.
        expect(mutate).toHaveBeenCalledTimes(1);
        const args = vi.mocked(mutate).mock.calls[0];
        expect(args).toHaveLength(1);
        expect(typeof args[0]).toBe('function');
        const matchesEaKey = args[0] as (key: unknown) => boolean;
        expect(matchesEaKey('/api/management/ea/documents?year=2026')).toBe(true);
        // Entries drive the month rail and the yearly total; assets drive
        // the directories — both must ride along on every revalidation.
        expect(matchesEaKey('/api/management/ea/entries?year=2026')).toBe(true);
        expect(matchesEaKey('/api/management/ea/assets')).toBe(true);
        expect(matchesEaKey('/api/management/ea/month?year=2026&month=12')).toBe(true);
        expect(matchesEaKey('/api/management/ea/summary?year=2026')).toBe(true);
        expect(matchesEaKey('/api/management/other')).toBe(false);
    });
});
