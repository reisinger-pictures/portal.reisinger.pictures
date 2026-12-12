import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import useSWR from 'swr';
import { updateEaAsset, useEaKinds, type EaAsset, type EaAssetComparison, type EaAssetKind, type EaCreateAssetPayload } from '../../../logic/useEa';
import {
    DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS,
    eaCategorySuggestionKey,
    fetchEaProjection,
} from '../../../logic/eaAssetProjection';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { afaCategoryOptions } from '../../../logic/eaAfaKinds';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { eaAssetEditableInEntryYear, eaAssetHasBookedYear, isCalendarIsoDate } from '../../../logic/eaInputGuards';
import EaDialogHeader from './EaDialogHeader';
import EaDepreciationPanel from './EaDepreciationPanel';
import { MovableAssetDepreciationHint } from './MovableAssetDepreciationHint';

/**
 * #158: Anschaffungskosten sind deutsches Komma-Textfeld — die Vorbelegung
 * (`formatGermanEuroInput`) und der Parser (`parseGermanEuroCents`) bilden ein
 * Paar, damit "1.495,60" unverändert wieder 149560 Cent ergibt. Ein Betrag muss
 * positiv sein; die Cent-Arithmetik bleibt ganzzahlig.
 */
const centsOrNull = (value: string): number | null => {
    const cents = parseGermanEuroCents(value);
    return cents !== null && cents > 0 ? cents : null;
};

/** Local calendar date as `YYYY-MM-DD`; a purchase date must not be after it. */
const todayIso = (): string => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
};

const monthOf = (isoDate: string): number => Number(isoDate.slice(5, 7));

/**
 * #394/H3: `band` bounds the share to the asset's current directory
 * (business 50–100, Nutzungseinlagen 0–50); `null` keeps the legacy 0–100
 * range for group members, whose field is disabled (M1).
 */
const createSchema = (band: {min: number; max: number} | null) => {
    const today = todayIso();
    const shareMin = band?.min ?? 0;
    const shareMax = band?.max ?? 100;

    return z.object({
        // D-128: die Art entscheidet, welche AfA-Felder Pflicht sind.
        assetKind: z.enum(['movable', 'building', 'land']),
        name: z.string().min(1, t`Bitte eine Bezeichnung angeben`),
        // #211: die Belegnummer bleibt schreibgeschützt; nur die Nummer des
        // Lieferanten ist bearbeitbar.
        supplierInvoiceNo: z.string(),
        supplier: z.string().min(1, t`Bitte den Lieferanten angeben`),
        purchaseDate: z.string()
            .refine(isCalendarIsoDate, t`Bitte ein gültiges Anschaffungsdatum wählen`)
            // #121: EUE-058 answers a future acquisition date only after the
            // save; the form rejects it interactively.
            .refine((value) => !isCalendarIsoDate(value) || value <= today,
                t`Das Anschaffungsdatum darf nicht in der Zukunft liegen`),
        costEuro: z.string().refine((value) => centsOrNull(value) !== null,
            t`Bitte einen Betrag größer als null angeben`),
        usefulLife: z.string(),
        // D-128: 2,5 % (250) oder 1,5 % (150) pro Jahr.
        buildingRate: z.string(),
        businessShare: z.string().refine((value) => {
            const share = Number(value);
            return Number.isInteger(share) && share >= shareMin && share <= shareMax && share % 5 === 0;
        }, t`Betriebsanteil in 5-%-Schritten von ${shareMin} bis ${shareMax} angeben`),
        // DEG-002/#90: the stored degressive rate stays visible and editable
        // (1 % to 30 %); the API stores basis points.
        degressiveRate: z.string().refine((value) => {
            const rate = Number(value);
            return Number.isFinite(rate) && rate >= 1 && rate <= 30;
        }, t`Degressiven Satz zwischen 1 und 30 Prozent angeben`),
        // #121: EUE-053 marks a missing AfA category after saving; the field is
        // prefilled with the stored value (or the catalogue suggestion) and is
        // required from here on. D-128: Grund und Boden braucht keine Kategorie.
        category: z.string(),
    }).superRefine((values, ctx) => {
        if (values.assetKind === 'land') return;

        const years = Number(values.usefulLife);
        if (!Number.isInteger(years) || years < 2 || years > 99) {
            ctx.addIssue({
                code: 'custom',
                path: ['usefulLife'],
                message: t`Nutzungsdauer zwischen 2 und 99 Jahren angeben`,
            });
        }

        if (values.category.trim() === '') {
            ctx.addIssue({
                code: 'custom',
                path: ['category'],
                message: t`Bitte die AfA-Kategorie angeben`,
            });
        }

        if (values.assetKind === 'building' && values.buildingRate !== '250' && values.buildingRate !== '150') {
            ctx.addIssue({
                code: 'custom',
                path: ['buildingRate'],
                message: t`Bitte einen AfA-Satz von 2,5 % oder 1,5 % wählen`,
            });
        }
    });
};

