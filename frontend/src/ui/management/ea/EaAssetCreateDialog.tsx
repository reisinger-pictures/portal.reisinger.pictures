import { useEffect, useRef, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import useSWR from 'swr';
import {
    createEaAsset,
    uploadEaDocument,
    useEaKinds,
    type EaAssetComparison,
    type EaAssetKind,
    type EaCreateAssetPayload,
} from '../../../logic/useEa';
import {
    DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS,
    eaCategorySuggestionKey,
    fetchEaProjection,
    type EaDepreciationDraft,
} from '../../../logic/eaAssetProjection';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { afaCategoryOptions } from '../../../logic/eaAfaKinds';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useUI } from '../../components/UIContext';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { isCalendarIsoDate } from '../../../logic/eaInputGuards';
import EaDepreciationPanel from './EaDepreciationPanel';
import { MovableAssetDepreciationHint } from './MovableAssetDepreciationHint';

type EaAssetScope = 'business' | 'nutzungseinlage';

/** #82: `is_used` is an additional API field of the same write path. */
interface EaAssetPayloadWithUsed extends EaCreateAssetPayload {
    is_used: boolean;
}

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
 * #304/#391: the intake file is uploaded ONLY after the user has confirmed
 * the asset — in one request with `asset_id`: the server stores
 * `receipt_no: null` and attaches the document to the new asset. The asset's
 * number follows with the closing preparation of the booking month (#384);
 * the client never invents a number and never sends an OCR number.
 * Module-level and effect-free: the try/catch stays outside the component so
 * the React Compiler keeps the dialog compilable. Returns null on success or
 * the German error to show; the asset itself stays created when the upload
 * or assignment fails.
 */
async function attachIntakeReceipt(
    file: File,
    year: number,
    month: number,
    assetId: number,
): Promise<string | null> {
    try {
        const uploaded = await uploadEaDocument({file, year, month, asset_id: assetId});
        if (uploaded.attached === false) {
            return t`Das Anlagegut wurde angelegt. Die Datei wurde hochgeladen, konnte aber nicht zugeordnet werden. Sie finden sie über „Beleg anhängen" an der neuen Karte.`;
        }
        return null;
    } catch {
        return t`Das Anlagegut wurde angelegt, aber die Datei konnte nicht als Beleg zugeordnet werden. Falls sie hochgeladen wurde, finden Sie sie über „Beleg anhängen" an der neuen Karte.`;
    }
}

const createSchema = () => {
    const today = todayIso();

    return z.object({
        // D-128: die Art entscheidet, welche AfA-Felder Pflicht sind.
        assetKind: z.enum(['movable', 'building', 'land']),
        name: z.string().min(1, t`Bitte eine Bezeichnung angeben`),
        // #211: die Belegnummer vergibt der Server; nur die Nummer des
        // Lieferanten ist ein optionaler Freitext.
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
        // #121: EUE-053 marks a missing AfA category after saving. The catalogue
        // suggestion (below) prefills the field; an empty one blocks the save.
        // D-128: Grund und Boden braucht keine Kategorie.
        category: z.string(),
        isUsed: z.boolean(),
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

type CreateFormValues = z.infer<ReturnType<typeof createSchema>>;

export interface EaAssetCreateDialogProps {
    year: number;
    /** The directory the entry is created in: business => Anlagenverzeichnis, nutzungseinlage => Nutzungseinlagen. */
    scope: EaAssetScope;
    /** Draft taken over from the other directory (wrong-directory hand-off). */
    prefill?: Partial<EaCreateAssetPayload>;
    /** #304: intake file, uploaded and attached only after this save is confirmed. */
    intakeFile?: File;
    /** #304: tells the owner to drop the consumed draft (including its file). */
    onIntakeConsumed?: () => void;
    onClose: () => void;
    /**
     * Called after a successful create so the owning directory can refresh and
     * report. Carries the intake outcome (#394/M8): the German error when the
     * intake file could not be assigned, null when it was attached (or none
     * was given) — the owner must not mask a failure with a success note.
     * #394/M4: also carries the created business share, so the owner can keep
     * the 0 % case (rein privat – keine Buchung) truthful.
     */
    onCreated: (intakeError: string | null, businessShare: number) => void;
    /**
     * Hands the entered draft to the other directory when the share does not
     * fit this one. #391/Q8: the intake receipt file travels with the draft —
     * a dropped receipt is never discarded by a directory switch.
     */
    onSwitchScope?: (scope: EaAssetScope, draft: EaCreateAssetPayload, intakeFile?: File) => void;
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
    intakeFile,
    onIntakeConsumed,
    onClose,
    onCreated,
    onSwitchScope,
}: EaAssetCreateDialogProps) {
    const {showToast} = useUI();
    const intakeFileName = intakeFile?.name ?? '';
    const [isCreating, setIsCreating] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);
    // #121: the catalogue suggestion prefills the AfA category — until the user
    // edits the field themselves, a later suggestion keeps it in sync.
    const [categoryEdited, setCategoryEdited] = useState(false);
    // D-110: ebenso bleibt eine manuell gepflegte Nutzungsdauer stehen; nur eine
    // unberührte Eingabe übernimmt die Vorgabe der gewählten AfA-Kategorie.
    const [lifeEdited, setLifeEdited] = useState(false);
    const appliedSuggestion = useRef<string | null>(null);
    const kinds = useEaKinds();
    const schema = createSchema();
    const today = todayIso();
    const defaultPurchaseDate = prefill?.purchase_date ?? `${year}-01-01`;
    // Eine übernommene Nutzungsdauer aus dem anderen Verzeichnis hat Vorrang
    // vor der Vorgabe der Art-Liste.
    const prefilledLife = prefill?.useful_life_years;
    const {register, control, getValues, setValue, handleSubmit,
        formState: {errors, isValid, touchedFields, isSubmitted, isDirty}} = useForm<CreateFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            assetKind: prefill?.asset_kind ?? 'movable',
            name: prefill?.name ?? '',
            supplierInvoiceNo: prefill?.supplier_invoice_no ?? '',
            supplier: prefill?.supplier ?? '',
            // #158: Vorgabe 2.000,00 € im deutschen Kommaformat.
            costEuro: prefill?.cost_cents !== undefined
                ? formatGermanEuroInput(prefill.cost_cents)
                : formatGermanEuroInput(200000),
            usefulLife: prefill?.useful_life_years !== undefined && prefill.useful_life_years !== null
                ? String(prefill.useful_life_years)
                : '10',
            // D-128: Vorgabe 2,5 %; bei Gebäuden ist das der maßgebliche Satz.
            buildingRate: String(prefill?.building_rate_per_10000 ?? 250),
            // A business year in the future would make `YYYY-01-01` invalid, so
            // the default stays on or before today.
            purchaseDate: defaultPurchaseDate <= today ? defaultPurchaseDate : today,
            businessShare: prefill?.business_share !== undefined
                ? String(prefill.business_share)
                : (scope === 'nutzungseinlage' ? '0' : '100'),
            degressiveRate: '30',
            category: prefill?.category ?? '',
            isUsed: false,
        },
        // `onChange` keeps `isValid` live for the disabled submit buttons. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    // #221/#239: Escape und ✕ verwerfen keine getippten Werte still.
    const requestClose = useGuardedClose(onClose, isDirty);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: requestClose});

    const name = useWatch({control, name: 'name'});
    const assetKind = useWatch({control, name: 'assetKind'}) as EaAssetKind;
    const costEuro = useWatch({control, name: 'costEuro'});
    const usefulLifeInput = useWatch({control, name: 'usefulLife'});
    const buildingRateInput = useWatch({control, name: 'buildingRate'});
    const purchaseDate = useWatch({control, name: 'purchaseDate'});
    const shareInput = useWatch({control, name: 'businessShare'});
    const rateInput = useWatch({control, name: 'degressiveRate'});
    const isUsed = useWatch({control, name: 'isUsed'});
    const categoryInput = useWatch({control, name: 'category'});

    // #99: RHF validiert beim Mount für `isValid`; ein Fehler wird erst nach
    // Berühren/Verlassen des Feldes oder einem Submit-Versuch angezeigt.
    const showError = (field: keyof CreateFormValues): boolean =>
        touchedFields[field] === true || isSubmitted;

    const costCents = centsOrNull(costEuro) ?? 0;
    const usefulLife = Number(usefulLifeInput);
    const share = Number(shareInput);
    const month = monthOf(purchaseDate);
    const costValid = centsOrNull(costEuro) !== null;
    // D-128: Grund und Boden trägt keine Nutzungsdauer; die 2–99-Prüfung gilt
    // für bewegliche Güter und Gebäude.
    const isLand = assetKind === 'land';
    const isBuilding = assetKind === 'building';
    const lifeValid = isLand || (Number.isInteger(usefulLife) && usefulLife >= 2 && usefulLife <= 99);
    const buildingRate = Number(buildingRateInput);
    const buildingRateValid = !isBuilding || buildingRate === 250 || buildingRate === 150;
    const monthValid = Number.isInteger(month) && month >= 1 && month <= 12;
    const shareValid = Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    const rate = Number(rateInput);
    const rateValid = Number.isFinite(rate) && rate >= 1 && rate <= 30;

    // D-131/#289: below 50 % only Nutzungseinlagen, above 50 % only the
    // business directory; exactly 50 % fits both and sends the tab's scope.
    const shareFitsScope = shareValid && (scope === 'business' ? share >= 50 : share <= 50);
    const canCreate = isValid && shareFitsScope && lifeValid && buildingRateValid;
    // D-93/D-130: degressive AfA stays forbidden at exactly 50 %, even in the
    // business directory, and only applies to movable new goods.
    const degressiveAllowed = scope === 'business' && share !== 50 && !isUsed && assetKind === 'movable';
    // D-128: die AfA-Projektion (linear vs. degressiv über die Nutzungsdauer)
    // hat für Gebäude und Grund und Boden keine Aussage; sie wird nur nicht
    // gerendert. Die Vorschlagsabfrage bleibt für Gebäude aktiv, sonst bliebe
    // die AfA-Kategorie ohne Vorschlag und E1A-Hinweis.
    const depreciationProjection = !isLand && !isBuilding;
    const degressiveRateBasisPoints = rateValid
        ? Math.round(rate * 100)
        : DEFAULT_DEGRESSIVE_RATE_BASIS_POINTS;

    // #468: die Vorschau hängt nur an den maßgeblichen Fakten — ihr Entwurf
    // trägt bewusst keinen (Live-)Namen, damit Tippen in der Bezeichnung
    // weder einen Request pro Tastenschlag noch ein Flackern des
    // Abschreibungsverlaufs auslöst (der Backend-Compare nutzt `name`
    // ausschließlich für `suggested_category`, nie für die Beträge).
    const projectionDraft: EaDepreciationDraft | null = !isLand && costValid && lifeValid && monthValid
        ? {
            name: '',
            costCents,
            usefulLifeYears: usefulLife,
            acquisitionMonth: month,
            businessShare: shareValid ? share : 0,
            degressiveRateBasisPoints,
        }
        : null;

    // Die Kategorie-Vorschlag folgt weiterhin dem getippten Namen — deshalb
    // ein eigener, name-sensitiver Schlüssel statt des geteilten Projektions-
    // Schlüssels oben.
    const suggestionDraft: EaDepreciationDraft | null = projectionDraft === null
        ? null
        : {...projectionDraft, name: name.trim()};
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
    const suggestedE1a = suggestion.data?.suggested_category?.e1a ?? null;
    const category = categoryInput.trim() === '' ? suggestedCategory : categoryInput.trim();
    const categoryOptions = afaCategoryOptions(
        kinds.data?.expense,
        [categoryInput, suggestedCategory, prefill?.category],
    );

    useEffect(() => {
        if (categoryEdited || suggestedCategory === '') return;
        const current = getValues('category').trim();
        // Prefilled or user-written values win; only the suggestion itself may
        // be replaced when the catalogue proposes a better match.
        if (current !== '' && current !== appliedSuggestion.current) return;
        appliedSuggestion.current = suggestedCategory;
        if (current === suggestedCategory) return;
        setValue('category', suggestedCategory, {shouldValidate: true});
    }, [appliedSuggestion, categoryEdited, getValues, setValue, suggestedCategory]);

    /**
     * D-110: die Art-Liste des Brands trägt je AfA-Kategorie eine Vorgabe-
     * Nutzungsdauer. Der Vergleich läuft getrimmt und ohne Groß-/
     * Kleinschreibung, weil eine getippte Kategorie denselben Namen meint.
     */
    useEffect(() => {
        // Eine übernommene oder selbst gepflegte Nutzungsdauer gewinnt immer.
        if (lifeEdited || prefilledLife !== undefined) return;
        const key = category.trim().toLowerCase();
        if (key === '') return;
        const kind = (kinds.data?.expense ?? []).find(
            (candidate) => candidate.type.trim().toLowerCase() === key,
        );
        const defaultLife = kind?.default_life_years ?? null;
        if (defaultLife === null) return;
        if (Number(getValues('usefulLife')) === defaultLife) return;
        setValue('usefulLife', String(defaultLife), {shouldValidate: true});
    }, [category, getValues, kinds.data, lifeEdited, prefilledLife, setValue]);

    const draft = (): EaCreateAssetPayload => {
        const values = getValues();
        const land = values.assetKind === 'land';
        return {
            name: values.name.trim(),
            supplier_invoice_no: values.supplierInvoiceNo.trim() || null,
            supplier: values.supplier.trim(),
            purchase_date: values.purchaseDate,
            cost_cents: centsOrNull(values.costEuro) ?? 0,
            useful_life_years: land ? null : Number(values.usefulLife),
            asset_kind: values.assetKind,
            building_rate_per_10000: values.assetKind === 'building' ? Number(values.buildingRate) : null,
            business_share: shareValid ? share : 0,
            method: 'linear',
            degressive_rate: null,
            category: land ? null : category,
            is_nutzungseinlage: scope === 'nutzungseinlage',
            // D-131/#289: the only case where the client chooses the directory.
            ...(share === 50 ? {scope} : {}),
        };
    };

    const submit = async (values: CreateFormValues, method: 'linear' | 'degressive') => {
        if (!canCreate || isCreating) return;
        if (method === 'degressive' && !degressiveAllowed) return;
        setIsCreating(true);
        setCreateError(null);
        const land = values.assetKind === 'land';
        try {
            const payload: EaAssetPayloadWithUsed = {
                name: values.name.trim(),
                supplier_invoice_no: values.supplierInvoiceNo.trim() || null,
                supplier: values.supplier.trim(),
                purchase_date: values.purchaseDate,
                cost_cents: centsOrNull(values.costEuro) ?? 0,
                useful_life_years: land ? null : Number(values.usefulLife),
                asset_kind: values.assetKind,
                building_rate_per_10000: values.assetKind === 'building' ? Number(values.buildingRate) : null,
                business_share: Number(values.businessShare),
                method,
                degressive_rate: method === 'degressive'
                    ? Math.round(Number(values.degressiveRate) * 100)
                    : null,
                category: land
                    ? null
                    : (values.category.trim() === '' ? suggestedCategory : values.category.trim()),
                is_nutzungseinlage: scope === 'nutzungseinlage',
                is_used: values.isUsed,
                // D-131/#289: sent only at exactly 50 %; every other share is
                // derived by the server and a conflicting value is a 422.
                ...(Number(values.businessShare) === 50 ? {scope} : {}),
            };
            const created = await createEaAsset(payload);
            // #391/Q1: Jahr UND Monat des Belegs folgen dem bestätigten
            // Kaufdatum — nicht dem Ansichtsjahr des Cockpits.
            const purchaseYear = Number(values.purchaseDate.slice(0, 4));
            const intakeError = intakeFile === undefined
                ? null
                : await attachIntakeReceipt(intakeFile, purchaseYear, month, created.asset.id);
            // The file is consumed either way: no later manual create may reuse
            // it, even when the assignment failed and the asset still exists.
            // #394/M8: the outcome travels with onCreated so the owning panel
            // shows the error instead of a success note in the same tick.
            if (intakeFile !== undefined) onIntakeConsumed?.();
            if (intakeError !== null) {
                setCreateError(intakeError);
                showToast('error', intakeError);
            }
            onCreated(intakeError, Number(values.businessShare));
        } catch {
            setCreateError(t`Das Anlagegut konnte nicht angelegt werden. Prüfen Sie die Angaben und versuchen Sie es erneut.`);
        } finally {
            setIsCreating(false);
        }
    };

    const switchDirectory = () => {
        if (!onSwitchScope) return;
        // #391/Q8: die Intake-Datei folgt dem Entwurf in das andere Verzeichnis.
        onSwitchScope(scope === 'business' ? 'nutzungseinlage' : 'business', draft(), intakeFile);
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-asset-create-title"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl"
                 data-testid="ea-asset-create-dialog">
                {/* #243/#468: wave-C-#234-Muster — kein `flex-wrap`, der Text
                    darf schmal werden (`min-w-0 flex-1`) und die Schließen-
                    Aktion bleibt als Icon-only-✕ oben rechts (`shrink-0`,
                    `aria-label="Schließen"`) wie in EaDialogHeader/ModalShell.
                    Die Fußzeile hat kein „Abbrechen" mehr: gleiche Wirkung. */}
                <div className="flex items-start justify-between gap-3" data-testid="ea-asset-create-header">
                    <div className="min-w-0 flex-1 break-words">
                        <h2 id="ea-asset-create-title" className="text-xl font-semibold">
                            <Trans>Anlagegut anlegen</Trans>
                        </h2>
                        <p className="text-sm opacity-70">
                            {scope === 'business' ? (
                                <Trans>Neue betriebliche Anlagegüter erfassen. Degressive AfA ist nur für Neuware zulässig; gebrauchte Güter werden linear abgeschrieben.</Trans>
                            ) : share === 0 ? (
                                // #394/M4: at 0 % nothing is created — rein privat.
                                <Trans>Nutzungseinlagen werden immer linear abgeschrieben. Rein privat – keine Buchung: Bei 0 % Betriebsanteil entsteht kein Beleg der Nutzungseinlage.</Trans>
                            ) : (
                                <Trans>Nutzungseinlagen werden immer linear abgeschrieben. Den Beleg der Nutzungseinlage für die private Nutzung erzeugt das System automatisch im Hintergrund — er ist reine Dokumentation, kein Aufwand.</Trans>
                            )}
                        </p>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm shrink-0 min-h-11 md:min-h-0" onClick={requestClose}
                        aria-label={t`Schließen`}>
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"
                             className="h-4 w-4" aria-hidden="true">
                            <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"/>
                        </svg>
                    </button>
                </div>

                {/* AN-13: die mitgebrachte Intake-Datei war im Dialog
                    unsichtbar — sie wird erst nach der Bestätigung
                    zugeordnet, aber der Dialog sagt das jetzt ausdrücklich. */}
                {intakeFile !== undefined && (
                    <p className="alert alert-info mt-4" role="status" data-testid="ea-asset-create-intake-file">
                        <span>
                            <Trans>Datei {intakeFileName} wird nach dem Anlegen zugeordnet.</Trans>
                        </span>
                    </p>
                )}

                <form onSubmit={handleSubmit((values) => void submit(values, 'linear'))}
                      noValidate data-testid="ea-asset-create-form">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Wirtschaftsgutart</Trans></span>
                        <select className="select select-bordered" {...register('assetKind')}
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
                        <input type="text" className="input input-bordered" autoFocus aria-invalid={showError('name') && errors.name ? true : undefined} aria-describedby={showError('name') && errors.name ? 'ea-asset-create-name-error' : undefined} {...register('name')} required />
                        {showError('name') && errors.name && <span id="ea-asset-create-name-error" className="text-error-strong text-xs mt-1">{errors.name.message}</span>}
                    </label>
                    <div className="form-control" data-testid="ea-asset-number-hint">
                        <span className="label-text"><Trans>Belegnummer</Trans></span>
                        <span className="text-sm opacity-70 mt-1">
                            <Trans>Die Belegnummer wird mit der Abschlussvorbereitung vergeben (ANG-Jahr-Nummer).</Trans>
                        </span>
                    </div>
                    <label className="form-control">
                        <span className="label-text"><Trans>Rechnungsnummer des Lieferanten</Trans></span>
                        <input type="text" className="input input-bordered" maxLength={64}
                            {...register('supplierInvoiceNo')} />
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Lieferant</Trans></span>
                        <input type="text" className="input input-bordered" aria-invalid={showError('supplier') && errors.supplier ? true : undefined} aria-describedby={showError('supplier') && errors.supplier ? 'ea-asset-create-supplier-error' : undefined} {...register('supplier')} required />
                        {showError('supplier') && errors.supplier && <span id="ea-asset-create-supplier-error" className="text-error-strong text-xs mt-1">{errors.supplier.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Anschaffungsdatum</Trans></span>
                        <input type="date" className="input input-bordered" max={today} aria-invalid={showError('purchaseDate') && errors.purchaseDate ? true : undefined} aria-describedby={showError('purchaseDate') && errors.purchaseDate ? 'ea-asset-create-purchaseDate-error' : undefined} {...register('purchaseDate')} required />
                        {showError('purchaseDate') && errors.purchaseDate && <span id="ea-asset-create-purchaseDate-error" className="text-error-strong text-xs mt-1">{errors.purchaseDate.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Anschaffungskosten (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered" aria-invalid={showError('costEuro') && errors.costEuro ? true : undefined} aria-describedby={showError('costEuro') && errors.costEuro ? 'ea-asset-create-costEuro-error' : undefined} {...register('costEuro')} required />
                        {showError('costEuro') && errors.costEuro && <span id="ea-asset-create-costEuro-error" className="text-error-strong text-xs mt-1">{errors.costEuro.message}</span>}
                    </label>
                    {!isLand && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Nutzungsdauer (Jahre)</Trans></span>
                            <input type="number" min={2} max={99} className="input input-bordered"
                                aria-invalid={showError('usefulLife') && errors.usefulLife ? true : undefined} aria-describedby={showError('usefulLife') && errors.usefulLife ? 'ea-asset-create-usefulLife-error' : undefined} {...register('usefulLife', {onChange: () => setLifeEdited(true)})} required />
                            {showError('usefulLife') && errors.usefulLife && <span id="ea-asset-create-usefulLife-error" className="text-error-strong text-xs mt-1">{errors.usefulLife.message}</span>}
                        </label>
                    )}
                    {isBuilding && (
                        <label className="form-control">
                            <span className="label-text"><Trans>AfA-Satz pro Jahr</Trans></span>
                            {/* #235: 2,5 % ist die Vorgabe und bleibt zuerst (numerische/fachliche Reihenfolge), daher bewusst nicht alphabetisch sortiert. */}
                            <select className="select select-bordered" aria-invalid={showError('buildingRate') && errors.buildingRate ? true : undefined} aria-describedby={showError('buildingRate') && errors.buildingRate ? 'ea-asset-create-buildingRate-error' : undefined} {...register('buildingRate')}
                                data-testid="ea-building-rate" required>
                                <option value="250"><Trans>2,5 % pro Jahr</Trans></option>
                                <option value="150"><Trans>1,5 % pro Jahr</Trans></option>
                            </select>
                            {showError('buildingRate') && errors.buildingRate && <span id="ea-asset-create-buildingRate-error" className="text-error-strong text-xs mt-1">{errors.buildingRate.message}</span>}
                        </label>
                    )}
                    <label className="form-control">
                        <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                        <input type="number" min={0} max={100} step={5} className="input input-bordered"
                            {...register('businessShare')} required
                            id="ea-asset-create-share"
                            aria-invalid={showError('businessShare') && errors.businessShare ? true : undefined}
                            aria-describedby={showError('businessShare') && errors.businessShare ? 'ea-asset-create-share-error' : undefined} />
                        {showError('businessShare') && errors.businessShare && <span id="ea-asset-create-share-error" className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    {degressiveAllowed && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Degressiver Satz (%)</Trans></span>
                            <input type="number" min={1} max={30} step={1} className="input input-bordered"
                                aria-invalid={showError('degressiveRate') && errors.degressiveRate ? true : undefined} aria-describedby={showError('degressiveRate') && errors.degressiveRate ? 'ea-asset-create-degressiveRate-error' : undefined} {...register('degressiveRate')} required />
                            {showError('degressiveRate') && errors.degressiveRate && <span id="ea-asset-create-degressiveRate-error" className="text-error-strong text-xs mt-1">{errors.degressiveRate.message}</span>}
                        </label>
                    )}
                    {!isLand && (
                        <label className="form-control">
                            <span className="label-text"><Trans>AfA-Kategorie</Trans>{suggestedE1a ? ` · ${suggestedE1a}` : ''}</span>
                            {/* #210: Der Katalog ist maßgeblich; Altwerte bleiben auswählbar, es gibt keinen Freitext. */}
                            <select className="select select-bordered" data-testid="ea-asset-category"
                                aria-invalid={showError('category') && errors.category ? true : undefined} aria-describedby={showError('category') && errors.category ? 'ea-asset-create-category-error' : undefined} {...register('category', {onChange: () => setCategoryEdited(true)})} required>
                                <option value="">—</option>
                                {categoryOptions.map((option) => (
                                    <option key={option} value={option}>{option}</option>
                                ))}
                            </select>
                            {!categoryEdited && suggestedCategory !== '' && category === suggestedCategory && (
                                <span className="text-xs opacity-70 mt-1" data-testid="ea-category-suggestion">
                                    <Trans>Vorschlag aus dem Katalog</Trans>
                                </span>
                            )}
                            {showError('category') && errors.category && <span id="ea-asset-create-category-error" className="text-error-strong text-xs mt-1">{errors.category.message}</span>}
                        </label>
                    )}
                    {scope === 'business' && !isLand && (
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
                                <Trans>Ein Betriebsanteil unter 50 % gehört in das Verzeichnis „Nutzungseinlagen"; genau 50 % ist in beiden Verzeichnissen möglich. Übernehmen Sie die Eingaben in das private Verzeichnis.</Trans>
                            ) : (
                                <Trans>Ein Betriebsanteil über 50 % gehört in das „Anlagenverzeichnis". Übernehmen Sie die Eingaben in das betriebliche Verzeichnis.</Trans>
                            )}
                        </span>
                        {onSwitchScope && (
                            <button type="button" className="btn btn-sm btn-outline"
                                onClick={switchDirectory} data-testid="ea-switch-scope">
                                {scope === 'business'
                                    ? <Trans>In „Nutzungseinlagen" wechseln</Trans>
                                    : <Trans>Ins Anlagenverzeichnis wechseln</Trans>}
                            </button>
                        )}
                    </div>
                )}

                {/* AN-12: die Projektion steht auch im NE-Create — dort
                    linear-only (das Panel blendet degressive Spalten aus). */}
                {depreciationProjection && (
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

                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-primary" disabled={isCreating || !canCreate}
                        onClick={() => void handleSubmit((values) => submit(values, 'linear'))()}>
                        {isLand ? <Trans>Anlegen</Trans> : <Trans>Linear anlegen</Trans>}
                    </button>
                    {degressiveAllowed && (
                        <button type="button" className="btn btn-outline" disabled={isCreating || !canCreate}
                            onClick={() => void handleSubmit((values) => submit(values, 'degressive'))()}>
                            <Trans>Degressiv anlegen</Trans>
                        </button>
                    )}
                </div>
                </form>
            </div>
        </div>
    );
}
