import { useAuth, type AuthMeUser } from './useAuth';
import type { OrgScope } from '../api';

export interface Permissions {
    isStaff: boolean;
    isSuperAdmin: boolean;
    isAdmin: boolean;
    isPhotographer: boolean;
    isOrgAdmin: boolean;
    /**
     * The `accounting` role (D-98). It reaches the EA cockpit with the same
     * write rights as an admin, but stays on its own brand and gets no other
     * admin surface. Optional in the type because most permission fixtures
     * predate the field; `computePermissions` always sets it, and a missing
     * value reads as "not accounting" (fail-closed).
     */
    isAccounting?: boolean;
    canEditMetadata: boolean;
    isPowerUser: boolean;
    canAccessB2BFeatures: boolean;
    canAccessProjectsBoard: boolean;
    canAccessProductionBoard: boolean;
    showOrgsSection: boolean;
    showCRM: boolean;
    showInvoicing: boolean;
    showPayouts: boolean;
    /**
     * The server-resolved delegation boundary of an org admin, or `null` for
     * every other actor. Use it to keep the UI from offering assignments the
     * server rejects (SEC-20261018-02). Optional because most permission
     * fixtures predate the field and only the org-admin views read it; the
     * server remains the enforcement point.
     */
    orgScope?: OrgScope | null;
    /**
     * The actor's own organisation name for display (#429 payload field).
     * Optional because most fixtures predate it; OR-15 reads it only to name
     * the tenant context in the team view — never for authorization.
     */
    orgName?: string | null;
}

/**
 * The `accounting` capability as `/api/auth/me` reports it.
 *
 * The server-resolved `is_accounting` flag is authoritative once present. While
 * a payload predates it, the role list of the very same response is the
 * fallback — the exact source `AuthorizationService::isAccounting()` resolves.
 * Reading it structurally keeps this module independent of the payload type's
 * home in `api.ts`.
 */
export function isAccountingUser(user: AuthMeUser | null | undefined): boolean {
    if (!user) return false;
    if ('is_accounting' in user && typeof user.is_accounting === 'boolean') {
        return user.is_accounting;
    }
    return (user.roles ?? []).includes('accounting');
}

export function computePermissions(user: AuthMeUser | null | undefined): Permissions {
    const isSuperAdmin = !!user?.is_super_admin;
    const isAdmin = !!user?.is_admin;
    const isPhotographer = !!user?.is_photographer;
    const isOrgAdmin = !!user?.is_org_admin;
    const isAccounting = isAccountingUser(user);
    const isStaff = isSuperAdmin || isAdmin || isPhotographer || isOrgAdmin || isAccounting;
    const canEditMetadata = !!user?.can_edit_metadata;
    const isPowerUser = !!user?.is_power_user;
    const canAccessB2BFeatures = isStaff;

    return {
        isStaff,
        isSuperAdmin,
        isAdmin,
        isPhotographer,
        isOrgAdmin,
        isAccounting,
        canEditMetadata,
        isPowerUser,
        canAccessB2BFeatures,
        canAccessProjectsBoard: isAdmin || isSuperAdmin,
        canAccessProductionBoard: isPhotographer || isSuperAdmin,
        showOrgsSection: canAccessB2BFeatures,
        showCRM: canAccessB2BFeatures,
        showInvoicing: canAccessB2BFeatures,
        showPayouts: isSuperAdmin,
        orgScope: user?.org_scope ?? null,
        orgName: user?.org_name ?? null,
    };
}

export function usePermissions(): Permissions {
    const { user } = useAuth();
    return computePermissions(user);
}
