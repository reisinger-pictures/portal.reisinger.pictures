import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import McpPermissionPicker from '../../ui/components/McpPermissionPicker';
import type { McpCatalog } from '../../api';

/**
 * Regression for the runtime crash on the MCP self-service page: the backend
 * sends `{permissions, ttl_days_max}`, while the picker used to read a
 * nonexistent `catalog.groups.length`. Rendering must derive the display groups
 * from the real payload and keep the `mcp-permission-*` test ids stable.
 */
const realCatalog: McpCatalog = {
    permissions: [
        {
            id: 'search.read',
            tools: [{
                name: 'search.query',
                description: 'Durchsucht die eigenen Galerien und Fotos.',
                annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
            }],
        },
        {
            id: 'gallery.read',
            tools: [{
                name: 'gallery.list_managed',
                description: 'Listet die verwalteten Galerien auf.',
                annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
            }],
        },
    ],
    ttl_days_max: 365,
};

describe('McpPermissionPicker with the real catalog payload (D-139)', () => {
    it('renders derived permission groups and checkboxes without throwing', () => {
        renderWithProviders(
            <McpPermissionPicker
                catalog={realCatalog}
                selected={['search.read']}
                onToggle={vi.fn()}
                onSetScopes={vi.fn()}
                idPrefix="create"
            />,
        );

        expect(screen.getByRole('heading', { name: 'Suche' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Galerien' })).toBeInTheDocument();
        expect(screen.getByTestId('mcp-permission-search.read')).toBeChecked();
        expect(screen.getByTestId('mcp-permission-gallery.read')).not.toBeChecked();
        expect(screen.getByText('search.query')).toBeInTheDocument();
        expect(screen.getByText('Durchsucht die eigenen Galerien und Fotos.')).toBeInTheDocument();
        expect(screen.getAllByText('Nur lesen')).toHaveLength(2);
    });

    it('renders the documented empty state for an empty permissions list', () => {
        renderWithProviders(
            <McpPermissionPicker
                catalog={{ permissions: [], ttl_days_max: 365 }}
                selected={[]}
                onToggle={vi.fn()}
                onSetScopes={vi.fn()}
                idPrefix="create"
            />,
        );

        expect(screen.getByText('Für deine Rolle sind keine Berechtigungen verfügbar.')).toBeInTheDocument();
        expect(screen.queryByTestId('mcp-permission-search.read')).not.toBeInTheDocument();
    });

    it('renders a loading state while the catalog is unavailable', () => {
        renderWithProviders(
            <McpPermissionPicker
                catalog={undefined}
                selected={[]}
                onToggle={vi.fn()}
                onSetScopes={vi.fn()}
                idPrefix="create"
            />,
        );

        expect(screen.getByRole('status')).toHaveTextContent('Berechtigungen werden geladen …');
    });
});
