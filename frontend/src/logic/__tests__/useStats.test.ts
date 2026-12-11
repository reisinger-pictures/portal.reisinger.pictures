import {beforeEach, describe, expect, it, vi} from 'vitest';
import {renderHook} from '@testing-library/react';
import useSWR from 'swr';
import {useStats} from '../useStats';

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
}));

describe('useStats', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            isLoading: false,
        } as never);
    });

    it('filters statistics without filtering the audit-log page', () => {
        renderHook(() => useStats(2, 'web'));

        expect(useSWR).toHaveBeenNthCalledWith(
            1,
            '/api/management/stats?tier=web',
            expect.any(Function),
        );
        expect(useSWR).toHaveBeenNthCalledWith(
            2,
            '/api/management/logs?page=2',
            expect.any(Function),
        );
    });
});
