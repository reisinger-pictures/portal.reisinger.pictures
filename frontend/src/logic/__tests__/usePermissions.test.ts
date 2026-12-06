import { describe, it, expect } from 'vitest';
import { computePermissions } from '../usePermissions';
import { hasEaAccess, hasManagementAccess } from '../permissionsPolicy';
import type { AuthMeUser } from '../useAuth';

/**
 * The API payload may already carry the server-resolved flag; the fixture keeps
 * it optional so both paths (flag and role list) are testable.
 */
type AuthMeUserPayload = AuthMeUser & { is_accounting?: boolean };

function user(overrides: Partial<AuthMeUserPayload> = {}): AuthMeUserPayload {
    return {
        id: 'u1',
        guest_id: null,
        name: 'Test',
        email: 'test@example.com',
        billing_name: null,
        billing_company: null,
        billing_street: null,
        billing_zip: null,
        billing_city: null,
        brand: null,
        is_cross_brand: false,
        is_super_admin: false,
        is_admin: false,
        is_photographer: false,
        is_org_admin: false,
        is_power_user: false,
        is_pending: false,
        can_edit_metadata: false,
        can_purchase_upgrades: false,
        roles: [],
        transient_galleries: [],
        transient_meta_galleries: [],
        photographer_gallery_groups: [],
        ...overrides,
    };
}

