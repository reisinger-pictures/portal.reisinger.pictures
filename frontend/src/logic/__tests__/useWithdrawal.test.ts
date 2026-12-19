import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PaginatedManagementWithdrawals } from '../useWithdrawal';

const mocks = vi.hoisted(() => ({
    useSWRInfinite: vi.fn(),
    useSWR: vi.fn(),
    setSize: vi.fn(),
    getKey: undefined as unknown,
    fetcher: undefined as unknown,
}));

vi.mock('swr/infinite', () => ({
    default: (...args: unknown[]) => mocks.useSWRInfinite(...args),
}));
vi.mock('swr', () => ({
    default: (...args: unknown[]) => mocks.useSWR(...args),
}));
vi.mock('../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

import { useManagementWithdrawals } from '../useWithdrawal';

type KeyFunction = (pageIndex: number, previousPageData: PaginatedManagementWithdrawals | null) => string | null;

const page = (current: number, last: number): PaginatedManagementWithdrawals => ({
    data: [],
    current_page: current,
    last_page: last,
    per_page: 50,
    total: last * 50,
});

describe('useManagementWithdrawals pagination key', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.useSWRInfinite.mockImplementation((getKey: KeyFunction, fetcher: unknown) => {
            mocks.getKey = getKey;
            mocks.fetcher = fetcher;
            return {
                data: [page(1, 2)],
                error: undefined,
                isLoading: false,
                mutate: vi.fn(),
                size: 1,
                setSize: mocks.setSize,
            };
        });
    });

    it('builds page keys with the status filter and stops after last_page', () => {
        const { result } = renderHook(() => useManagementWithdrawals('received'));
        const getKey = mocks.getKey as KeyFunction;

        expect(getKey(0, null)).toBe('/api/management/contract-withdrawals?status=received&page=1');
        expect(getKey(1, page(1, 2))).toBe('/api/management/contract-withdrawals?status=received&page=2');
        expect(getKey(1, page(1, 1))).toBeNull();
        expect(result.current.isReachingEnd).toBe(false);

        result.current.loadMore();
        expect(mocks.setSize).toHaveBeenCalledWith(2);
    });

    it('omits the status query and marks a single-page result as reaching the end', () => {
        mocks.useSWRInfinite.mockImplementationOnce((getKey: KeyFunction) => {
            mocks.getKey = getKey;
            return {
                data: [page(1, 1)],
                error: undefined,
                isLoading: false,
                mutate: vi.fn(),
                size: 1,
                setSize: mocks.setSize,
            };
        });

        const { result, rerender } = renderHook(
            ({ status }: { status: string }) => useManagementWithdrawals(status),
            { initialProps: { status: '' } },
        );

        expect((mocks.getKey as KeyFunction)(0, null)).toBe('/api/management/contract-withdrawals?page=1');
        expect(result.current.isReachingEnd).toBe(true);

        const firstKeyFunction = mocks.getKey as KeyFunction;
        rerender({ status: 'settled' });
        const secondKeyFunction = mocks.getKey as KeyFunction;
        expect(secondKeyFunction).not.toBe(firstKeyFunction);
        expect(secondKeyFunction(0, null)).toBe('/api/management/contract-withdrawals?status=settled&page=1');
        expect(secondKeyFunction(1, page(1, 1))).toBeNull();
    });
});
