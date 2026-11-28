import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { updateEaAsset, type EaAsset, type EaCreateAssetPayload } from '../../../logic/useEa';
import { useFocusTrap } from '../../../logic/useFocusTrap';

const centsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    const amount = Number(value.replace(',', '.'));
    if (!Number.isFinite(amount)) return null;
    const cents = Math.round(amount * 100);
    return Number.isFinite(cents) && cents > 0 ? cents : null;
};

const isIsoDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

const createSchema = () => z.object({
    name: z.string().min(1, t`Bitte eine Bezeichnung angeben`),
    invoiceNo: z.string().min(1, t`Bitte die Rechnungsnummer angeben`),
    supplier: z.string().min(1, t`Bitte den Lieferanten angeben`),
    purchaseDate: z.string().refine(isIsoDate, t`Bitte ein gültiges Anschaffungsdatum wählen`),
    costEuro: z.string().refine((value) => centsOrNull(value) !== null,
        t`Bitte einen Betrag größer als null angeben`),
    usefulLife: z.string().refine((value) => {
        const years = Number(value);
        return Number.isInteger(years) && years >= 2 && years <= 99;
    }, t`Nutzungsdauer zwischen 2 und 99 Jahren angeben`),
    businessShare: z.string().refine((value) => {
        const share = Number(value);
        return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // DEG-002/#90: the stored degressive rate stays visible and editable
    // (1 % to 30 %); the API stores basis points.
    degressiveRate: z.string().refine((value) => {
        const rate = Number(value);
        return Number.isFinite(rate) && rate >= 1 && rate <= 30;
    }, t`Degressiven Satz zwischen 1 und 30 Prozent angeben`),
    category: z.string(),
});

type EditFormValues = z.infer<ReturnType<typeof createSchema>>;

const toEuroInput = (cents: number): string => (cents / 100).toFixed(2);

export interface EaAssetEditDialogProps {
    asset: EaAsset;
    onClose: () => void;
    onSaved: (asset: EaAsset) => void;
}

/**
 * #84: corrects an unbooked asset master. Booked AfA years stay immutable —
 * the directory disables this action for them and the API rejects it (422).
 */
export default function EaAssetEditDialog({ asset, onClose, onSaved }: EaAssetEditDialogProps) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const schema = createSchema();
    const {register, control, handleSubmit, formState: {errors, isValid}} = useForm<EditFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            name: asset.name,
            invoiceNo: asset.invoice_no,
            supplier: asset.supplier,
            purchaseDate: asset.purchase_date.slice(0, 10),
            costEuro: toEuroInput(asset.cost_cents),
            usefulLife: String(asset.useful_life_years),
            businessShare: String(asset.business_share),
            degressiveRate: asset.degressive_rate === null
                ? '30'
                : String(asset.degressive_rate / 100),
            category: asset.category ?? '',
        },
        mode: 'onTouched',
    });

    const share = Number(useWatch({control, name: 'businessShare'}));
    const movesToPrivate = Number.isFinite(share) && share < 50;
    const currentlyPrivate = asset.scope === 'private'
        || (asset.scope === undefined && asset.is_private_investment === true);
    const methodLabel = asset.method === 'degressiv' ? 'degressiv' : `${asset.useful_life_years} Jahre`;

    const submit = async (values: EditFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);
        const method: EaCreateAssetPayload['method'] =
            asset.method === 'degressiv' ? 'degressiv' : 'linear';
        try {
            const result = await updateEaAsset(asset.id, {
                name: values.name.trim(),
                invoice_no: values.invoiceNo.trim(),
                supplier: values.supplier.trim(),
                purchase_date: values.purchaseDate,
                cost_cents: centsOrNull(values.costEuro) ?? 0,
                useful_life_years: Number(values.usefulLife),
                business_share: Number(values.businessShare),
                method,
                degressive_rate: method === 'degressiv'
                    ? Math.round(Number(values.degressiveRate) * 100)
                    : null,
                category: values.category.trim(),
                is_private_investment: Number(values.businessShare) < 50,
            });
            onSaved(result.asset);
            onClose();
        } catch {
            setSaveError(t`Das Anlagegut konnte nicht gespeichert werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-asset-edit-title"
                 className="w-full max-w-2xl rounded-box bg-base-100 p-6 shadow-xl" data-testid="ea-asset-edit-dialog">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id="ea-asset-edit-title" className="text-xl font-semibold">
                            <Trans>Anlagegut bearbeiten</Trans>
                        </h2>
                        <p className="text-sm opacity-70">
                            <Trans>Korrigieren Sie die Stammdaten. Bereits gebuchte AfA-Jahre bleiben unverändert.</Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label={t`Schließen`}>
                        <Trans>Schließen</Trans>
                    </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                    <label className="form-control">
                        <span className="label-text"><Trans>Bezeichnung</Trans></span>
                        <input type="text" className="input input-bordered" {...register('name')} required />
                        {errors.name && <span className="text-error text-xs mt-1">{errors.name.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Rechnungsnummer</Trans></span>
                        <input type="text" className="input input-bordered" {...register('invoiceNo')} required />
                        {errors.invoiceNo && <span className="text-error text-xs mt-1">{errors.invoiceNo.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Lieferant</Trans></span>
                        <input type="text" className="input input-bordered" {...register('supplier')} required />
                        {errors.supplier && <span className="text-error text-xs mt-1">{errors.supplier.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Anschaffungsdatum</Trans></span>
                        <input type="date" className="input input-bordered" {...register('purchaseDate')} required />
                        {errors.purchaseDate && <span className="text-error text-xs mt-1">{errors.purchaseDate.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Anschaffungskosten (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered" {...register('costEuro')} required />
                        {errors.costEuro && <span className="text-error text-xs mt-1">{errors.costEuro.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Nutzungsdauer (Jahre)</Trans></span>
                        <input type="number" min={2} max={99} className="input input-bordered" {...register('usefulLife')} required />
                        {errors.usefulLife && <span className="text-error text-xs mt-1">{errors.usefulLife.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                        <input type="number" min={0} max={100} step={5} className="input input-bordered" {...register('businessShare')} required />
                        {errors.businessShare && <span className="text-error text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    {asset.method === 'degressiv' && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Degressiver Satz (%)</Trans></span>
                            <input type="number" min={1} max={30} step={1} className="input input-bordered" {...register('degressiveRate')} required />
                            {errors.degressiveRate && <span className="text-error text-xs mt-1">{errors.degressiveRate.message}</span>}
                        </label>
                    )}
                    <label className="form-control">
                        <span className="label-text"><Trans>AfA-Kategorie</Trans></span>
                        <input type="text" className="input input-bordered" {...register('category')} />
                    </label>
                </div>

                <p className="text-sm opacity-70 mt-3">
                    <Trans>Abschreibung: {methodLabel}</Trans>
                </p>

                {movesToPrivate !== currentlyPrivate && (
                    <p className="alert alert-warning mt-3" role="status" data-testid="ea-edit-scope-hint">
                        {movesToPrivate ? (
                            <Trans>Mit einem Betriebsanteil unter 50 % wechselt das Gut in das Verzeichnis „Private Güter".</Trans>
                        ) : (
                            <Trans>Mit einem Betriebsanteil ab 50 % wechselt das Gut in das „Anlagenverzeichnis".</Trans>
                        )}
                    </p>
                )}

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <div className="flex justify-end gap-2 mt-6">
                    <button type="button" className="btn btn-outline" onClick={onClose}><Trans>Abbrechen</Trans></button>
                    <button type="button" className="btn btn-primary" onClick={handleSubmit(submit)}
                        disabled={!isValid || isSaving} data-testid="ea-asset-edit-save">
                        <Trans>Änderungen speichern</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}
