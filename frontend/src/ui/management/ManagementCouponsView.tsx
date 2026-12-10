import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import useSWR from 'swr';
import useSWRMutation from 'swr/mutation';
import { fetcher, apiMutate } from '../../api';
import { useUI } from '../components/UIContext';
import { useAuth } from '../../logic/useAuth';
import { formatMoney } from '../../logic/utils';
import ErrorMessage from '../components/ErrorMessage';
import CouponFormDrawer, { type Coupon } from './components/CouponFormDrawer';
import Pagination from '../components/Pagination';

interface PaginatedCoupons {
    data: Coupon[];
    current_page: number;
    last_page: number;
    per_page: number;
    total: number;
}

/** PR-09: the row action is named after its coupon, not by a shared "Bearbeiten". */
const couponActionLabel = (action: 'edit' | 'activate' | 'deactivate' | 'delete', code: string): string => {
    switch (action) {
        case 'edit':
            return t`Bearbeiten: ${code}`;
        case 'activate':
            return t`Aktivieren: ${code}`;
        case 'deactivate':
            return t`Deaktivieren: ${code}`;
        case 'delete':
            return t`Löschen: ${code}`;
    }
};

const couponTypeLabel = (type: Coupon['type']): string => {
    switch (type) {
        case 'fixed':
            return t`Festbetrag`;
        case 'percentage':
            return t`Prozent`;
        case 'photo_package':
            return t`Foto-Paket`;
        default:
            return type;
    }
};

const createScopeLabels = (): Record<Coupon['scope_type'], string> => ({
    global: t`Global`,
    gallery: t`Galerie`,
    meta_gallery: t`Meta-Galerie`,
    photographer: t`Fotograf`,
    organisation: t`Organisation`,
});

const formatValue = (coupon: Coupon): string => {
    const numeric = Number(coupon.value);
    if (Number.isNaN(numeric)) return String(coupon.value);
    switch (coupon.type) {
        case 'fixed':
            // `value` is cents for `fixed` (cents rule, AGENTS.md §5), so it is
            // already the amount `formatMoney` wants. The percentage branch
            // below reads the same column in the other unit.
            return formatMoney(Math.round(numeric));
        case 'percentage':
            // PR-15: German percent formatting (12,5 % not 12.5 %) — the
            // stored value is already in percentage points.
            return `${new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 }).format(numeric)} %`;
        case 'photo_package':
            return `${coupon.package_quantity} Fotos / ${formatMoney(coupon.package_price_cents ?? 0)}`;
        default:
            return String(coupon.value);
    }
};

const formatUsage = (coupon: Coupon): string => {
    const used = coupon.used_count ?? 0;
    const max = coupon.max_uses_global;
    if (max === null || max === undefined) {
        return `${used} / ∞`;
    }
    return `${used} / ${max}`;
};

const formatExpiry = (iso: string | undefined): string => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit' });
};

// PR-15: an expired code must not read as "Aktiv" — the server rejects it
// (CouponService), so the list shows the state the code is actually in.
const isCouponExpired = (coupon: Coupon): boolean => {
    if (!coupon.expires_at) return false;
    const expiry = new Date(coupon.expires_at);
    return !Number.isNaN(expiry.getTime()) && expiry.getTime() < Date.now();
};

