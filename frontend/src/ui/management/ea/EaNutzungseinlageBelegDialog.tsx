import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatEuro } from '../../../logic/formatCurrency';
import {
    bookEaAssetDepreciation,
    updateEaAsset,
    type EaAsset,
    type EaNutzungseinlageBeleg,
    type EaPlanYear,
} from '../../../logic/useEa';
import { useFocusTrap } from '../../../logic/useFocusTrap';

const cents = (value: number): string => formatEuro(value / 100);

const createSchema = () => z.object({
    share: z.string().refine((value) => {
        const share = Number(value);
        return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`).refine((value) => Number(value) <= 50,
        t`Im Verzeichnis „Nutzungseinlagen" muss der Betriebsanteil höchstens 50 % liegen`),
});

type NutzungseinlageBelegFormValues = z.infer<ReturnType<typeof createSchema>>;

export interface EaNutzungseinlageBelegDialogProps {
    asset: EaAsset;
    plan: EaPlanYear;
    onClose: () => void;
    onCreated: (nutzungseinlageBeleg: EaNutzungseinlageBeleg) => void;
}

/**
 * #89 / D-85: guided Beleg der Nutzungseinlage flow for a Nutzungseinlage year. The voucher is
 * documentation only — no expense, no journal entry, no profit effect. The
 * backend generates it in the background; the dialog explains, prefills and
 * shows the resulting split before the user confirms.
 */
export default function EaNutzungseinlageBelegDialog({ asset, plan, onClose, onCreated }: EaNutzungseinlageBelegDialogProps) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const schema = createSchema();
    const currentShare = plan.usage_percent ?? asset.business_share;
    const theoreticalCents = plan.theoretical_depreciation_cents ?? plan.depreciation_cents;
    const {register, control, handleSubmit, formState: {errors}} = useForm<NutzungseinlageBelegFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {share: String(currentShare)},
        mode: 'onTouched',
    });

    const shareInput = useWatch({control, name: 'share'});
    const share = Number(shareInput);
    const shareValid = Number.isInteger(share) && share >= 0 && share <= 50;
    const businessCents = shareValid ? Math.round(theoreticalCents * share / 100) : 0;
    const privateCents = shareValid ? theoreticalCents - businessCents : theoreticalCents;
    const assetName = asset.name;
    const planYear = plan.year;
    const usefulYears = asset.useful_life_years;

    const submit = async (values: NutzungseinlageBelegFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);
        const nextShare = Number(values.share);
        try {
            if (nextShare !== currentShare) {
                // The documented usage share lives on the asset master. Persist
                // the correction first so the generated voucher shows it.
                await updateEaAsset(asset.id, {
                    name: asset.name,
                    supplier: asset.supplier,
                    purchase_date: asset.purchase_date.slice(0, 10),
                    cost_cents: asset.cost_cents,
                    useful_life_years: asset.useful_life_years,
                    business_share: nextShare,
                    method: 'linear',
                    degressive_rate: null,
                    category: asset.category ?? '',
                    is_nutzungseinlage: true,
                });
            }
            const result = await bookEaAssetDepreciation(asset.id, plan.year);
            if (!result.nutzungseinlage_beleg) {
                setSaveError(t`Der Beleg der Nutzungseinlage konnte nicht erzeugt werden. Bitte prüfen Sie das Anlagegut und versuchen Sie es erneut.`);
                return;
            }
            onCreated(result.nutzungseinlage_beleg);
            onClose();
        } catch {
            setSaveError(t`Der Beleg der Nutzungseinlage konnte nicht erzeugt werden. Bitte erneut versuchen.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-nutzungseinlage-beleg-title"
                 className="max-h-dvh w-full max-w-xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl" data-testid="ea-nutzungseinlage-beleg-dialog">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id="ea-nutzungseinlage-beleg-title" className="text-xl font-semibold"><Trans>Beleg der Nutzungseinlage erzeugen</Trans></h2>
                        <p className="text-sm opacity-70">
                            <Trans>{assetName} · Jahr {planYear}</Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-circle btn-ghost btn-sm" onClick={onClose}
                        aria-label={t`Schließen`}>
                        <span aria-hidden="true">✕</span>
                    </button>
                </div>

                <p className="text-sm mt-4">
                    <Trans>Dieser Beleg der Nutzungseinlage dokumentiert die private Nutzung des Anlageguts. Er ist keine Ausgabe und verändert den Gewinn nicht.</Trans>
                </p>
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Das System erzeugt den Beleg nach der Bestätigung automatisch im Hintergrund und verknüpft ihn mit dem Anlagegut und dem Jahr.</Trans>
                </p>

                <dl className="grid grid-cols-2 gap-2 mt-4 text-sm">
                    <dt className="opacity-70"><Trans>Theoretische AfA</Trans></dt>
                    <dd className="text-right font-medium" data-testid="ea-nutzungseinlage-beleg-theoretical">{cents(theoreticalCents)}</dd>
                    <dt className="opacity-70"><Trans>Nutzungsdauer</Trans></dt>
                    <dd className="text-right">{usefulYears} <Trans>Jahre</Trans></dd>
                </dl>

                <label className="form-control mt-4">
                    <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                    <input type="number" min={0} max={100} step={5} className="input input-bordered"
                        {...register('share')} required />
                    {errors.share && <span className="text-error-strong text-xs mt-1">{errors.share.message}</span>}
                </label>

                <div className="grid grid-cols-2 gap-3 mt-3" data-testid="ea-nutzungseinlage-beleg-preview">
                    <div className="rounded-box bg-base-200 p-3">
                        <p className="text-xs opacity-70"><Trans>Betrieblicher Anteil</Trans></p>
                        <p className="font-semibold" data-testid="ea-nutzungseinlage-beleg-business">{cents(businessCents)}</p>
                    </div>
                    <div className="rounded-box bg-base-200 p-3">
                        <p className="text-xs opacity-70"><Trans>Privatanteil</Trans></p>
                        <p className="font-semibold" data-testid="ea-nutzungseinlage-beleg-private">{cents(privateCents)}</p>
                    </div>
                </div>

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <div className="flex justify-end gap-2 mt-6">
                    <button type="button" className="btn btn-outline" onClick={onClose}><Trans>Abbrechen</Trans></button>
                    <button type="button" className="btn btn-primary" onClick={handleSubmit(submit)}
                        disabled={isSaving || !shareValid} data-testid="ea-nutzungseinlage-beleg-confirm">
                        <Trans>Beleg der Nutzungseinlage erzeugen</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}
