import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../../../test-setup';
import GalleryCouponsTab from '../GalleryCouponsTab';
import GalleryGroupCouponsTab from '../GalleryGroupCouponsTab';
import type { Coupon } from '../CouponFormDrawer';

// GA-07: both gallery coupon tabs were identical 220-line copies with no unit
// test at all — a broken cents→euro format, the used-count delete guard or
// the optimistic-delete rollback in either copy stayed green. The tabs are
// pinned parametrically here, per scope.

const hoisted = vi.hoisted(() => ({
    apiMutateMock: vi.fn(),
    showToastMock: vi.fn(),
    deleteTriggerMock: vi.fn(),
    userHolder: { user: null as { is_admin?: boolean; is_super_admin?: boolean } | null },
    couponsHolder: { coupons: [] as Coupon[] },
}));

vi.mock('../../../../api', () => ({
    fetcher: vi.fn(),
    apiMutate: hoisted.apiMutateMock,
}));

vi.mock('swr', () => ({
    default: () => ({
        data: {
            data: hoisted.couponsHolder.coupons,
            current_page: 1,
            last_page: 1,
            per_page: 50,
            total: hoisted.couponsHolder.coupons.length,
        },
        error: null,
        isLoading: false,
        mutate: vi.fn(),
    }),
}));

vi.mock('swr/mutation', () => ({
    default: () => ({ trigger: hoisted.deleteTriggerMock, isMutating: false }),
}));

vi.mock('../../../../logic/useAuth', () => ({
    useAuth: () => ({ user: hoisted.userHolder.user }),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({ showToast: hoisted.showToastMock, confirm: vi.fn().mockResolvedValue(true) }),
}));

// The drawer itself is covered by CouponFormDrawer.test; here it is a stub
// that hands a fixed payload to the tab's onSave, so the POST mapping
// (endpoint + scope) of each tab is what gets asserted.
vi.mock('../CouponFormDrawer', () => ({
    default: ({ isOpen, onSave }: { isOpen: boolean; onSave: (data: Partial<Coupon>) => Promise<void> }) => (
        isOpen
            ? <button type="button" onClick={() => void onSave({ code: 'TEST1', type: 'fixed', value: 500, active: true })}>Speichern-TEST</button>
            : null
    ),
}));

const FIXED: Coupon = { id: 1, code: 'FIX1050', type: 'fixed', value: 1050, scope_type: 'gallery', active: true, used_count: 0 };
const PERCENT: Coupon = { id: 2, code: 'PCT125', type: 'percentage', value: 12.5, scope_type: 'gallery', active: true, used_count: 0 };
const PACKAGE: Coupon = { id: 3, code: 'PKG', type: 'photo_package', value: 0, package_quantity: 10, package_price_cents: 4000, scope_type: 'gallery', active: true, used_count: 0 };
const USED: Coupon = { id: 4, code: 'USED1', type: 'fixed', value: 500, scope_type: 'gallery', active: true, used_count: 2 };

// Each scope renders through its own factory: the two tabs take different
// required props, so a shared `props` union is not assignable to either.
const SCOPES = [
    {
        name: 'Galerie',
        renderTab: () => <GalleryCouponsTab galleryId="g-1" />,
        endpoint: '/api/management/galleries/g-1/coupons',
        scopeType: 'gallery',
        scopeId: 'g-1',
    },
    {
        name: 'Galerie-Gruppe',
        renderTab: () => <GalleryGroupCouponsTab groupId="grp-1" />,
        endpoint: '/api/management/gallery-groups/grp-1/coupons',
        scopeType: 'meta_gallery',
        scopeId: 'grp-1',
    },
] as const;

describe.each(SCOPES)('Coupon-Tab ($name)', ({ renderTab, endpoint, scopeType, scopeId }) => {
    beforeEach(() => {
        vi.clearAllMocks();
        hoisted.userHolder.user = null;
        hoisted.couponsHolder.coupons = [FIXED, PERCENT, PACKAGE, USED];
        hoisted.apiMutateMock.mockResolvedValue({});
        hoisted.deleteTriggerMock.mockResolvedValue(undefined);
    });

    it('formatiert Festbetrag (Cent→Euro), Prozent und Foto-Paket in der eigenen Einheit', () => {
        renderWithProviders(renderTab());

        const row = (code: string) => within(screen.getByRole('row', { name: new RegExp(code) }));
        expect(row('FIX1050').getByText(/10,50\s*€/)).toBeInTheDocument();
        expect(row('PCT125').getByText('12,5 %')).toBeInTheDocument();
        expect(row('PKG').getByText(/10 Fotos \/ 40,00\s*€/)).toBeInTheDocument();
        // Raw cents must never leak as the displayed amount.
        expect(row('FIX1050').queryByText('1050')).not.toBeInTheDocument();
    });

    it('postet neue Coupons mit scope_type und scope_id des Tabs', async () => {
        const user = userEvent.setup();
        renderWithProviders(renderTab());

        await user.click(screen.getByRole('button', { name: /Gutschein hinzufügen/ }));
        await user.click(screen.getByRole('button', { name: 'Speichern-TEST' }));

        await waitFor(() => expect(hoisted.apiMutateMock).toHaveBeenCalledWith(
            endpoint,
            'POST',
            expect.objectContaining({ code: 'TEST1', scope_type: scopeType, scope_id: scopeId }),
        ));
        await waitFor(() => expect(hoisted.showToastMock).toHaveBeenCalledWith('success', 'Gutschein angelegt'));
    });

    it('sperrt das Löschen für Nicht-Admins bei used_count > 0', () => {
        renderWithProviders(renderTab());

        expect(screen.getByRole('button', { name: 'Gutschein USED1 löschen' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Gutschein FIX1050 löschen' })).toBeEnabled();
    });

    it('erlaubt Admins das Löschen auch verwendeter Coupons', () => {
        hoisted.userHolder.user = { is_admin: true };
        renderWithProviders(renderTab());

        expect(screen.getByRole('button', { name: 'Gutschein USED1 löschen' })).toBeEnabled();
    });

    it('löscht optimistisch per DELETE und meldet Fehler mit Rollback-Vertrag', async () => {
        const user = userEvent.setup();
        hoisted.deleteTriggerMock.mockRejectedValue(new Error('server down'));
        renderWithProviders(renderTab());

        await user.click(screen.getByRole('button', { name: 'Gutschein FIX1050 löschen' }));

        await waitFor(() => expect(hoisted.deleteTriggerMock).toHaveBeenCalledTimes(1));
        const [arg, options] = hoisted.deleteTriggerMock.mock.calls[0] as [
            { id: number },
            { optimisticData: (data: { data: Coupon[]; total: number }) => { data: Coupon[]; total: number }; rollbackOnError: boolean },
        ];
        expect(arg).toEqual({ id: 1 });
        expect(options.rollbackOnError).toBe(true);
        const optimistic = options.optimisticData({
            data: hoisted.couponsHolder.coupons,
            current_page: 1, last_page: 1, per_page: 50, total: 4,
        } as never);
        expect(optimistic.data.map(c => c.id)).toEqual([2, 3, 4]);
        expect(optimistic.total).toBe(3);
        await waitFor(() => expect(hoisted.showToastMock).toHaveBeenCalledWith('error', 'Fehler beim Löschen'));
    });
});
