import type { Permissions } from './usePermissions';

/**
 * Route-level policy for the EA cockpit boundary (D-98).
 *
 * Kept next to — but separate from — `usePermissions` so that UI tests which
 * mock the permission hook still exercise the real policy instead of an
 * incidental mock stub.
 */

/**
 * Management and office routes (`/users`, `/settings`, `/admin-*`, `/orgs`,
 * `/boards`, …). Every management staff role passes; `accounting` alone does
 * not — D-98 limits that role to the EA cockpit. Derived from the roles
 * themselves (not from `canAccessB2BFeatures`, which includes `accounting`).
 */
export function hasManagementAccess(permissions: Permissions): boolean {
    return permissions.isAdmin
        || permissions.isSuperAdmin
        || permissions.isPhotographer
        || permissions.isOrgAdmin;
}

/** The EA cockpit (`/steuern`): admins and the `accounting` role (D-98). */
export function hasEaAccess(permissions: Permissions): boolean {
    return permissions.isAdmin || permissions.isSuperAdmin || !!permissions.isAccounting;
}
