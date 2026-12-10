import { t } from "@lingui/core/macro";
import useSWR from 'swr';
import {apiMutate, fetcher, Gallery, User} from '../api';
import {GalleryGroup} from './useGalleries';

export enum UserRole {
    SUPER_ADMIN = 'super_admin',
    ACCOUNTING = 'accounting',
    ADMIN = 'admin',
    PHOTOGRAPHER = 'photographer',
    ORG_ADMIN = 'org_admin',
    CUSTOMER_MANAGER = 'customer_manager',
    POWER_USER = 'power_user',
    CLIENT = 'client'
}

export interface Role {
    id: string;
    name: UserRole;
}

/**
 * OR-02: the German display label for a role. The technical enum values
 * (`org_admin`, `super_admin`, …) are storage/API identifiers and must never
 * be the only thing an admin sees when granting a role. Unknown values fall
 * back to themselves so a new backend role stays visible instead of blank.
 */
export function roleLabel(name: UserRole): string {
    switch (name) {
        case UserRole.SUPER_ADMIN: return t`Super-Admin`;
        case UserRole.ADMIN: return t`Administrator`;
        case UserRole.PHOTOGRAPHER: return t`Fotograf`;
        case UserRole.ORG_ADMIN: return t`Organisationsadministrator`;
        case UserRole.CUSTOMER_MANAGER: return t`Kundenbetreuer`;
        case UserRole.ACCOUNTING: return t`Buchhaltung`;
        case UserRole.POWER_USER: return t`Power-User`;
        case UserRole.CLIENT: return t`Kunde`;
        default: return name;
    }
}

/**
 * OR-02: a one-line consequence note for roles whose effect is not obvious
 * from the label alone. Roles without a verified, code-anchored description
 * return `null` and render no note instead of an invented claim.
 */
export function roleDescription(name: UserRole): string | null {
    switch (name) {
        case UserRole.SUPER_ADMIN: return t`Umfassender Zugriff auf alle Bereiche und Marken (cross-brand).`;
        case UserRole.ADMIN: return t`Verwaltet Nutzer, Galerien und die Portal-Einstellungen.`;
        case UserRole.PHOTOGRAPHER: return t`Zugriff auf die Fotografie-Verwaltung (Galerien und Produktion).`;
        case UserRole.ORG_ADMIN: return t`Kann Nutzer in dieser Organisation verwalten — nur innerhalb der eigenen Organisation.`;
        case UserRole.ACCOUNTING: return t`Zugriff auf die Buchhaltungs-Übersicht (EA-Cockpit).`;
        default: return null;
    }
}

// Management-endpoint user shape. Extends the canonical auth `User` but overrides
// `roles` (rich `Role[]` objects here vs. role-name strings on the auth endpoint).
export interface UserDetailed extends Omit<User, 'roles'> {
    is_photographer: boolean;
    is_super_admin: boolean;
    can_edit_metadata: boolean;
    flatrate_level: 'none' | 'web' | 'print' | 'original';
    brand?: string | null;
    can_purchase_upgrades?: boolean;
    roles: Role[];
    gallery_groups: GalleryGroup[];
    galleries: Gallery[];
    photographer_galleries?: Gallery[];
    photographer_gallery_groups?: GalleryGroup[];
}

export interface UserListResponse {
    data: UserDetailed[];
}

export function useUsers() {
    const {
        data: response,
        mutate: mutateUsers
    } = useSWR<UserListResponse | UserDetailed[]>('/api/management/users', fetcher);
    const {data: roles} = useSWR<Role[]>('/api/management/roles', fetcher);
    const users: UserDetailed[] | undefined = response ? (Array.isArray(response) ? response : response.data) : undefined;

    const createUser = async (name: string, email: string) => {
        await apiMutate('/api/management/users', 'POST', {name, email});
        await mutateUsers();
    };

    // `expectedRoleIds` is the role set the editor loaded. The API compares it
    // against the roles it reads under the shared FTP account lock, so a stale
    // form conflicts (409) instead of silently re-granting the photographer
    // role (and with it the camera account).
    const updateUser = async (id: string, expectedRoleIds: string[], role_ids: string[], gallery_group_ids: string[], gallery_ids: string[], can_edit_metadata: boolean, flatrate_level: string, brand: string | null, canPurchaseUpgrades: boolean) => {
        try {
            await apiMutate(`/api/management/users/${id}`, 'PUT', {
                role_ids,
                expected_role_ids: expectedRoleIds,
                gallery_group_ids,
                gallery_ids,
                can_edit_metadata,
                flatrate_level,
                brand,
                can_purchase_upgrades: canPurchaseUpgrades
            });
        } catch (error: unknown) {
            // D-51/D-56: a refused save (e.g. the 409 stale role snapshot) must
            // still refresh the list. The editor's next attempt then starts
            // from the roles the server actually holds instead of the stale set
            // that caused the conflict.
            await mutateUsers().catch(() => undefined);
            throw error;
        }
        await mutateUsers();
    };

    const deleteUser = async (id: string) => {
        await apiMutate(`/api/management/users/${id}`, 'DELETE');
        await mutateUsers();
    };

    return {users, roles, createUser, updateUser, deleteUser};
}
