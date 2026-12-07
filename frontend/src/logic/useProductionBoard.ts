import useSWR from 'swr';
import { fetcher, apiMutate } from '../api';
import type { WorkflowEvent } from './workflowEvents';

export interface BoardUser { id: string; name: string; }

export interface PhotoJob {
    id: string;
    status: string;
    position: number;
    owner: BoardUser;
    assignee: BoardUser | null;
    created_at: string;
    other_track_status: string | null;
    events: WorkflowEvent[];
    name: string | null;
    lightroom_catalog: string | null;
    lightroom_catalog_is_mine: boolean;
    total_count: number;
    selected_count: number;
    target_gallery_id: string | null;
    notes: string | null;
}

export interface PhotoJobInput {
    name: string;
    lightroom_catalog?: string | null;
    total_count?: number;
    selected_count?: number;
    target_gallery_id?: string | null;
    assignee_id?: string | null;
    notes?: string | null;
}

export function useProductionBoard() {
    const { data, isLoading, error, mutate } = useSWR<{ photo_jobs: PhotoJob[] }>('/api/management/workflow/photo-jobs', fetcher);

    const create = async (input: PhotoJobInput) => {
        const res = await apiMutate<{ photo_job: PhotoJob }>('/api/management/workflow/photo-jobs', 'POST', input);
        await mutate();
        return res.photo_job.id;
    };

    const update = async (id: string, input: PhotoJobInput) => {
        await apiMutate(`/api/management/workflow/photo-jobs/${id}`, 'PUT', input);
        await mutate();
    };

    const move = async (id: string, status: string, position: number) => {
        await apiMutate(`/api/management/workflow/photo-jobs/${id}/move`, 'PATCH', { status, position });
        await mutate();
    };

    const remove = async (id: string) => {
        await apiMutate(`/api/management/workflow/photo-jobs/${id}`, 'DELETE');
        await mutate();
    };

    const handoffToProject = async (id: string, status?: string) => {
        await apiMutate(`/api/management/workflow/photo-jobs/${id}/handoff`, 'POST', status ? { status } : {});
        await mutate();
    };

    return { photoJobs: data?.photo_jobs, isLoading, error, create, update, move, remove, handoffToProject };
}