describe('computePermissions', () => {
    it('returns all false for null/undefined user', () => {
        const p = computePermissions(null);
        expect(p.isStaff).toBe(false);
        expect(p.isSuperAdmin).toBe(false);
        expect(p.isAdmin).toBe(false);
        expect(p.isPhotographer).toBe(false);
        expect(p.isOrgAdmin).toBe(false);
        expect(p.isAccounting).toBe(false);
        expect(hasEaAccess(p)).toBe(false);
        expect(hasManagementAccess(p)).toBe(false);
        expect(p.canEditMetadata).toBe(false);
        expect(p.isPowerUser).toBe(false);
        expect(p.canAccessB2BFeatures).toBe(false);
        expect(p.showOrgsSection).toBe(false);
        expect(p.showCRM).toBe(false);
        expect(p.showInvoicing).toBe(false);
        expect(p.showPayouts).toBe(false);
    });

    it('returns all false for undefined user', () => {
        const p = computePermissions(undefined);
        expect(p.isStaff).toBe(false);
        expect(p.canAccessB2BFeatures).toBe(false);
        expect(p.showPayouts).toBe(false);
    });

    describe('isStaff', () => {
        it('is true for super admin', () => {
            expect(computePermissions(user({ is_super_admin: true })).isStaff).toBe(true);
        });

        it('is true for admin', () => {
            expect(computePermissions(user({ is_admin: true })).isStaff).toBe(true);
        });

        it('is true for photographer', () => {
            expect(computePermissions(user({ is_photographer: true })).isStaff).toBe(true);
        });

        it('is false for regular client', () => {
            expect(computePermissions(user({ roles: ['client'] })).isStaff).toBe(false);
        });

        it('is false for pending user', () => {
            expect(computePermissions(user({ is_pending: true })).isStaff).toBe(false);
        });
    });

    it('canAccessB2BFeatures equals isStaff', () => {
        const staffUser = user({ is_admin: true });
        expect(computePermissions(staffUser).canAccessB2BFeatures).toBe(true);

        const clientUser = user({ roles: ['client'] });
        expect(computePermissions(clientUser).canAccessB2BFeatures).toBe(false);
    });

    it('showOrgsSection / showCRM / showInvoicing equal canAccessB2BFeatures', () => {
        const p = computePermissions(user({ is_admin: true }));
        expect(p.showOrgsSection).toBe(true);
        expect(p.showCRM).toBe(true);
        expect(p.showInvoicing).toBe(true);
    });

    it('showPayouts is true only for super admin', () => {
        expect(computePermissions(user({ is_super_admin: true })).showPayouts).toBe(true);
        expect(computePermissions(user({ is_admin: true })).showPayouts).toBe(false);
        expect(computePermissions(user({ is_photographer: true })).showPayouts).toBe(false);
        expect(computePermissions(user({})).showPayouts).toBe(false);
    });

    describe('individual role booleans', () => {
        it('isSuperAdmin', () => {
            expect(computePermissions(user({ is_super_admin: true })).isSuperAdmin).toBe(true);
            expect(computePermissions(user({ is_admin: true })).isSuperAdmin).toBe(false);
        });

        it('isAdmin', () => {
            expect(computePermissions(user({ is_admin: true })).isAdmin).toBe(true);
            expect(computePermissions(user({ is_photographer: true })).isAdmin).toBe(false);
        });

        it('isPhotographer', () => {
            expect(computePermissions(user({ is_photographer: true })).isPhotographer).toBe(true);
            expect(computePermissions(user({ is_admin: true })).isPhotographer).toBe(false);
        });

        it('isOrgAdmin', () => {
            expect(computePermissions(user({ is_org_admin: true })).isOrgAdmin).toBe(true);
            expect(computePermissions(user({})).isOrgAdmin).toBe(false);
        });

        it('canEditMetadata', () => {
            expect(computePermissions(user({ can_edit_metadata: true })).canEditMetadata).toBe(true);
            expect(computePermissions(user({})).canEditMetadata).toBe(false);
        });

        it('isPowerUser', () => {
            expect(computePermissions(user({ is_power_user: true })).isPowerUser).toBe(true);
            expect(computePermissions(user({})).isPowerUser).toBe(false);
        });
    });

    describe('board access', () => {
        it('canAccessProductionBoard is true for photographer or super admin', () => {
            expect(computePermissions(user({ is_photographer: true })).canAccessProductionBoard).toBe(true);
            expect(computePermissions(user({ is_super_admin: true })).canAccessProductionBoard).toBe(true);
            expect(computePermissions(user({ is_admin: true })).canAccessProductionBoard).toBe(false);
            expect(computePermissions(user({})).canAccessProductionBoard).toBe(false);
        });

        it('canAccessProjectsBoard is true for admin or super admin', () => {
            expect(computePermissions(user({ is_admin: true })).canAccessProjectsBoard).toBe(true);
            expect(computePermissions(user({ is_super_admin: true, is_admin: true })).canAccessProjectsBoard).toBe(true);
            expect(computePermissions(user({ is_super_admin: true })).canAccessProjectsBoard).toBe(true);
            expect(computePermissions(user({ is_photographer: true })).canAccessProjectsBoard).toBe(false);
            expect(computePermissions(user({})).canAccessProjectsBoard).toBe(false);
        });

        it('super admin serialized per API contract gets access to both boards', () => {
            const p = computePermissions(user({ is_super_admin: true, is_admin: true }));
            expect(p.canAccessProjectsBoard).toBe(true);
            expect(p.canAccessProductionBoard).toBe(true);
        });

        it('super admin without the is_admin flag keeps projects board access', () => {
            const p = computePermissions(user({ is_super_admin: true, is_admin: false }));
            expect(p.canAccessProjectsBoard).toBe(true);
            expect(p.canAccessProductionBoard).toBe(true);
        });

        it('staff role combinations without board roles still expose no board', () => {
            const p = computePermissions(user({ is_org_admin: true }));
            expect(p.canAccessProjectsBoard).toBe(false);
            expect(p.canAccessProductionBoard).toBe(false);
        });
    });

    describe('magic link / guest scenarios', () => {
        it('transient user without roles gets no permissions', () => {
            const transientUser = user({
                is_super_admin: false,
                is_admin: false,
                is_photographer: false,
                roles: [],
                can_edit_metadata: false,
            });
            const p = computePermissions(transientUser);
            expect(p.isStaff).toBe(false);
            expect(p.canAccessB2BFeatures).toBe(false);
            expect(p.showPayouts).toBe(false);
        });

        it('transient user with can_edit_metadata and transient_meta_galleries can edit metadata', () => {
            const transientWithMetaEdit = user({
                can_edit_metadata: true,
                transient_meta_galleries: ['g1'],
            });
            expect(computePermissions(transientWithMetaEdit).canEditMetadata).toBe(true);
        });
    });

    describe('accounting role (D-98)', () => {
        it('reads the server flag when present and falls back to the role list', () => {
            expect(computePermissions(user({is_accounting: true})).isAccounting).toBe(true);
            expect(computePermissions(user({roles: ['accounting']})).isAccounting).toBe(true);
            expect(computePermissions(user({is_accounting: false, roles: ['accounting']})).isAccounting).toBe(false);
        });

        it('treats accounting as staff with B2B features but not as management', () => {
            const p = computePermissions(user({roles: ['accounting']}));
            expect(p.isStaff).toBe(true);
            expect(p.canAccessB2BFeatures).toBe(true);
            expect(p.showInvoicing).toBe(true);
            expect(p.showCRM).toBe(true);
            expect(hasEaAccess(p)).toBe(true);
            expect(hasManagementAccess(p)).toBe(false);
        });

        it('grants no admin surface beyond the EA cockpit', () => {
            const p = computePermissions(user({is_accounting: true}));
            expect(p.isAdmin).toBe(false);
            expect(p.isSuperAdmin).toBe(false);
            expect(p.canAccessProjectsBoard).toBe(false);
            expect(p.canAccessProductionBoard).toBe(false);
            expect(p.showPayouts).toBe(false);
        });

        it('keeps the EA cockpit open to admins and closed to the other staff roles', () => {
            expect(hasEaAccess(computePermissions(user({is_admin: true})))).toBe(true);
            expect(hasEaAccess(computePermissions(user({is_super_admin: true})))).toBe(true);
            expect(hasEaAccess(computePermissions(user({is_photographer: true})))).toBe(false);
            expect(hasEaAccess(computePermissions(user({is_org_admin: true})))).toBe(false);
            expect(hasEaAccess(computePermissions(user({roles: ['client']})))).toBe(false);
        });

        it('keeps management access with the non-accounting staff roles', () => {
            expect(hasManagementAccess(computePermissions(user({is_admin: true})))).toBe(true);
            expect(hasManagementAccess(computePermissions(user({is_super_admin: true})))).toBe(true);
            expect(hasManagementAccess(computePermissions(user({is_photographer: true})))).toBe(true);
            expect(hasManagementAccess(computePermissions(user({is_org_admin: true})))).toBe(true);
            expect(hasManagementAccess(computePermissions(user({roles: ['client']})))).toBe(false);
            expect(hasManagementAccess(computePermissions(user({is_accounting: true})))).toBe(false);
        });

        it('a super admin keeps both the EA cockpit and management', () => {
            const p = computePermissions(user({is_super_admin: true, is_accounting: true}));
            expect(hasEaAccess(p)).toBe(true);
            expect(hasManagementAccess(p)).toBe(true);
        });
    });
});
