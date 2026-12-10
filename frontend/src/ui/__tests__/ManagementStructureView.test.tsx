import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';
import ManagementStructureView from '../management/ManagementStructureView';
import type { GalleryGroup, GalleryTreeResponse } from '../../logic/useGalleries';
import type { Gallery } from '../../api';

/**
 * PB-10 (+PB-04/PB-05): the structure tree had no unit test — named 44px
 * actions, org filtering and expand/collapse could break unnoticed. The view
 * is props-driven; only useOrgs (the org select options) is mocked.
 */
vi.mock('../../logic/useOrgs', () => ({
    useOrgs: vi.fn(),
}));

import { useOrgs } from '../../logic/useOrgs';

const gallery = (overrides: Partial<Gallery> = {}): Gallery => ({
    id: 'gal-1',
    name: 'Sommer Auswahl',
    slug: 'sommer',
    full_path: 'ordner-a/sommer',
    type: 'selection',
    is_live: true,
    is_public: false,
    org_ids: ['org-1'],
    ...overrides,
});

const group: GalleryGroup = {
    id: 'grp-1',
    name: 'Ordner A',
    parent_id: null,
    orgs: [{ id: 'org-1', name: 'Org Eins' }],
    children: [],
    galleries: [gallery()],
};

const otherGroup: GalleryGroup = {
    id: 'grp-2',
    name: 'Ordner B',
    parent_id: null,
    orgs: [{ id: 'org-2', name: 'Org Zwei' }],
    children: [],
    galleries: [gallery({ id: 'gal-2', name: 'Winter Auswahl', org_ids: ['org-2'] })],
};

const tree: GalleryTreeResponse = {
    groups: [group, otherGroup],
    root_galleries: [gallery({ id: 'gal-root', name: 'Root Galerie', org_ids: ['org-1'] })],
};

const handlers = {
    onOpenGroupModal: vi.fn(),
    onOpenGalleryModal: vi.fn(),
    onEditGroup: vi.fn(),
    onEditGallery: vi.fn(),
    onOpenPhotographerTeam: vi.fn(),
};

function renderView(initialPath = '/structure') {
    return renderWithProviders(
        <MemoryRouter initialEntries={[initialPath]}>
            <ManagementStructureView tree={tree} {...handlers} />
        </MemoryRouter>,
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useOrgs).mockReturnValue({
        orgs: [
            { id: 'org-1', name: 'Org Eins' },
            { id: 'org-2', name: 'Org Zwei' },
        ],
    } as never);
});

describe('ManagementStructureView', () => {
    it('renders groups, their galleries and root galleries', () => {
        renderView();

        expect(screen.getByText('Ordner A')).toBeInTheDocument();
        expect(screen.getByText('Ordner B')).toBeInTheDocument();
        expect(screen.getByText('Sommer Auswahl')).toBeInTheDocument();
        expect(screen.getByText('Root Galerie')).toBeInTheDocument();
        expect(screen.getByText('Hauptverzeichnis (Ohne Ordner)')).toBeInTheDocument();
    });

    // PB-04/PB-05: icon-only actions carry German accessible names at 44px.
    it('names every tree action in German at 44px', () => {
        renderView();

        const editGallery = screen.getByRole('button', { name: 'Galerie Sommer Auswahl bearbeiten' });
        expect(editGallery).toHaveClass('min-h-11');

        const createGallery = screen.getByRole('button', { name: 'Galerie in Ordner A erstellen' });
        const createSubfolder = screen.getByRole('button', { name: 'Unterordner in Ordner A erstellen' });
        const editGroup = screen.getByRole('button', { name: 'Ordner Ordner A bearbeiten' });
        for (const button of [createGallery, createSubfolder, editGroup]) {
            expect(button).toHaveClass('min-h-11');
        }

        fireEvent.click(editGallery);
        expect(handlers.onEditGallery).toHaveBeenCalledWith(expect.objectContaining({ id: 'gal-1' }));

        fireEvent.click(createGallery);
        expect(handlers.onOpenGalleryModal).toHaveBeenCalledWith('grp-1');
    });

    it('expands and collapses a group via its named buttons', () => {
        renderView();

        fireEvent.click(screen.getByRole('button', { name: 'Unterordner von Ordner A ausklappen' }));
        const details = screen.getByText('Ordner A').closest('details');
        expect(details).toHaveAttribute('open');

        fireEvent.click(screen.getByRole('button', { name: 'Unterordner von Ordner A einklappen' }));
        expect(details).not.toHaveAttribute('open');
    });

    it('filters the tree by the org_id query param', () => {
        renderView('/structure?org_id=org-2');

        expect(screen.getByText('Ordner B')).toBeInTheDocument();
        expect(screen.queryByText('Ordner A')).not.toBeInTheDocument();
        expect(screen.queryByText('Root Galerie')).not.toBeInTheDocument();
    });

    it('wires the top-level create buttons', () => {
        renderView();

        fireEvent.click(screen.getByRole('button', { name: /Neue Galerie/ }));
        expect(handlers.onOpenGalleryModal).toHaveBeenCalledWith();

        fireEvent.click(screen.getByRole('button', { name: /Neuer Ordner/ }));
        expect(handlers.onOpenGroupModal).toHaveBeenCalledWith();
    });
});
