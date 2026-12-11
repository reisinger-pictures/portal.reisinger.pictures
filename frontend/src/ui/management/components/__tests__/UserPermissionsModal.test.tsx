import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import UserPermissionsModal from '../UserPermissionsModal';
import type { UserDetailed } from '../../../../logic/useUsers';
import { UserRole } from '../../../../logic/useUsers';
import type { Gallery, FlatGroup } from '../../../../logic/useGalleries';

const user: UserDetailed = {
    id: 'user-1',
    name: 'Test User',
    email: 'test@example.com',
    is_super_admin: false,
    is_admin: true,
    is_photographer: false,
    is_pending: false,
    can_edit_metadata: false,
    flatrate_level: 'none',
    roles: [],
    gallery_groups: [],
    galleries: [],
};

const groups: FlatGroup[] = [
    { id: 'group-print', name: 'Print', depth: 0, is_public: null },
    { id: 'group-wedding', name: 'Hochzeit', depth: 0, is_public: null },
];

const galleries: Gallery[] = [
    { id: 'gallery-print', name: 'Print Galerie', slug: 'print', full_path: 'print', type: 'delivery', is_live: true, is_public: false },
    { id: 'gallery-wedding', name: 'Hochzeitsgalerie', slug: 'hochzeit', full_path: 'hochzeit', type: 'delivery', is_live: true, is_public: false },
];

describe('UserPermissionsModal', () => {
    it('sends the role set it opened with alongside the desired selection (D-51/D-56)', async () => {
        const eventUser = userEvent.setup();
        const onClose = vi.fn();
        const onSave = vi.fn().mockResolvedValue(undefined);

        const photographerUser: UserDetailed = {
            ...user,
            roles: [{ id: 'role-photographer', name: UserRole.PHOTOGRAPHER }],
        };

        renderWithProviders(
            <UserPermissionsModal
                user={photographerUser}
                roles={[
                    { id: 'role-photographer', name: UserRole.PHOTOGRAPHER },
                    { id: 'role-client', name: UserRole.CLIENT },
                ]}
                isOrgAdmin={false}
                flatGroups={[]}
                flatGalleries={[]}
                onClose={onClose}
                onSave={onSave}
            />,
        );

        // The editor opens with the photographer role and removes it. The
        // snapshot must stay the loaded set, not the desired selection: the API
        // compares it against the roles it reads under the FTP account lock.
        await eventUser.click(screen.getByRole('checkbox', { name: 'Fotograf' }));
        await eventUser.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(
            'user-1',
            ['role-photographer'],
            [],
            [],
            [],
            false,
            'none',
            null,
            false,
        );
    });

    // OR-02 regression: role checkboxes showed the technical enum (`org_admin`)
    // with no explanation, so an org admin could mint another org admin without
    // ever reading what that means. German labels plus the consequence alert
    // (on selection, not on mount) are the contract.
    it('shows German role labels with descriptions and warns when org_admin is selected (OR-02)', async () => {
        const eventUser = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <UserPermissionsModal
                user={user}
                roles={[
                    { id: 'role-org-admin', name: UserRole.ORG_ADMIN },
                    { id: 'role-client', name: UserRole.CLIENT },
                ]}
                isOrgAdmin={false}
                flatGroups={[]}
                flatGalleries={[]}
                onClose={vi.fn()}
                onSave={onSave}
            />,
        );

        const orgAdminRole = screen.getByRole('checkbox', { name: 'Organisationsadministrator' });
        expect(screen.queryByRole('checkbox', { name: 'org_admin' })).not.toBeInTheDocument();
        expect(screen.getByText('Kann Nutzer in dieser Organisation verwalten — nur innerhalb der eigenen Organisation.')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();

        await eventUser.click(orgAdminRole);

        expect(screen.getByRole('alert')).toHaveTextContent('weitere Organisationsadministratoren ernennen');

        await eventUser.click(orgAdminRole);
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('filters role, group and gallery options without changing the saved permissions', async () => {
        const eventUser = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <UserPermissionsModal
                user={user}
                roles={[
                    { id: 'role-admin', name: UserRole.ADMIN },
                    { id: 'role-client', name: UserRole.CLIENT },
                ]}
                isOrgAdmin={false}
                flatGroups={groups}
                flatGalleries={galleries}
                onClose={vi.fn()}
                onSave={onSave}
            />,
        );

        await eventUser.type(screen.getByRole('searchbox', { name: 'Rollen durchsuchen' }), 'admin');
        expect(screen.getByRole('checkbox', { name: 'Administrator' })).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'Kunde' })).not.toBeInTheDocument();

        await eventUser.type(screen.getByRole('searchbox', { name: 'Gruppen durchsuchen' }), 'hochzeit');
        expect(screen.getByRole('checkbox', { name: 'Hochzeit' })).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'Print' })).not.toBeInTheDocument();

        await eventUser.type(screen.getByRole('searchbox', { name: 'Galerien durchsuchen' }), 'hochzeit');
        expect(screen.getByRole('checkbox', { name: 'Hochzeitsgalerie' })).toBeInTheDocument();
        expect(screen.queryByRole('checkbox', { name: 'Print Galerie' })).not.toBeInTheDocument();

        await eventUser.click(screen.getByRole('button', { name: 'Speichern' }));
        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        expect(onSave).toHaveBeenCalledWith(
            'user-1',
            [],
            [],
            [],
            [],
            false,
            'none',
            null,
            false,
        );
    });

    it('warns when the super_admin role is selected (OR-02)', async () => {
        const eventUser = userEvent.setup();

        renderWithProviders(
            <UserPermissionsModal
                user={user}
                roles={[{ id: 'role-super-admin', name: UserRole.SUPER_ADMIN }]}
                isOrgAdmin={false}
                flatGroups={[]}
                flatGalleries={[]}
                onClose={vi.fn()}
                onSave={vi.fn().mockResolvedValue(undefined)}
            />,
        );

        expect(screen.queryByRole('checkbox', { name: 'super_admin' })).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();

        await eventUser.click(screen.getByRole('checkbox', { name: 'Super-Admin' }));

        expect(screen.getByRole('alert')).toHaveTextContent('umfassenden Zugriff auf alle Bereiche und Marken');
    });

    it('keeps selected permissions open when saving rejects', async () => {
        const eventUser = userEvent.setup();
        const onClose = vi.fn();
        const onSave = vi.fn().mockRejectedValue(new Error('Speichern fehlgeschlagen'));

        const { container } = renderWithProviders(
            <UserPermissionsModal
                user={user}
                roles={[{ id: 'role-1', name: UserRole.ADMIN }]}
                isOrgAdmin={false}
                flatGroups={[]}
                flatGalleries={[]}
                onClose={onClose}
                onSave={onSave}
            />,
        );

        expect(screen.getByRole('searchbox', {name: 'Rollen durchsuchen'})).toHaveFocus();

        const metadataCheckbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
        await eventUser.click(metadataCheckbox);
        await eventUser.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
        await waitFor(() => expect(screen.getByRole('button', { name: 'Speichern' })).toBeEnabled());

        expect(onClose).not.toHaveBeenCalled();
        expect(metadataCheckbox).toBeChecked();
        expect(screen.getByRole('alert')).toHaveTextContent('Speichern fehlgeschlagen');
        expect(screen.getByRole('button', {name: 'Speichern'})).toHaveAttribute('aria-describedby', 'permissions-save-error');
        expect(screen.getByText('Test User bearbeiten')).toBeInTheDocument();
    });
});
