import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useProductionBoard } from '../useProductionBoard';

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

import useSWR from 'swr';
import { apiMutate, fetcher } from '../../api';

const owner = { id: 'u1', name: 'Florian' };
const events = [
    { id: 7, track: 'photo', from_status: 'nicht_importiert', to_status: 'importiert', user_name: 'Florian', created_at: '2026-08-02T10:00:00Z' },
];
const mockJobs = {
    photo_jobs: [
        { id: 'j1', status: 'importiert', position: 0, owner, assignee: null, created_at: '2026-08-02T10:00:00Z', other_track_status: 'beauftragt', events, name: 'Hochzeit Müller', lightroom_catalog: '2026-08', lightroom_catalog_is_mine: true, total_count: 1200, selected_count: 400, target_gallery_id: null },
    ],
};

describe('useProductionBoard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('uses the photo-jobs endpoint and exposes jobs', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: mockJobs,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        } as never);

        const { result } = renderHook(() => useProductionBoard());
        expect(useSWR).toHaveBeenCalledWith('/api/management/workflow/photo-jobs', fetcher);
        expect(result.current.photoJobs).toHaveLength(1);
        expect(result.current.photoJobs?.[0].name).toBe('Hochzeit Müller');
        expect(result.current.photoJobs?.[0].lightroom_catalog_is_mine).toBe(true);
        expect(result.current.photoJobs?.[0].other_track_status).toBe('beauftragt');
        expect(result.current.photoJobs?.[0].events).toEqual(events);
    });

    it('handoffToProject posts to the handoff endpoint and reloads', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);
        vi.mocked(apiMutate).mockResolvedValue({ project: { id: 'j1' } } as never);

        const { result } = renderHook(() => useProductionBoard());
        await result.current.handoffToProject('j1');
        expect(apiMutate).toHaveBeenCalledWith('/api/management/workflow/photo-jobs/j1/handoff', 'POST', {});
        expect(mutate).toHaveBeenCalledTimes(1);

        await result.current.handoffToProject('j1', 'bezahlt');
        expect(apiMutate).toHaveBeenLastCalledWith('/api/management/workflow/photo-jobs/j1/handoff', 'POST', { status: 'bezahlt' });
        expect(mutate).toHaveBeenCalledTimes(2);
    });

    it('handoffToProject propagates api errors and does not reload', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);
        vi.mocked(apiMutate).mockRejectedValue(new Error('Übernahme fehlgeschlagen'));

        const { result } = renderHook(() => useProductionBoard());
        await expect(result.current.handoffToProject('j1')).rejects.toThrow('Übernahme fehlgeschlagen');
        expect(mutate).not.toHaveBeenCalled();
    });
});
