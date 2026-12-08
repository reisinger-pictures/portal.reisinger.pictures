import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { McpCatalog } from '../../api';
import { renderWithProviders } from '../../test-setup';
import McpPermissionPicker from '../components/McpPermissionPicker';

const tool = (name: string) => ({name, description: name, annotations: {readOnlyHint: true}});

/** Two search permissions (one with two tools) and one gallery permission. */
const catalog: McpCatalog = {
    permissions: [
        {id: 'search.read', tools: [tool('search.query')]},
        {id: 'search.export', tools: [tool('search.export_csv'), tool('search.export_pdf')]},
        {id: 'gallery.read', tools: [tool('gallery.list_managed')]},
    ],
    ttl_days_max: 365,
};
const allIds = ['search.read', 'search.export', 'gallery.read'];

function setup(initial: readonly string[]) {
    const onToggle = vi.fn();
    const onSetScopes = vi.fn();
    const picker = (selected: readonly string[]) => (
        <McpPermissionPicker
            catalog={catalog}
            selected={selected}
            onToggle={onToggle}
            onSetScopes={onSetScopes}
            idPrefix="create"
        />
    );
    const view = renderWithProviders(picker(initial));
    return {...view, onToggle, onSetScopes, rerenderPicker: (next: readonly string[]) => view.rerender(picker(next))};
}

describe('McpPermissionPicker (issue #360)', () => {
    it('selects and deselects exactly all catalog ids with the top checkbox, keeping focus', async () => {
        const user = userEvent.setup();
        const {onSetScopes, rerenderPicker} = setup([]);
        const all = screen.getByRole('checkbox', {name: 'Alle Berechtigungen'});

        await user.click(all);
        expect(onSetScopes).toHaveBeenCalledWith(allIds);
        expect(all).toHaveFocus();

        rerenderPicker(allIds);
        await user.click(all);
        expect(onSetScopes).toHaveBeenLastCalledWith([]);
        expect(all).toHaveFocus();
    });

    it('toggles only the group ids and leaves selections outside the group alone', async () => {
        const user = userEvent.setup();
        const {onSetScopes, rerenderPicker} = setup(['gallery.read']);
        const searchGroup = screen.getByRole('checkbox', {name: 'Alle Berechtigungen in Suche'});

        await user.click(searchGroup);
        expect(onSetScopes).toHaveBeenCalledWith(['gallery.read', 'search.read', 'search.export']);
        expect(searchGroup).toHaveFocus();

        rerenderPicker(allIds);
        await user.click(searchGroup);
        expect(onSetScopes).toHaveBeenLastCalledWith(['gallery.read']);

        rerenderPicker(['unknown.permission', 'gallery.read']);
        await user.click(searchGroup);
        expect(onSetScopes).toHaveBeenLastCalledWith([
            'unknown.permission', 'gallery.read', 'search.read', 'search.export',
        ]);
    });

    it('shows indeterminate on partial selection and clears it on full selection', () => {
        const {rerenderPicker} = setup(['search.read']);
        const all = screen.getByRole('checkbox', {name: 'Alle Berechtigungen'}) as HTMLInputElement;
        const searchGroup = screen.getByRole('checkbox', {name: 'Alle Berechtigungen in Suche'}) as HTMLInputElement;
        const galleryGroup = screen.getByRole('checkbox', {name: 'Alle Berechtigungen in Galerien'}) as HTMLInputElement;

        expect(all.indeterminate).toBe(true);
        expect(searchGroup.indeterminate).toBe(true);
        expect(galleryGroup.indeterminate).toBe(false);
        expect(all.checked).toBe(false);
        expect(searchGroup.checked).toBe(false);

        rerenderPicker(allIds);
        expect(all.indeterminate).toBe(false);
        expect(all.checked).toBe(true);
        expect(searchGroup.indeterminate).toBe(false);
        expect(searchGroup.checked).toBe(true);

        rerenderPicker([]);
        expect(all.indeterminate).toBe(false);
        expect(all.checked).toBe(false);
    });

    it('updates the top and per-group counters for single, group and all selection', () => {
        const {rerenderPicker} = setup([]);
        const top = screen.getByTestId('mcp-permission-summary');
        const search = screen.getByTestId('mcp-permission-group-search-summary');

        expect(top).toHaveTextContent('0 von 3 Berechtigungen · 0 von 4 Tools aktiv');
        expect(search).toHaveTextContent('0/3 Tools');

        rerenderPicker(['search.read']);
        expect(top).toHaveTextContent('1 von 3 Berechtigungen · 1 von 4 Tools aktiv');
        expect(search).toHaveTextContent('1/3 Tools');
        expect(screen.getByTestId('mcp-permission-group-gallery-summary')).toHaveTextContent('0/1 Tools');

        rerenderPicker(allIds);
        expect(top).toHaveTextContent('3 von 3 Berechtigungen · 4 von 4 Tools aktiv');
        expect(search).toHaveTextContent('3/3 Tools');
    });

    it('keeps create and edit instances separate in ids and test ids', () => {
        const onToggle = vi.fn();
        const onSetScopes = vi.fn();
        renderWithProviders(
            <>
                <McpPermissionPicker
                    catalog={catalog}
                    selected={[]}
                    onToggle={onToggle}
                    onSetScopes={onSetScopes}
                    idPrefix="create"
                />
                <McpPermissionPicker
                    catalog={catalog}
                    selected={[]}
                    onToggle={onToggle}
                    onSetScopes={onSetScopes}
                    idPrefix="edit"
                    testIdPrefix="mcp-edit-permission"
                />
            </>,
        );

        const createAll = document.getElementById('create-all');
        const editAll = document.getElementById('edit-all');
        expect(createAll).not.toBeNull();
        expect(editAll).not.toBeNull();
        expect(createAll).not.toBe(editAll);
        expect(document.getElementById('create-search.read')).not.toBe(document.getElementById('edit-search.read'));
        expect(screen.getByTestId('mcp-permission-all')).toBe(createAll);
        expect(screen.getByTestId('mcp-edit-permission-all')).toBe(editAll);
        expect(screen.getByTestId('mcp-permission-group-search')).not.toBe(
            screen.getByTestId('mcp-edit-permission-group-search'),
        );

        const ids = Array.from(document.querySelectorAll('[id]')).map(element => element.id);
        expect(new Set(ids).size).toBe(ids.length);
    });
});