export default function ManagementCouponsView() {
    const { user } = useAuth();
    const { showToast, confirm } = useUI();
    const [searchParams, setSearchParams] = useSearchParams();
    const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
    const swrKey = `/api/management/coupons?page=${page}`;
    const { data, error, isLoading, mutate } = useSWR<PaginatedCoupons>(swrKey, fetcher);
    const { trigger: toggleCoupon } = useSWRMutation<PaginatedCoupons, unknown, string, { id: number; active: boolean }>(
        swrKey,
        async (_key, { arg }) => apiMutate<PaginatedCoupons>(`/api/management/coupons/${arg.id}`, 'PUT', { active: arg.active }),
    );
    const { trigger: deleteCoupon } = useSWRMutation<PaginatedCoupons, unknown, string, { id: number }>(
        swrKey,
        async (_key, { arg }) => apiMutate<PaginatedCoupons>(`/api/management/coupons/${arg.id}`, 'DELETE'),
    );
    const [isDrawerOpen, setIsDrawerOpen] = useState(false);
    const [editingCoupon, setEditingCoupon] = useState<Coupon | null>(null);
    const scopeLabels = createScopeLabels();

    const openCreate = () => {
        setEditingCoupon(null);
        setIsDrawerOpen(true);
    };

    const openEdit = (coupon: Coupon) => {
        setEditingCoupon(coupon);
        setIsDrawerOpen(true);
    };

    const handleSave = async (payload: Partial<Coupon>) => {
        try {
            if (editingCoupon && editingCoupon.id !== undefined) {
                await apiMutate(`/api/management/coupons/${editingCoupon.id}`, 'PUT', payload);
                showToast('success', t`Gutscheincode aktualisiert`);
            } else {
                await apiMutate('/api/management/coupons', 'POST', payload);
                showToast('success', t`Gutscheincode angelegt`);
            }
            setIsDrawerOpen(false);
            setEditingCoupon(null);
            void mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
            // PR-02: rethrow so the drawer keeps the entered values open
            // (same contract as ManagementProductsView.handleSave).
            throw e;
        }
    };

    const handleToggle = async (coupon: Coupon) => {
        const couponId = coupon.id;
        if (couponId === undefined) return;
        try {
            await toggleCoupon(
                { id: couponId, active: !coupon.active },
                {
                    optimisticData: (currentData) => currentData
                        ? { ...currentData, data: currentData.data.map(c => c.id === couponId ? { ...c, active: !c.active } : c) }
                        : { data: [] as Coupon[], current_page: 1, last_page: 1, per_page: 50, total: 0 },
                    rollbackOnError: true,
                },
            );
            showToast('success', coupon.active ? t`Gutscheincode deaktiviert` : t`Gutscheincode aktiviert`);
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Umschalten`);
        }
    };

    const handleDelete = async (coupon: Coupon) => {
        const couponId = coupon.id;
        if (couponId === undefined) return;
        if (!user?.is_admin && !user?.is_super_admin && coupon.used_count > 0) return;
        const couponCode = coupon.code;
        if (!(await confirm({
            title: t`Gutscheincode löschen?`,
                message: t`Möchtest du den Gutscheincode "${couponCode}" wirklich entfernen?`,
            confirmColor: 'error',
        }))) {
            return;
        }
        try {
            await deleteCoupon(
                { id: couponId },
                {
                    optimisticData: (currentData) => currentData
                        ? { ...currentData, data: currentData.data.filter(c => c.id !== couponId), total: currentData.total - 1 }
                        : { data: [] as Coupon[], current_page: 1, last_page: 1, per_page: 50, total: 0 },
                    rollbackOnError: true,
                },
            );
            showToast('success', t`Gutscheincode gelöscht`);
        } catch {
            showToast('error', t`Fehler beim Löschen`);
        }
    };

    const goToPage = (next: number) => {
        setSearchParams(prev => {
            const updated = new URLSearchParams(prev);
            if (next <= 1) {
                updated.delete('page');
            } else {
                updated.set('page', String(next));
            }
            return updated;
        });
    };

    if (isLoading && !data) {
        return (
            <div className="p-10 flex justify-center">
                <span className="loading loading-spinner loading-lg"></span>
            </div>
        );
    }
    if (error) {
        return (
            <div className="p-10">
                    <ErrorMessage message={t`Fehler beim Laden der Gutscheincodes.`} />
            </div>
        );
    }

    const coupons: Coupon[] = data?.data ?? [];
    const lastPage = data?.last_page ?? 1;
    const total = data?.total ?? 0;
    const totalPlural = total === 1 ? '' : 's';

    // PR-08/PR-09: the row actions are named by their context (code), not by
    // a hover title alone, and are 44px touch targets in both layouts.
    const renderActions = (coupon: Coupon) => (
        <div className="flex justify-end gap-1">
            <button
                className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
                aria-label={couponActionLabel('edit', coupon.code)}
                title={t`Bearbeiten`}
                onClick={() => openEdit(coupon)}
            >
                <span className="iconify mdi--pencil text-base"></span>
            </button>
            <button
                className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
                aria-label={couponActionLabel(coupon.active ? 'deactivate' : 'activate', coupon.code)}
                title={coupon.active ? t`Deaktivieren` : t`Aktivieren`}
                onClick={() => void handleToggle(coupon)}
            >
                <span
                    className={`iconify text-base ${coupon.active ? 'mdi--toggle-switch text-success' : 'mdi--toggle-switch-off text-base-content/50'}`}
                ></span>
            </button>
            <button
                className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-error"
                aria-label={couponActionLabel('delete', coupon.code)}
                title={
                    !user?.is_admin && !user?.is_super_admin && coupon.used_count > 0
                        ? t`Löschen nicht möglich (bereits verwendet)`
                        : t`Löschen`
                }
                disabled={!user?.is_admin && !user?.is_super_admin && coupon.used_count > 0}
                onClick={() => void handleDelete(coupon)}
            >
                <span className="iconify mdi--trash-can text-base"></span>
            </button>
        </div>
    );

    return (
        <div className="p-6 md:p-10 max-w-7xl mx-auto w-full">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-8 gap-4">
                <div>
                    <h1 className="text-4xl font-bold mb-2 flex items-center gap-3">
                        <span className="iconify mdi--ticket-percent-outline text-primary"></span>
<Trans>Gutscheincode</Trans>
                    </h1>
                    <p className="opacity-70">
                        <Trans>Verwalte Gutscheincodes für den SRP-Shop (B2C).</Trans>
                    </p>
                </div>
                <button className="btn btn-primary min-h-11" onClick={openCreate}>
                    <span className="iconify mdi--plus"></span>
                    <Trans>Neuen Gutscheincode anlegen</Trans>
                </button>
            </div>

            <div className="bg-base-100 border border-base-300 rounded-box p-6 shadow-sm">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                    <div className="text-sm opacity-70">
                        {total === 0
                            ? <Trans>Keine Gutscheincodes vorhanden.</Trans>
                            : t`${total} Gutscheincode${totalPlural} insgesamt`}
                    </div>
                </div>

                {/* PR-07: below md the 8-column table becomes cards (same
                    pattern as ProductBatchTable) — actions stay reachable
                    without sideways scrolling. */}
                <div className="hidden md:block overflow-x-auto" data-testid="coupon-table">
                    <table className="table table-zebra w-full">
                        <thead>
                            <tr>
                                <th><Trans>Code</Trans></th>
                                <th><Trans>Typ</Trans></th>
                                <th><Trans>Wert</Trans></th>
                                <th><Trans>Geltungsbereich</Trans></th>
                                <th><Trans>Verwendung</Trans></th>
                                <th><Trans>Läuft ab</Trans></th>
                                <th><Trans>Status</Trans></th>
                                <th className="text-right"><Trans>Aktionen</Trans></th>
                            </tr>
                        </thead>
                        <tbody>
                            {coupons.map(coupon => (
                                <tr key={coupon.id}>
                                    <td className="font-mono font-bold">{coupon.code}</td>
                                    <td>
                                        <span className="badge badge-outline whitespace-nowrap">
                                            {couponTypeLabel(coupon.type)}
                                        </span>
                                    </td>
                                    <td className="font-mono">{formatValue(coupon)}</td>
                                    <td>{scopeLabels[coupon.scope_type]}</td>
                                    <td className="font-mono">{formatUsage(coupon)}</td>
                                    <td>{formatExpiry(coupon.expires_at)}</td>
                                    <td>
                                        {isCouponExpired(coupon) ? (
                                            <span className="badge badge-warning font-bold"><Trans>Abgelaufen</Trans></span>
                                        ) : coupon.active ? (
                                            <span className="badge badge-success font-bold"><Trans>Aktiv</Trans></span>
                                        ) : (
                                            <span className="badge badge-ghost font-bold"><Trans>Inaktiv</Trans></span>
                                        )}
                                    </td>
                                    <td className="text-right">
                                        {renderActions(coupon)}
                                    </td>
                                </tr>
                            ))}
                            {coupons.length === 0 && (
                                <tr>
                                    <td colSpan={8} className="text-center py-10 opacity-50">
                                        <Trans>Keine Gutscheincodes gefunden. Lege den ersten Gutscheincode an.</Trans>
                                    </td>
                                </tr>
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Mobile cards (PR-07) */}
                <div className="md:hidden flex flex-col gap-4" data-testid="coupon-cards">
                    {coupons.map(coupon => (
                        <div key={coupon.id} className="bg-base-200/50 border border-base-300 rounded-box p-4 shadow-sm">
                            <div className="flex items-start justify-between gap-2 mb-2">
                                <div className="font-mono font-bold">{coupon.code}</div>
                                {isCouponExpired(coupon) ? (
                                    <span className="badge badge-warning font-bold"><Trans>Abgelaufen</Trans></span>
                                ) : coupon.active ? (
                                    <span className="badge badge-success font-bold"><Trans>Aktiv</Trans></span>
                                ) : (
                                    <span className="badge badge-ghost font-bold"><Trans>Inaktiv</Trans></span>
                                )}
                            </div>
                            <dl className="text-sm space-y-1">
                                <div className="flex justify-between gap-4">
                                    <dt className="opacity-70"><Trans>Typ</Trans></dt>
                                    <dd><span className="badge badge-outline whitespace-nowrap">{couponTypeLabel(coupon.type)}</span></dd>
                                </div>
                                <div className="flex justify-between gap-4">
                                    <dt className="opacity-70"><Trans>Wert</Trans></dt>
                                    <dd className="font-mono">{formatValue(coupon)}</dd>
                                </div>
                                <div className="flex justify-between gap-4">
                                    <dt className="opacity-70"><Trans>Geltungsbereich</Trans></dt>
                                    <dd>{scopeLabels[coupon.scope_type]}</dd>
                                </div>
                                <div className="flex justify-between gap-4">
                                    <dt className="opacity-70"><Trans>Verwendung</Trans></dt>
                                    <dd className="font-mono">{formatUsage(coupon)}</dd>
                                </div>
                                <div className="flex justify-between gap-4">
                                    <dt className="opacity-70"><Trans>Läuft ab</Trans></dt>
                                    <dd>{formatExpiry(coupon.expires_at)}</dd>
                                </div>
                            </dl>
                            <div className="mt-3">
                                {renderActions(coupon)}
                            </div>
                        </div>
                    ))}
                    {coupons.length === 0 && (
                        <p className="text-center py-10 opacity-50">
                            <Trans>Keine Gutscheincodes gefunden. Lege den ersten Gutscheincode an.</Trans>
                        </p>
                    )}
                </div>

                <Pagination page={page} lastPage={lastPage} onPageChange={goToPage} className="mt-6" />
            </div>

            <CouponFormDrawer
                isOpen={isDrawerOpen}
                onClose={() => {
                    setIsDrawerOpen(false);
                    setEditingCoupon(null);
                }}
                editingCoupon={editingCoupon}
                onSave={handleSave}
            />
        </div>
    );
}
