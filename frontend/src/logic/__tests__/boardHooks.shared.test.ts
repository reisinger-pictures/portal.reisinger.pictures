import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useProductionBoard } from '../useProductionBoard';
import { useProjectsBoard } from '../useProjectsBoard';

vi.mock('swr', () => ({
    default: vi.fn(),
}));

vi.mock('../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: vi.fn(),
}));

import useSWR from 'swr';
import { apiMutate } from '../../api';

/**
 * The skeleton both board hooks copy: SWR list, create/update/move/remove with a
 * reload after each write, and error propagation without a reload. Hook-specific
 * behaviour (handoff signatures, exposed fields) stays in the hook's own file.
 */
type BoardItem = { name: string | null; other_track_status: string | null; events: unknown[] };
type CommonBoard = {
    isLoading: boolean;
    error: unknown;
    photoJobs?: BoardItem[];
    projects?: BoardItem[];
    create: (input: { name: string }) => Promise<string>;
    update: (id: string, input: { name: string }) => Promise<void>;
    move: (id: string, status: string, position: number) => Promise<void>;
    remove: (id: string) => Promise<void>;
};
type CommonBoardHook = () => CommonBoard;

interface BoardCase {
    label: string;
    hook: CommonBoardHook;
    endpoint: string;
    listKey: 'photoJobs' | 'projects';
    id: string;
    createInput: { name: string };
    createResponse: Record<string, unknown>;
    moveStatus: string;
    movePosition: number;
}

const boards: BoardCase[] = [
    {
        label: 'useProductionBoard',
        hook: useProductionBoard,
        endpoint: '/api/management/workflow/photo-jobs',
        listKey: 'photoJobs',
        id: 'j1',
        createInput: { name: 'Neuer Job' },
        createResponse: { photo_job: { id: 'new-1' } },
        moveStatus: 'culling',
        movePosition: 2,
    },
    {
        label: 'useProjectsBoard',
        hook: useProjectsBoard,
        endpoint: '/api/management/workflow/projects',
        listKey: 'projects',
        id: 'p1',
        createInput: { name: 'Neu GmbH' },
        createResponse: { project: { id: 'new-1' } },
        moveStatus: 'angebot',
        movePosition: 0,
    },
];

describe.each(boards)('$label shared board skeleton', ({
    hook, endpoint, listKey, id, createInput, createResponse, moveStatus, movePosition,
}) => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shows loading state', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: true,
            mutate: vi.fn(),
        } as never);

        const { result } = renderHook(() => hook());
        expect(result.current[listKey]).toBeUndefined();
        expect(result.current.isLoading).toBe(true);
    });

    it('create posts and reloads', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);
        vi.mocked(apiMutate).mockResolvedValue(createResponse as never);

        const { result } = renderHook(() => hook());
        await result.current.create(createInput);
        expect(apiMutate).toHaveBeenCalledWith(endpoint, 'POST', createInput);
        expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('move patches status and position', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);

        const { result } = renderHook(() => hook());
        await result.current.move(id, moveStatus, movePosition);
        expect(apiMutate).toHaveBeenCalledWith(
            `${endpoint}/${id}/move`, 'PATCH', { status: moveStatus, position: movePosition },
        );
        expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('update puts and remove deletes', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);

        const { result } = renderHook(() => hook());
        await result.current.update(id, { name: 'X' });
        expect(apiMutate).toHaveBeenCalledWith(`${endpoint}/${id}`, 'PUT', { name: 'X' });

        await result.current.remove(id);
        expect(apiMutate).toHaveBeenCalledWith(`${endpoint}/${id}`, 'DELETE');
    });

    it('move propagates api errors and does not reload', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);
        vi.mocked(apiMutate).mockRejectedValue(new Error('Netzwerkfehler'));

        const { result } = renderHook(() => hook());
        await expect(result.current.move(id, moveStatus, movePosition)).rejects.toThrow('Netzwerkfehler');
        expect(mutate).not.toHaveBeenCalled();
    });

    it('remove propagates api errors and does not reload', async () => {
        const mutate = vi.fn();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined,
            error: undefined,
            isLoading: false,
            mutate,
        } as never);
        vi.mocked(apiMutate).mockRejectedValue(new Error('Löschen fehlgeschlagen'));

        const { result } = renderHook(() => hook());
        await expect(result.current.remove(id)).rejects.toThrow('Löschen fehlgeschlagen');
        expect(mutate).not.toHaveBeenCalled();
    });
});
