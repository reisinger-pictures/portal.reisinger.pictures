import useSWR from 'swr';
import { fetcher, apiMutate } from '../api';
import type { WorkflowEvent } from './workflowEvents';

export interface BoardUser { id: string; name: string; }

export interface Project {
    id: string;
    status: string;
    position: number;
    owner: BoardUser;
    assignee: BoardUser | null;
    created_at: string;
    other_track_status: string | null;
    events: WorkflowEvent[];
    name: string | null;
    email: string;
    phone: string | null;
    package: string | null;
    price_cents: number | null;
    payment_status: string;
    notes: string | null;
}

export interface ProjectInput {
    name: string;
    email?: string;
    phone?: string | null;
    package?: string | null;
    price_cents?: number | null;
    payment_status?: string;
    assignee_id?: string | null;
    notes?: string | null;
}

export function useProjectsBoard() {
    const { data, isLoading, error, mutate } = useSWR<{ projects: Project[] }>('/api/management/workflow/projects', fetcher);

    const create = async (input: ProjectInput) => {
        const res = await apiMutate<{ project: Project }>('/api/management/workflow/projects', 'POST', input);
        await mutate();
        return res.project.id;
    };

    const update = async (id: string, input: ProjectInput) => {
        await apiMutate(`/api/management/workflow/projects/${id}`, 'PUT', input);
        await mutate();
    };

    const move = async (id: string, status: string, position: number) => {
        await apiMutate(`/api/management/workflow/projects/${id}/move`, 'PATCH', { status, position });
        await mutate();
    };

    const remove = async (id: string) => {
        await apiMutate(`/api/management/workflow/projects/${id}`, 'DELETE');
        await mutate();
    };

    const handoff = async (id: string) => {
        await apiMutate(`/api/management/workflow/projects/${id}/handoff`, 'POST', {});
        await mutate();
    };

    return { projects: data?.projects, isLoading, error, mutate, create, update, move, remove, handoff };
}