type EditFormValues = z.infer<ReturnType<typeof createSchema>>;

export interface EaAssetEditDialogProps {
    asset: EaAsset;
    /** #438: die Gruppe des Guts hat ein gebuchtes Jahr (vom Panel berechnet). */
    assetGroupHasBookedYear?: boolean;
    onClose: () => void;
    onSaved: (asset: EaAsset) => void;
}

/**
 * #84/#438/#465: corrects an asset master. A booked asset (any booked
 * year row) or a member of a booked group may only be renamed here —
 * every other field is disabled and the submit sends the stored values
 * back unchanged; the API accepts exactly that pure name change and
 * rejects everything else (422). Exception (#465): a single asset whose
 * booked years all lie in its entry year (`created_at`) stays fully
 * editable — the API rewrites the booked entry-year row in place and
 * answers 422 (shown here) once that December is closed.
 */
export default function EaAssetEditDialog({ asset, assetGroupHasBookedYear = false, onClose, onSaved }: EaAssetEditDialogProps) {
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // #121: a legacy asset without a category gets the catalogue suggestion as
    // its prefilled value; the field stays editable and becomes required.
    const [categoryEdited, setCategoryEdited] = useState(false);
    const appliedSuggestion = useRef<string | null>(null);
    const kinds = useEaKinds();
    // D-131/#289: bei genau 50 % bleibt das gespeicherte Verzeichnis erhalten
    // (der Client sendet es), bei jedem anderen Anteil folgt es dem Anteil.
    const currentScope: 'business' | 'nutzungseinlage' =
        asset.scope === 'business' || asset.scope === 'nutzungseinlage'
            ? asset.scope
            : asset.is_nutzungseinlage === true ? 'nutzungseinlage' : 'business';
    // #394/M1: a group member's share follows the group — field disabled.
    const isGroupMember = asset.ea_asset_group_id != null;
    // #438: a booked year row — or membership in a booked group — restricts
    // the dialog to the name field. #465: the entry-year constellation
    // (single, not disposed, all booked years in the `created_at` year)
    // lifts the restriction; the API stays the authority (December lock).
    // #465 redo F5: the asset kind stays locked in that mode — a kind
    // change is not part of the exception.
    const entryYearEditable = eaAssetEditableInEntryYear(asset);
    const isBooked = (eaAssetHasBookedYear(asset) || assetGroupHasBookedYear)
        && !entryYearEditable;
    // #394/H3: the share stays inside the current directory's band.
    const shareBand = isGroupMember
        ? null
        : currentScope === 'nutzungseinlage' ? {min: 0, max: 50} : {min: 50, max: 100};
    const schema = createSchema(shareBand);
    const today = todayIso();
    const assetKind = asset.asset_kind ?? 'movable';
    const storedBuildingRate = asset.building_rate_per_10000 ?? 250;
    const {register, control, getValues, setValue, handleSubmit,
        formState: {errors, isValid, touchedFields, isSubmitted, isDirty}} = useForm<EditFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            assetKind,
            name: asset.name,
            supplierInvoiceNo: asset.supplier_invoice_no ?? '',
            supplier: asset.supplier,
            purchaseDate: asset.purchase_date.slice(0, 10),
            costEuro: formatGermanEuroInput(asset.cost_cents),
            usefulLife: asset.useful_life_years === null ? '10' : String(asset.useful_life_years),
            buildingRate: String(storedBuildingRate),
            businessShare: String(asset.business_share),
            degressiveRate: asset.degressive_rate === null
                ? '30'
                : String(asset.degressive_rate / 100),
            category: (asset.category ?? '').trim(),
        },
        // `onChange` keeps `isValid` live for the disabled save button. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    // #239: Escape, ✕ und „Abbrechen" ask before discarding a changed master.
    const requestClose = useGuardedClose(onClose, isDirty);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: requestClose});

    const storedCategory = (asset.category ?? '').trim();
    const acquisitionMonth = monthOf(asset.purchase_date.slice(0, 10));
    const selectedKind = useWatch({control, name: 'assetKind'}) as EaAssetKind;
    const isLand = selectedKind === 'land';
    const isBuilding = selectedKind === 'building';
    // The draft freezes the stored facts, so the suggestion is requested once
    // and cannot shift while the user edits the dialog. Grund und Boden hat
    // keine Kategorie und braucht deshalb keinen Vorschlag.
    const suggestionDraft = isLand || storedCategory !== ''
        || !Number.isInteger(acquisitionMonth) || acquisitionMonth < 1 || acquisitionMonth > 12
        ? null
        : {
            name: asset.name,
            costCents: asset.cost_cents,
            usefulLifeYears: asset.useful_life_years ?? 0,
            acquisitionMonth,
            businessShare: asset.business_share,
            degressiveRateBasisPoints: asset.degressive_rate ?? DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS,
        };
    const suggestion = useSWR<EaAssetComparison>(
        suggestionDraft === null ? null : eaCategorySuggestionKey(suggestionDraft),
        () => {
            if (suggestionDraft === null) {
                throw new Error('The category suggestion needs the acquisition facts.');
            }

            return fetchEaProjection(suggestionDraft);
        },
    );
    const suggestedCategory = suggestion.data?.suggested_category?.type ?? '';
    const categoryInput = useWatch({control, name: 'category'});
    const selectedCategory = (categoryInput ?? '').trim();
    const categoryOptions = afaCategoryOptions(
        kinds.data?.expense,
        [asset.category, categoryInput, suggestedCategory],
    );

    useEffect(() => {
        if (categoryEdited || suggestedCategory === '') return;
        const current = getValues('category').trim();
        if (current !== '' && current !== appliedSuggestion.current) return;
        appliedSuggestion.current = suggestedCategory;
        if (current === suggestedCategory) return;
        setValue('category', suggestedCategory, {shouldValidate: true});
    }, [appliedSuggestion, categoryEdited, getValues, setValue, suggestedCategory]);

    const share = Number(useWatch({control, name: 'businessShare'}));
    const buildingRateInput = useWatch({control, name: 'buildingRate'});
    const costEuroInput = useWatch({control, name: 'costEuro'});
    const usefulLifeInput = useWatch({control, name: 'usefulLife'});
    const purchaseDateInput = useWatch({control, name: 'purchaseDate'});
    const degressiveRateInput = useWatch({control, name: 'degressiveRate'});
    // AN-09: der effektive Gruppenanteil (D-89) gehört an den Hinweis.
    const groupShare = asset.effective_business_share ?? asset.business_share;
    // AN-12: AfA-Wirkungsvorschau vor dem Speichern aus den Live-Feldern —
    // dieselbe informative Projektion wie im Create-Dialog, nie eine Buchung.
    // #468: der Name bleibt wie im suggestionDraft der gespeicherte — er
    // beeinflusst nur die Kategorie, nie die Beträge; ein Live-Name würde
    // pro Tastenschlag einen neuen SWR-Schlüssel erzeugen.
    const editCostCents = centsOrNull(costEuroInput ?? '');
    const editLife = Number(usefulLifeInput);
    const editMonth = monthOf(purchaseDateInput ?? '');
    const editRate = Number(degressiveRateInput);
    const projectionDraft = !isLand && !isBuilding && editCostCents !== null
        && Number.isInteger(editLife) && editLife >= 2 && editLife <= 99
        && Number.isInteger(editMonth) && editMonth >= 1 && editMonth <= 12
        && Number.isFinite(share)
        ? {
            name: asset.name,
            costCents: editCostCents,
            usefulLifeYears: editLife,
            acquisitionMonth: editMonth,
            businessShare: isGroupMember ? groupShare : share,
            degressiveRateBasisPoints: Number.isFinite(editRate) && editRate >= 1 && editRate <= 30
                ? Math.round(editRate * 100)
                : DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS,
        }
        : null;
    const purchaseYear = Number((purchaseDateInput ?? '').slice(0, 4))
        || Number(asset.purchase_date.slice(0, 4));

    // #99: Fehler erst nach Berühren/Verlassen oder einem Submit-Versuch.
    const showError = (field: keyof EditFormValues): boolean =>
        touchedFields[field] === true || isSubmitted;
    // #438: im Nur-Namen-Modus verweist jedes deaktivierte Feld auf den
    // sichtbaren Hinweis; ein angezeigter Feldfehler bleibt zusätzlich
    // referenziert.
    const nameOnlyHintId = 'ea-asset-edit-name-only-hint';
    const describedBy = (errorId: string | null): string | undefined => {
        const ids = [isBooked ? nameOnlyHintId : null, errorId].filter((id) => id !== null);
        return ids.length === 0 ? undefined : ids.join(' ');
    };
    const targetScope: 'business' | 'nutzungseinlage' = !Number.isFinite(share)
        ? currentScope
        : share === 50 ? currentScope : share <= 50 ? 'nutzungseinlage' : 'business';
    // #394/H3: a cross-band value is rejected in-dialog (schema + disabled
    // save); the hint names the only truthful path — 50 % first, then the
    // dedicated directory switch.
    const shareOutsideBand = shareBand !== null && Number.isFinite(share)
        && (share < shareBand.min || share > shareBand.max);
    const buildingRateLabel = buildingRateInput === '150' ? '1,5' : '2,5';
    const methodLabel = isLand
        ? 'keine AfA (Grund und Boden)'
        : isBuilding
            ? `linear mit ${buildingRateLabel} % pro Jahr`
            : asset.method === 'degressive' ? 'degressiv' : `${asset.useful_life_years} Jahre`;

    const submit = async (values: EditFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);
        const method: EaCreateAssetPayload['method'] =
            !isLand && !isBuilding && asset.method === 'degressive' ? 'degressive' : 'linear';
        try {
            const payload: EaCreateAssetPayload = {
                name: values.name.trim(),
                supplier_invoice_no: values.supplierInvoiceNo.trim() || null,
                supplier: values.supplier.trim(),
                purchase_date: values.purchaseDate,
                cost_cents: centsOrNull(values.costEuro) ?? 0,
                useful_life_years: isLand ? null : Number(values.usefulLife),
                asset_kind: values.assetKind,
                building_rate_per_10000: values.assetKind === 'building' ? Number(values.buildingRate) : null,
                business_share: Number(values.businessShare),
                method,
                degressive_rate: method === 'degressive'
                    ? Math.round(Number(values.degressiveRate) * 100)
                    : null,
                category: isLand ? null : values.category.trim(),
                is_nutzungseinlage: targetScope === 'nutzungseinlage',
                // D-131/#289: genau 50 % darf in beiden Verzeichnissen liegen;
                // nur dort übermittelt der Client den bestehenden Scope.
                ...(Number(values.businessShare) === 50 ? {scope: currentScope} : {}),
            };
            // #438: bei einem gebuchten Gut (oder Mitglied einer gebuchten
            // Gruppe) geht nur der Name hinaus — alle anderen Werte sind
            // die gespeicherten, unverändert zurück.
            if (isBooked) {
                payload.supplier_invoice_no = asset.supplier_invoice_no ?? null;
                payload.supplier = asset.supplier;
                payload.purchase_date = asset.purchase_date.slice(0, 10);
                payload.cost_cents = asset.cost_cents;
                payload.useful_life_years = asset.useful_life_years;
                payload.asset_kind = asset.asset_kind ?? 'movable';
                payload.building_rate_per_10000 = asset.building_rate_per_10000 ?? null;
                payload.business_share = asset.business_share;
                payload.degressive_rate = method === 'degressive' ? (asset.degressive_rate ?? null) : null;
                payload.category = (asset.asset_kind ?? 'movable') === 'land' ? null : (asset.category ?? '');
            }
            const result = await updateEaAsset(asset.id, payload);
            onSaved(result.asset);
            onClose();
        } catch (error) {
            // D-131/#289: der 422-Grund nennt den Verzeichniswechsel-Beleg und
            // die Begründung. Diesen Text nicht durch eine allgemeine Meldung
            // ersetzen — nur er sagt, was der Nutzer als Nächstes tun kann.
            setSaveError(error instanceof Error && error.message !== ''
                ? error.message
                : t`Das Anlagegut konnte nicht gespeichert werden. Gebuchte Jahre bleiben unverändert.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-asset-edit-title"
                 className="max-h-dvh w-full max-w-2xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl" data-testid="ea-asset-edit-dialog">
                <EaDialogHeader
                    titleId="ea-asset-edit-title"
                    title={<Trans>Anlagegut bearbeiten</Trans>}
                    intro={entryYearEditable
                        ? <Trans>Korrigieren Sie die Stammdaten. Die gebuchte AfA des Eintragejahrs wird an den neuen Plan angepasst.</Trans>
                        : <Trans>Korrigieren Sie die Stammdaten. Bereits gebuchte AfA-Jahre bleiben unverändert.</Trans>}
                    onClose={requestClose}
                />

                <form onSubmit={handleSubmit((values) => void submit(values))} noValidate
                      data-testid="ea-asset-edit-form">
                {isBooked && (
                    <p id="ea-asset-edit-name-only-hint" className="text-sm opacity-70 mt-3"
                       data-testid="ea-asset-edit-name-only-hint">
                        <Trans>Nur die Bezeichnung kann geändert werden — gebuchte Jahre oder die gebuchte Gruppe bleiben unverändert.</Trans>
                    </p>
                )}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Wirtschaftsgutart</Trans></span>
                        <select className="select select-bordered" {...register('assetKind')} disabled={isBooked || entryYearEditable}
                            aria-describedby={describedBy(null)}
                            aria-label={t`Wirtschaftsgutart`} data-testid="ea-asset-kind">
                            <option value="movable"><Trans>Bewegliches Wirtschaftsgut</Trans></option>
                            <option value="building"><Trans>Gebäude</Trans></option>
                            <option value="land"><Trans>Grund und Boden</Trans></option>
                        </select>
                        <span className="text-xs opacity-70 mt-1">
                            {isLand ? (
                                <Trans>Grund und Boden wird nicht abgeschrieben. Es entsteht kein AfA-Plan; die Anschaffung wird nur dokumentiert.</Trans>
                            ) : isBuilding ? (
                                <Trans>Gebäude werden linear mit dem gewählten Jahressatz abgeschrieben; der Satz bestimmt die Abschreibungsdauer.</Trans>
                            ) : (
                                <MovableAssetDepreciationHint />
                            )}
                        </span>
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Bezeichnung</Trans></span>
                        <input type="text" className="input input-bordered" aria-invalid={showError('name') && errors.name ? true : undefined} aria-describedby={showError('name') && errors.name ? 'ea-asset-edit-name-error' : undefined} {...register('name')} required />
                        {showError('name') && errors.name && <span id="ea-asset-edit-name-error" className="text-error-strong text-xs mt-1">{errors.name.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Belegnummer</Trans></span>
                        <input type="text" className="input input-bordered bg-base-200 text-base-content/60 cursor-not-allowed"
                            value={asset.invoice_no ?? ''} placeholder={t`noch keine Belegnummer`} readOnly aria-readonly="true"
                            aria-label={t`Belegnummer`} data-testid="ea-asset-belegnummer" />
                        <span className="text-xs opacity-70 mt-1">
                            <Trans>Die Belegnummer wird mit der Abschlussvorbereitung des Kaufjahrs vergeben und kann nicht geändert werden.</Trans>
                        </span>
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Rechnungsnummer des Lieferanten</Trans></span>
                        <input type="text" className="input input-bordered" maxLength={64}
                            aria-describedby={describedBy(null)}
                            {...register('supplierInvoiceNo')} disabled={isBooked} />
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Lieferant</Trans></span>
                        <input type="text" className="input input-bordered" aria-invalid={showError('supplier') && errors.supplier ? true : undefined} aria-describedby={describedBy(showError('supplier') && errors.supplier ? 'ea-asset-edit-supplier-error' : null)} {...register('supplier')} disabled={isBooked} required />
                        {showError('supplier') && errors.supplier && <span id="ea-asset-edit-supplier-error" className="text-error-strong text-xs mt-1">{errors.supplier.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Anschaffungsdatum</Trans></span>
                        <input type="date" className="input input-bordered" max={today} aria-invalid={showError('purchaseDate') && errors.purchaseDate ? true : undefined} aria-describedby={describedBy(showError('purchaseDate') && errors.purchaseDate ? 'ea-asset-edit-purchaseDate-error' : null)} {...register('purchaseDate')} disabled={isBooked} required />
                        {showError('purchaseDate') && errors.purchaseDate && <span id="ea-asset-edit-purchaseDate-error" className="text-error-strong text-xs mt-1">{errors.purchaseDate.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Anschaffungskosten (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered" aria-invalid={showError('costEuro') && errors.costEuro ? true : undefined} aria-describedby={describedBy(showError('costEuro') && errors.costEuro ? 'ea-asset-edit-costEuro-error' : null)} {...register('costEuro')} disabled={isBooked} required />
                        {showError('costEuro') && errors.costEuro && <span id="ea-asset-edit-costEuro-error" className="text-error-strong text-xs mt-1">{errors.costEuro.message}</span>}
                    </label>
                    {!isLand && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Nutzungsdauer (Jahre)</Trans></span>
                            <input type="number" min={2} max={99} className="input input-bordered" aria-invalid={showError('usefulLife') && errors.usefulLife ? true : undefined} aria-describedby={describedBy(showError('usefulLife') && errors.usefulLife ? 'ea-asset-edit-usefulLife-error' : null)} {...register('usefulLife')} disabled={isBooked} required />
                            {showError('usefulLife') && errors.usefulLife && <span id="ea-asset-edit-usefulLife-error" className="text-error-strong text-xs mt-1">{errors.usefulLife.message}</span>}
                        </label>
                    )}
                    {isBuilding && (
                        <label className="form-control">
                            <span className="label-text"><Trans>AfA-Satz pro Jahr</Trans></span>
                            {/* #235: 2,5 % ist die Vorgabe und bleibt zuerst (numerische/fachliche Reihenfolge), daher bewusst nicht alphabetisch sortiert. */}
                            <select className="select select-bordered" aria-invalid={showError('buildingRate') && errors.buildingRate ? true : undefined} aria-describedby={describedBy(showError('buildingRate') && errors.buildingRate ? 'ea-asset-edit-buildingRate-error' : null)} {...register('buildingRate')} disabled={isBooked}
                                data-testid="ea-building-rate" required>
                                <option value="250"><Trans>2,5 % pro Jahr</Trans></option>
                                <option value="150"><Trans>1,5 % pro Jahr</Trans></option>
                            </select>
                            {showError('buildingRate') && errors.buildingRate && <span id="ea-asset-edit-buildingRate-error" className="text-error-strong text-xs mt-1">{errors.buildingRate.message}</span>}
                        </label>
                    )}
                    <label className="form-control">
                        <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                        <input type="number" min={shareBand?.min ?? 0} max={shareBand?.max ?? 100} step={5}
                            className="input input-bordered" {...register('businessShare')} required
                            id="ea-asset-edit-share"
                            aria-invalid={showError('businessShare') && errors.businessShare ? true : undefined}
                            aria-describedby={describedBy(showError('businessShare') && errors.businessShare ? 'ea-asset-edit-share-error' : null)}
                            disabled={isGroupMember || isBooked} />
                        {isGroupMember && (
                            <span className="text-xs opacity-70 mt-1" data-testid="ea-edit-group-share-hint">
                                <Trans>Anteil folgt der Anlagegruppe ({groupShare} %)</Trans>
                            </span>
                        )}
                        {showError('businessShare') && errors.businessShare && <span id="ea-asset-edit-share-error" className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    {!isLand && !isBuilding && asset.method === 'degressive' && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Degressiver Satz (%)</Trans></span>
                            <input type="number" min={1} max={30} step={1} className="input input-bordered" aria-invalid={showError('degressiveRate') && errors.degressiveRate ? true : undefined} aria-describedby={describedBy(showError('degressiveRate') && errors.degressiveRate ? 'ea-asset-edit-degressiveRate-error' : null)} {...register('degressiveRate')} disabled={isBooked} required />
                            {showError('degressiveRate') && errors.degressiveRate && <span id="ea-asset-edit-degressiveRate-error" className="text-error-strong text-xs mt-1">{errors.degressiveRate.message}</span>}
                        </label>
                    )}
                    {!isLand && (
                        <label className="form-control">
                            <span className="label-text"><Trans>AfA-Kategorie</Trans></span>
                            {/* #210: Der Katalog ist maßgeblich; Altwerte bleiben auswählbar, es gibt keinen Freitext. */}
                            <select className="select select-bordered" data-testid="ea-asset-category"
                                aria-invalid={showError('category') && errors.category ? true : undefined} aria-describedby={describedBy(showError('category') && errors.category ? 'ea-asset-edit-category-error' : null)} {...register('category', {onChange: () => setCategoryEdited(true)})} disabled={isBooked} required>
                                <option value="">—</option>
                                {categoryOptions.map((option) => (
                                    <option key={option} value={option}>{option}</option>
                                ))}
                            </select>
                            {!categoryEdited && suggestedCategory !== '' && selectedCategory === suggestedCategory && (
                                <span className="text-xs opacity-70 mt-1" data-testid="ea-category-suggestion">
                                    <Trans>Vorschlag aus dem Katalog</Trans>
                                </span>
                            )}
                            {showError('category') && errors.category && <span id="ea-asset-edit-category-error" className="text-error-strong text-xs mt-1">{errors.category.message}</span>}
                        </label>
                    )}
                </div>

                <p className="text-sm opacity-70 mt-3">
                    <Trans>Abschreibung: {methodLabel}</Trans>
                </p>

                {/* AN-12: Wirkungsvorschau vor dem Speichern (Edit). */}
                {!isLand && !isBuilding && (
                    <div className="mt-4">
                        <EaDepreciationPanel
                            scope={currentScope}
                            isUsed={asset.is_used ?? false}
                            draft={projectionDraft}
                            startYear={purchaseYear}
                        />
                    </div>
                )}

                {shareOutsideBand && (
                    <p className="alert alert-warning mt-3" role="status" data-testid="ea-edit-scope-hint">
                        {currentScope === 'business' ? (
                            <Trans>Dieser Anteil liegt außerhalb des Anlagenverzeichnisses (50–100 %). Um das Verzeichnis zu wechseln, setzen Sie zuerst auf 50 % und wechseln Sie dann das Verzeichnis.</Trans>
                        ) : (
                            <Trans>Dieser Anteil liegt außerhalb der Nutzungseinlagen (0–50 %). Um das Verzeichnis zu wechseln, setzen Sie zuerst auf 50 % und wechseln Sie dann das Verzeichnis.</Trans>
                        )}
                    </p>
                )}

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                {/* #394/M9: single close pattern like the create dialog — the
                    header ✕ (guarded) is the only close action. */}
                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-primary" onClick={handleSubmit(submit)}
                        disabled={!isValid || isSaving} data-testid="ea-asset-edit-save">
                        <Trans>Änderungen speichern</Trans>
                    </button>
                </div>
                </form>
            </div>
        </div>
    );
}
