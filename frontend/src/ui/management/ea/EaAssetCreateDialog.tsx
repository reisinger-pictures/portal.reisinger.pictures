import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import useSWR from 'swr';
import { createEaAsset, type EaAssetComparison, type EaCreateAssetPayload } from '../../../logic/useEa';
import {
    DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS,
    eaProjectionKey,
    fetchEaProjection,
    type EaDepreciationDraft,
} from '../../../logic/eaAssetProjection';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import EaDepreciationPanel from './EaDepreciationPanel';

type EaAssetScope = 'business' | 'private';

/** #82: `is_used` is an additional API field of the same write path. */
interface EaAssetPayloadWithUsed extends EaCreateAssetPayload {
    is_used: boolean;
}

const centsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    const amount = Number(value.replace(',', '.'));
    if (!Number.isFinite(amount)) return null;
    const cents = Math.round(amount * 100);
    return Number.isFinite(cents) && cents > 0 ? cents : null;
};

const toEuroInput = (cents: number): string => (cents / 100).toFixed(2);

const isIsoDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value);

const monthOf = (isoDate: string): number => Number(isoDate.slice(5, 7));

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
    // #82: 0 % is a valid share; the directory boundary is checked separately so
    // an out-of-scope entry can be handed to the other directory instead of
    // being rejected.
    businessShare: z.string().refine((value) => {
        const share = Number(value);
        return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // DEG-002/#90: the degressive rate is a user input from 1 % to 30 %; the
    // API expects basis points (100 … 3000).
    degressiveRate: z.string().refine((value) => {
        const rate = Number(value);
        return Number.isFinite(rate) && rate >= 1 && rate <= 30;
    }, t`Degressiven Satz zwischen 1 und 30 Prozent angeben`),
    category: z.string(),
    isUsed: z.boolean(),
});

type CreateFormValues = z.infer<ReturnType<typeof createSchema>>;

export interface EaAssetCreateDialogProps {
    year: number;
    /** The directory the entry is created in: business => Anlagenverzeichnis, private => Private Güter. */
    scope: EaAssetScope;
    /** Draft taken over from the other directory (wrong-directory hand-off). */
    prefill?: Partial<EaCreateAssetPayload>;
    onClose: () => void;
    /** Called after a successful create so the owning directory can refresh and report. */
    onCreated: () => void;
    /** Hands the entered draft to the other directory when the share does not fit this one. */
    onSwitchScope?: (scope: EaAssetScope, draft: EaCreateAssetPayload) => void;
}

/**
 * D-95: creating an asset is an input, so it happens in its own dialog instead
 * of an inline page form. The dialog carries the whole entry: master data, the
 * directory hand-off for a wrong business share, and the informational
 * depreciation projection (D-93/#90) derived from these facts.
 */
