import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from 'react';
import useSWR from 'swr';
import useSWRMutation from 'swr/mutation';
import { fetcher, apiMutate } from '../../../api';
import { useUI } from '../../components/UIContext';
import { useAuth } from '../../../logic/useAuth';
import { formatMoney } from '../../../logic/utils';
import { formatEuro } from '../../../logic/formatCurrency';
import ErrorMessage from '../../components/ErrorMessage';
import CouponFormDrawer, { type Coupon } from './CouponFormDrawer';

interface PaginatedCoupons {
    data: Coupon[];
    current_page: number;
    last_page: number;
    per_page: number;
    total: number;
}

/** PR-09: the delete action is named after its coupon code. */
const deleteCouponLabel = (code: string): string => {
    return t`Gutschein ${code} löschen`;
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

const formatValue = (coupon: Coupon): string => {
    const numeric = Number(coupon.value);
    if (Number.isNaN(numeric)) return String(coupon.value);
    switch (coupon.type) {
        case 'fixed':
            // `value` is cents for `fixed` (cents rule, AGENTS.md §5) and
            // `formatEuro` takes euros, so this is the one place the two meet.
            // The percentage branch reads the same column in the other unit and
            // is therefore not scaled.
            return formatEuro(numeric / 100);
        case 'percentage':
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

interface Props {
    groupId: string;
}

export default function GalleryGroupCouponsTab({ groupId }: Props) {
    const { showToast, confirm } = useUI();
    const { user } = useAuth();
    const swrKey = `/api/management/gallery-groups/${groupId}/coupons`;
    const { data, error, isLoading, mutate } = useSWR<PaginatedCoupons>(swrKey, fetcher);
    const { trigger: deleteCoupon } = useSWRMutation<PaginatedCoupons, unknown, string, { id: number }>(
        swrKey,
        async (_key, { arg }) => apiMutate<PaginatedCoupons>(`/api/management/coupons/${arg.id}`, 'DELETE'),
    );
    const [isDrawerOpen, setIsDrawerOpen] = useState(false);

    const openCreate = () => {
        setIsDrawerOpen(true);
    };

    const handleSave = async (payload: Partial<Coupon>) => {
        try {
            await apiMutate(`/api/management/gallery-groups/${groupId}/coupons`, 'POST', {
                ...payload,
                scope_type: 'meta_gallery',
                scope_id: groupId,
            });
            showToast('success', t`Gutschein angelegt`);
            setIsDrawerOpen(false);
            void mutate();
        } catch (e: unknown) {
            showToast('error', e instanceof Error ? e.message : t`Fehler beim Speichern`);
        }
    };

    const handleDelete = async (coupon: Coupon) => {
        const couponId = coupon.id;
        if (couponId === undefined) return;
        if (!user?.is_admin && !user?.is_super_admin && coupon.used_count > 0) return;
        const couponCode = coupon.code;
        if (!(await confirm({
            title: t`Gutschein löschen?`,
            message: t`Möchtest du den Gutschein "${couponCode}" wirklich entfernen?`,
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
                        : { data: [], current_page: 1, last_page: 1, per_page: 50, total: 0 },
                    rollbackOnError: true,
                },
            );
            showToast('success', t`Gutschein gelöscht`);
        } catch {
            showToast('error', t`Fehler beim Löschen`);
        }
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
                <ErrorMessage message={t`Fehler beim Laden der Gutscheine.`} />
            </div>
        );
    }

    const coupons: Coupon[] = data?.data ?? [];
    const couponsLength = coupons.length;
    const couponsPlural = couponsLength === 1 ? '' : 'e';

    return (
        <div>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <div className="text-sm opacity-70">
                    {coupons.length === 0
                        ? <Trans>Keine Gutscheine für diese Galerie-Gruppe.</Trans>
                        : t`${couponsLength} Gutschein${couponsPlural} für diese Galerie-Gruppe`}
                </div>
                <button className="btn btn-primary btn-sm min-h-11" onClick={openCreate}>
                    <span className="iconify mdi--plus"></span>
                    <Trans>Gutschein hinzufügen</Trans>
                </button>
            </div>

            <div className="overflow-x-auto">
                <table className="table table-zebra w-full">
                    <thead>
                        <tr>
                                <th><Trans>Code</Trans></th>
                                <th><Trans>Typ</Trans></th>
                                <th><Trans>Wert</Trans></th>
                                <th><Trans>Verwendung</Trans></th>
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
                                <td className="font-mono">{formatUsage(coupon)}</td>
                                <td>
                                    {coupon.active ? (
                                        <span className="badge badge-success font-bold"><Trans>Aktiv</Trans></span>
                                    ) : (
                                        <span className="badge badge-ghost font-bold"><Trans>Inaktiv</Trans></span>
                                    )}
                                </td>
                                <td className="text-right">
                                    <button
                                        aria-label={deleteCouponLabel(coupon.code)}
                                        className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-error"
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
                                </td>
                            </tr>
                        ))}
                        {coupons.length === 0 && (
                            <tr>
                                <td colSpan={6} className="text-center py-10 opacity-50">
                                    <Trans>Keine Gutscheine für diese Galerie-Gruppe vorhanden.</Trans>
                                </td>
                            </tr>
                        )}
                    </tbody>
                </table>
            </div>

            <CouponFormDrawer
                isOpen={isDrawerOpen}
                onClose={() => setIsDrawerOpen(false)}
                editingCoupon={null}
                onSave={handleSave}
            />
        </div>
    );
}
