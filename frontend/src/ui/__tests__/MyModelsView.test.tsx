import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import type { MyModel } from '../../logic/modelRegistration';

// MD-11: „Meine Profile" had no unit (or E2E) coverage for its
// loading/error/empty/list states.
const state = vi.hoisted(() => ({
    models: undefined as MyModel[] | undefined,
    error: null as Error | null,
    isLoading: false,
}));

vi.mock('../../logic/useModelProfileAccess', () => ({
    useMyModels: () => ({
        models: state.models,
        error: state.error,
        isLoading: state.isLoading,
    }),
}));

// The layout shell (sidebar/header) is not under test here; the view's own
// state branches are.
vi.mock('../components/PageLayout', async () => {
    const React = await import('react');
    return {
        default: ({ children }: { children: React.ReactNode }) =>
            React.createElement('div', null, children),
    };
});

import MyModelsView from '../MyModelsView';

function makeModel(overrides: Partial<MyModel> = {}): MyModel {
    return {
        id: 'profile-1',
        customer_id: 'customer-1',
        display_name: 'Anna Beispiel',
        brand: 'rp',
        catalog_version: 'v1',
        current_catalog_version: 'v1',
        is_catalog_outdated: false,
        last_confirmed_at: '2026-12-01T00:00:00+00:00',
        lifecycle_status: 'active',
        categories: [],
        age_proof_required: true,
        photos: [],
        ...overrides,
    };
}

beforeEach(() => {
    state.models = undefined;
    state.error = null;
    state.isLoading = false;
});

describe('MyModelsView', () => {
    it('lists the linked profiles with lifecycle and confirmation date', () => {
        state.models = [
            makeModel(),
            makeModel({ id: 'profile-2', display_name: 'Zweites Profil', lifecycle_status: 'inactive', is_catalog_outdated: true }),
        ];

        renderWithProviders(<MyModelsView />);

        expect(screen.getAllByTestId('my-model-card')).toHaveLength(2);
        expect(screen.getByText('Anna Beispiel')).toBeInTheDocument();
        expect(screen.getByText('Zweites Profil')).toBeInTheDocument();
        expect(screen.getByText('Aktiv')).toBeInTheDocument();
        expect(screen.getByText('Inaktiv')).toBeInTheDocument();
        expect(screen.getAllByText(/01\.12\.2026/)).toHaveLength(2);
        expect(screen.getByText(/kann auf den aktuellen Katalog aktualisiert werden/)).toBeInTheDocument();
        // MD-09: the cards carry no link (the payload has none) — the view
        // must explain where the personal profile link comes from.
        expect(screen.getByText(/persönlichen Profil-Link erhältst du vom Studio/)).toBeInTheDocument();
    });

    it('shows the empty state when no profile is linked', () => {
        state.models = [];

        renderWithProviders(<MyModelsView />);

        expect(screen.queryByTestId('my-model-card')).not.toBeInTheDocument();
        expect(screen.getByText('Noch keine Profile verknüpft.')).toBeInTheDocument();
        // MD-09: the empty state names the next step instead of a bare title.
        expect(screen.getByText(/wende dich an das Studio, wenn du ein Profil erwartest/)).toBeInTheDocument();
    });

    it('shows the loading spinner while the first load is pending', () => {
        state.isLoading = true;

        renderWithProviders(<MyModelsView />);

        expect(screen.queryByText('Noch keine Profile verknüpft.')).not.toBeInTheDocument();
        expect(screen.queryByTestId('my-model-card')).not.toBeInTheDocument();
    });

    it('shows the German error message when loading fails', () => {
        state.error = new Error('network');

        renderWithProviders(<MyModelsView />);

        expect(screen.getByText('Fehler beim Laden deiner Profile.')).toBeInTheDocument();
        expect(screen.queryByTestId('my-model-card')).not.toBeInTheDocument();
    });
});