export default function EaAssetCreateDialog({
    year,
    scope,
    prefill,
    onClose,
    onCreated,
    onSwitchScope,
}: EaAssetCreateDialogProps) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isCreating, setIsCreating] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);
    const schema = createSchema();
    const {register, control, getValues, handleSubmit, formState: {errors, isValid}} = useForm<CreateFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            name: prefill?.name ?? '',
            invoiceNo: prefill?.invoice_no ?? '',
            supplier: prefill?.supplier ?? '',
            costEuro: prefill?.cost_cents !== undefined ? toEuroInput(prefill.cost_cents) : '2000.00',
            usefulLife: prefill?.useful_life_years !== undefined ? String(prefill.useful_life_years) : '10',
            purchaseDate: prefill?.purchase_date ?? `${year}-01-01`,
            businessShare: prefill?.business_share !== undefined
                ? String(prefill.business_share)
                : (scope === 'private' ? '0' : '100'),
            degressiveRate: '30',
            category: prefill?.category ?? '',
            isUsed: false,
        },
        mode: 'onTouched',
    });

    const name = useWatch({control, name: 'name'});
    const costEuro = useWatch({control, name: 'costEuro'});
    const usefulLifeInput = useWatch({control, name: 'usefulLife'});
    const purchaseDate = useWatch({control, name: 'purchaseDate'});
    const shareInput = useWatch({control, name: 'businessShare'});
    const rateInput = useWatch({control, name: 'degressiveRate'});
    const isUsed = useWatch({control, name: 'isUsed'});
    const categoryInput = useWatch({control, name: 'category'});

    const costCents = centsOrNull(costEuro) ?? 0;
    const usefulLife = Number(usefulLifeInput);
    const share = Number(shareInput);
    const month = monthOf(purchaseDate);
    const costValid = centsOrNull(costEuro) !== null;
    const lifeValid = Number.isInteger(usefulLife) && usefulLife >= 2 && usefulLife <= 99;
    const monthValid = Number.isInteger(month) && month >= 1 && month <= 12;
    const shareValid = Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    const rate = Number(rateInput);
    const rateValid = Number.isFinite(rate) && rate >= 1 && rate <= 30;

    // The API derives the directory from the share: `< 50` is private, `>= 50`
    // is business. The form enforces the same boundary so an entry cannot land
    // in the other directory.
    const shareFitsScope = shareValid && (scope === 'business' ? share >= 50 : share < 50);
    const canCreate = isValid && shareFitsScope;
    // D-93: degressive AfA is only valid for new goods and never for private goods.
    const degressiveAllowed = scope === 'business' && !isUsed;
    const degressiveRateBasisPoints = rateValid
        ? Math.round(rate * 100)
        : DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS;

    const projectionDraft: EaDepreciationDraft | null = costValid && lifeValid && monthValid
        ? {
            name: name.trim(),
            costCents,
            usefulLifeYears: usefulLife,
            acquisitionMonth: month,
            businessShare: shareValid ? share : 0,
            degressiveRateBasisPoints,
        }
        : null;

    // Same cache key and request as the projection panel: one API call supplies
    // both the informational history and the catalogue category suggestion.
    const suggestion = useSWR<EaAssetComparison>(
        projectionDraft === null ? null : eaProjectionKey(projectionDraft),
        () => {
            if (projectionDraft === null) {
                throw new Error('The category suggestion needs the acquisition facts.');
            }

            return fetchEaProjection(projectionDraft);
        },
    );
    const suggestedCategory = suggestion.data?.suggested_category?.type ?? '';
    const suggestedE1a = suggestion.data?.suggested_category?.e1a ?? null;
    const category = categoryInput.trim() === '' ? suggestedCategory : categoryInput.trim();

    const draft = (): EaCreateAssetPayload => {
        const values = getValues();
        return {
            name: values.name.trim(),
            invoice_no: values.invoiceNo.trim(),
            supplier: values.supplier.trim(),
            purchase_date: values.purchaseDate,
            cost_cents: centsOrNull(values.costEuro) ?? 0,
            useful_life_years: Number.isInteger(Number(values.usefulLife)) ? Number(values.usefulLife) : 0,
            business_share: shareValid ? share : 0,
            method: 'linear',
            degressive_rate: null,
            category,
            is_private_investment: scope === 'private',
        };
    };

    const submit = async (values: CreateFormValues, method: 'linear' | 'degressiv') => {
        if (!canCreate || isCreating) return;
        if (method === 'degressiv' && !degressiveAllowed) return;
        setIsCreating(true);
        setCreateError(null);
        try {
            const payload: EaAssetPayloadWithUsed = {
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
                category: values.category.trim() === '' ? suggestedCategory : values.category.trim(),
                is_private_investment: scope === 'private',
                is_used: values.isUsed,
            };
            await createEaAsset(payload);
            onCreated();
        } catch {
            setCreateError(t`Das Anlagegut konnte nicht angelegt werden. Prüfen Sie die Angaben und versuchen Sie es erneut.`);
        } finally {
            setIsCreating(false);
        }
    };

    const switchDirectory = () => {
        if (!onSwitchScope) return;
        onSwitchScope(scope === 'business' ? 'private' : 'business', draft());
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-asset-create-title"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl"
                 data-testid="ea-asset-create-dialog">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id="ea-asset-create-title" className="text-xl font-semibold">
                            <Trans>Anlagegut anlegen</Trans>
                        </h2>
                        <p className="text-sm opacity-70">
                            {scope === 'business' ? (
                                <Trans>Neue betriebliche Anlagegüter erfassen. Degressive AfA ist nur für Neuware zulässig; gebrauchte Güter werden linear abgeschrieben.</Trans>
                            ) : (
                                <Trans>Private Güter werden immer linear abgeschrieben. Den Eigenbeleg für die private Nutzung erzeugt das System automatisch im Hintergrund — er ist reine Dokumentation, kein Aufwand.</Trans>
                            )}
                        </p>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label={t`Schließen`}>
                        <Trans>Schließen</Trans>
                    </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                    <label className="form-control">
                        <span className="label-text"><Trans>Bezeichnung</Trans></span>
                        <input type="text" className="input input-bordered" autoFocus {...register('name')} required />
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
                        <input type="number" min={0} max={100} step={5} className="input input-bordered"
                            {...register('businessShare')} required />
                        {errors.businessShare && <span className="text-error text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    {degressiveAllowed && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Degressiver Satz (%)</Trans></span>
                            <input type="number" min={1} max={30} step={1} className="input input-bordered"
                                {...register('degressiveRate')} required />
                            {errors.degressiveRate && <span className="text-error text-xs mt-1">{errors.degressiveRate.message}</span>}
                        </label>
                    )}
                    <label className="form-control">
                        <span className="label-text"><Trans>AfA-Kategorie</Trans>{suggestedE1a ? ` · ${suggestedE1a}` : ''}</span>
                        <input type="text" className="input input-bordered" placeholder={suggestedCategory}
                            {...register('category')} />
                    </label>
                    {scope === 'business' && (
                        <label className="label w-fit">
                            <input type="checkbox" className="checkbox checkbox-sm" {...register('isUsed')} />
                            <span className="label-text ml-2"><Trans>Gebraucht gekauft</Trans></span>
                        </label>
                    )}
                </div>

                {!shareFitsScope && Number.isFinite(share) && (
                    <div className="alert alert-warning mt-4" role="status" data-testid="ea-scope-hint">
                        <span>
                            {scope === 'business' ? (
                                <Trans>Ein Betriebsanteil unter 50 % gehört in das Verzeichnis „Private Güter". Übernehmen Sie die Eingaben in das private Verzeichnis.</Trans>
                            ) : (
                                <Trans>Ein Betriebsanteil ab 50 % gehört in das „Anlagenverzeichnis". Übernehmen Sie die Eingaben in das betriebliche Verzeichnis.</Trans>
                            )}
                        </span>
                        {onSwitchScope && (
                            <button type="button" className="btn btn-sm btn-outline"
                                onClick={switchDirectory} data-testid="ea-switch-scope">
                                {scope === 'business'
                                    ? <Trans>In „Private Güter" wechseln</Trans>
                                    : <Trans>Ins Anlagenverzeichnis wechseln</Trans>}
                            </button>
                        )}
                    </div>
                )}

                {scope === 'business' && (
                    <div className="mt-5">
                        <EaDepreciationPanel
                            scope={scope}
                            isUsed={isUsed}
                            draft={projectionDraft}
                            startYear={year}
                        />
                    </div>
                )}

                {createError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{createError}</span></div>
                )}

                <div className="mt-6 flex flex-wrap justify-end gap-2">
                    <button type="button" className="btn btn-outline" onClick={onClose}>
                        <Trans>Abbrechen</Trans>
                    </button>
                    <button type="button" className="btn btn-primary" disabled={isCreating || !canCreate}
                        onClick={() => void handleSubmit((values) => submit(values, 'linear'))()}>
                        <Trans>Linear anlegen</Trans>
                    </button>
                    {degressiveAllowed && (
                        <button type="button" className="btn btn-outline" disabled={isCreating || !canCreate}
                            onClick={() => void handleSubmit((values) => submit(values, 'degressiv'))()}>
                            <Trans>Degressiv anlegen</Trans>
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
}
