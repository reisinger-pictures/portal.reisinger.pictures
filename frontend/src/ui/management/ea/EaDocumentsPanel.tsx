import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans, Plural } from '@lingui/react/macro';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatEuro } from '../../../logic/formatCurrency';
import { parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { sortGerman } from '../../../logic/sortGerman';
import { eaAssetHasBookedYear, eaGroupHasBookedYear } from '../../../logic/eaInputGuards';
import { formatLocaleDate } from '../../../logic/utils';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { OcrAnalysisCell } from './EaOcrAnalysisView';
import { emptyOcrAnalysis } from './ocrAnalysis';
import EaDocumentPreviewDialog from './EaDocumentPreviewDialog';
import { isImageDocument } from './eaDocumentPreview';
import EaDialogHeader from './EaDialogHeader';
import DocumentDropZone from '../components/DocumentDropZone';
import {selectedFileRejection, uploadFilesSequentially, useFileSelectionGuard} from '../../../logic/useDocumentDrop';
import {EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES} from '../../../logic/eaUpload';
import {
    assignEaDocumentsToGroup,
    classifyEaIntakeFile,
    createEaCorrectionDocument,
    createEaDocumentPositions,
    deleteEaDocument,
    deleteEaDocumentPosition,
    eaDocumentDownloadUrl,
    eaDocumentPreviewUrl,
    eaDocumentSignedDownloadUrl,
    EUR_MONTHS,
    importEaEntries,
    ocrEaDocument,
    prepareEaClosing,
    revalidateEa,
    setEaDocumentGroup,
    uploadEaDocument,
    uploadSignedEaDocument,
    useEaAssetGroups,
    useEaAssets,
    useEaDocuments,
    type EaAsset,
    type EaAssetGroup,
    type EaDocument,
    type EaDocumentPosition,
    type EaCorrectionKind,
    type EaCorrectionPayload,
    type EaImportResult,
    type EaOcrAnalysis,
} from '../../../logic/useEa';

interface Props {
    year: number;
    month: number;
    /** #264: month/year-scoped list filtered from the loaded year data. */
    visibleDocuments?: EaDocument[];
    /** #264: scope suffix for the header, e.g. "September 2026". */
    scopeLabel?: string;
    /** #264: checked state of the "Ganzes Jahr" switch (URL: `zeitraum=jahr`). */
    isYearScope?: boolean;
    /** #264: called with the new scope when the switch is operated. */
    onScopeChange?: (isYear: boolean) => void;
}

const formatSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
    return `${Math.round(bytes / (1024 * 1024))} MB`;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** The two German strings of a 422 response; kept separate from generic network failures. */
interface ServerFailure {
    error: string;
    action: string;
}

/** Reads `{error, action}` from the thrown `ApiError.info` without narrowing to `any`. */
const readServerFailure = (cause: unknown): ServerFailure | null => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (!isRecord(info)) return null;
    const {error, action} = info;
    if (typeof error !== 'string' || typeof action !== 'string') return null;
    return {error, action};
};

const hasSignedVersion = (document: EaDocument): boolean =>
    typeof document.signed_sha256 === 'string' && document.signed_sha256.length > 0;

// #458: ein gebuchtes Mitgliedsjahr oder ein gebuchtes Gruppenjahr sperrt
// jede Mutation (`eaAssetHasBookedYear`/`eaGroupHasBookedYear`), also werden
// solche Gruppen/Güter hier gar nicht erst als wählbar angeboten.

/** Beträge kommen als ganze Cent an; die Anzeige rechnet nur für die Ausgabe. */
const cents = (value: number): string => formatEuro(value / 100);

interface SignedCellProps {
    document: EaDocument;
    uploaded: EaDocument | undefined;
}

interface SignedUploadCardProps {
    document: EaDocument;
    failure: ServerFailure | undefined;
    busy: boolean;
    onUpload: (id: number, file: File) => void;
}

function SignedCell({document, uploaded}: SignedCellProps) {
    const current = uploaded ?? document;
    const receiptNo = current.receipt_no;
    const signedOn = current.signed_at === null ? '' : formatLocaleDate(new Date(current.signed_at));
    const documentLabel = receiptNo !== null && receiptNo !== '' ? receiptNo : current.original_name;

    if (hasSignedVersion(current)) {
        return (
            <div className="flex flex-col gap-1">
                <a className="btn btn-ghost btn-xs min-h-11 md:min-h-0" href={eaDocumentSignedDownloadUrl(document.id)}
                   aria-label={t`Signiertes PDF herunterladen`}>
                    <span className="iconify mdi--open-in-new" aria-hidden="true"/>
                    <Trans>Signiertes PDF herunterladen</Trans>
                </a>
                {/* #282: the content check is visible, not only a colour icon. */}
                <span className="text-xs font-semibold" data-testid={`ea-signed-content-check-${document.id}`}>
                    <Trans>Inhaltsprüfung erfolgreich: Die signierte Fassung entspricht dem aus dem Portal heruntergeladenen Original.</Trans>
                </span>
                <span className="text-xs opacity-70">
                    <Trans>Beleg {documentLabel}</Trans>
                </span>
                {signedOn !== '' && (
                    <span className="text-xs opacity-70">
                        <Trans>Geprüft am {signedOn}</Trans>
                    </span>
                )}
                <span className="text-xs opacity-70">
                    <Trans>Keine qualifizierte elektronische Signatur; gerenderter Inhalt und Vertrauenskette werden nicht geprüft.</Trans>
                </span>
            </div>
        );
    }

    if (document.status !== 'unsigned') {
        // #275: only a correction PDF has a signature step; a receipt that was
        // merely uploaded is not "unchecked".
        return <span className="text-xs opacity-70"><Trans>nicht erforderlich</Trans></span>;
    }

    return <span className="text-xs opacity-70"><Trans>Signierte Fassung fehlt</Trans></span>;
}

function SignedUploadCard({document, failure, busy, onUpload}: SignedUploadCardProps) {
    if (document.status !== 'unsigned' || hasSignedVersion(document)) return null;

    const signedInputId = `ea-signed-upload-${document.id}`;
    const documentLabel = document.receipt_no !== null && document.receipt_no !== ''
        ? document.receipt_no
        : document.original_name;

    return (
        <section
            className="rounded-box border border-base-300 bg-base-200 p-4"
            data-testid={`ea-signed-upload-card-${document.id}`}
            aria-labelledby={`ea-signed-upload-heading-${document.id}`}
        >
            <h4 id={`ea-signed-upload-heading-${document.id}`} className="font-semibold">
                <Trans>Signiertes PDF für Beleg {documentLabel}</Trans>
            </h4>
            <div className="form-control mt-2">
                <input
                    id={signedInputId}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="peer sr-only"
                    aria-label={t`Signiertes PDF hochladen für ${documentLabel}`}
                    onChange={(event) => {
                        const chosen = event.target.files?.[0];
                        event.target.value = '';
                        if (chosen) onUpload(document.id, chosen);
                    }}
                    disabled={busy}
                    required
                />
                <label htmlFor={signedInputId}
                       className="btn btn-outline btn-xs min-h-11 cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                    <Trans>Signiertes PDF auswählen</Trans>
                </label>
                <DocumentDropZone
                    testId={`ea-signed-upload-dropzone-${document.id}`}
                    accept={PDF_ACCEPT}
                    maxBytes={EA_DOCUMENT_MAX_BYTES}
                    disabled={busy}
                    onFile={(file) => onUpload(document.id, file)}
                    rejectMessage={t`Bitte laden Sie eine PDF-Datei hoch.`}
                    hint={<Trans>PDF, max. 10 MB, exakt die heruntergeladene Datei.</Trans>}
                    className="mt-2 w-56 max-w-full"
                />
                {/* #279: the rules are visible before the first upload attempt. */}
                <span className="text-xs opacity-70 mt-1">
                    <Trans>PDF, max. 10 MB, exakt die heruntergeladene Datei. Die Signatur ist eine inkrementelle Änderung – den Marker nicht entfernen.</Trans>
                </span>
                {busy && (
                    <span className="text-xs opacity-70"><Trans>Inhaltsprüfung läuft …</Trans></span>
                )}
                {failure && (
                    <div className="alert alert-error mt-2" role="alert">
                        <span>{failure.error}</span>
                        <span>{failure.action}</span>
                    </div>
                )}
            </div>
        </section>
    );
}

/** #59: the API accepts 0–100 in 5-% steps, just like the group editor. #235: numeric ascending is a factual order. */
const BUSINESS_SHARES = Array.from({length: 21}, (_, index) => index * 5);

/** #297/#399-R3: drop rules mirror the native pickers and the backend `mimes` rules. */
const PDF_ACCEPT = ['application/pdf', '.pdf'];
const CSV_ACCEPT = ['text/csv', '.csv'];
const CSV_MAX_BYTES = 2 * 1024 * 1024;

/**
 * A 422 carries the server's German reason on `error`; keep it if present.
 * BV-03/BV-15: a Laravel validation answer instead carries its German field
 * messages in `info.errors` — surface them (like `readIntakeError`) instead
 * of diluting the rejection to the generic fallback.
 */
const readServerError = (cause: unknown, fallback: string): string => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && isRecord(info.errors)) {
        const messages = Object.values(info.errors)
            .flatMap((value) => (Array.isArray(value) ? value : typeof value === 'string' ? [value] : []))
            .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
        if (messages.length > 0) return messages.join(' ');
    }
    return fallback;
};

/** Sum of the position amounts that already form a valid whole-cent value. */
const positionSumCents = (positions: {amountCents: string}[]): number =>
    positions.reduce((sum, position) => {
        const amount = parseGermanEuroCents(position.amountCents);
        return amount !== null && amount > 0 ? sum + amount : sum;
    }, 0);

/**
 * #260: a receipt without its own total often still has a known amount — the
 * booking that points at it (`linked_total_cents`). Without either, the row
 * says "nicht zugeordnet" instead of the misleading "verteilt 0,00 € · offen —".
 * The split cap stays the persisted total, so this is display only.
 */
const allocationView = (document: EaDocument): {
    totalCents: number | null;
    fromBooking: boolean;
    allocatedCents: number;
    remainingCents: number | null;
} => {
    const linked = document.linked_total_cents ?? 0;
    const totalCents = document.total_cents !== null
        ? document.total_cents
        : linked !== 0 ? linked : null;

    return {
        totalCents,
        fromBooking: document.total_cents === null && totalCents !== null,
        allocatedCents: document.allocated_cents,
        remainingCents: totalCents === null ? null : totalCents - document.allocated_cents,
    };
};

const isValidShareText = (value: string): boolean => {
    const share = Number(value);
    return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
};

/** #397: editable group-name suggestion from the printed receipt + period. */
const suggestedGroupName = (doc: EaDocument): string => {
    const base = doc.receipt_no !== null && doc.receipt_no.trim() !== ''
        ? doc.receipt_no.trim()
        : doc.original_name.replace(/\.[^.]+$/, '');
    const month = doc.month === null ? 1 : doc.month;
    return `${base} ${doc.year}-${String(month).padStart(2, '0')}`;
};

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createSplitSchema = (storedTotalCents: number | null) => z.object({
    totalCents: z.string().refine((value) => {
        if (value.trim() === '') return true;
        const amount = parseGermanEuroCents(value);
        return amount !== null && amount >= 0;
    }, t`Belegbetrag bitte als gültigen Eurobetrag angeben`),
    // #397: the atomic new group for all position assets (name is a suggestion).
    createGroup: z.boolean(),
    groupName: z.string(),
    groupShare: z.string(),
    positions: z.array(z.object({
        // #397: '' = create a new asset; otherwise the id of an existing asset
        // that receives this partial amount (its cost stays unchanged).
        assetId: z.string(),
        name: z.string(),
        amountCents: z.string().refine((value) => {
            const amount = parseGermanEuroCents(value);
            return amount !== null && amount > 0;
        }, t`Betrag bitte als gültigen Eurobetrag angeben`),
        businessShare: z.string(),
        usefulLifeYears: z.string(),
        label: z.string(),
    })).min(1, t`Mindestens eine Position angeben`),
}).superRefine((values, context) => {
    // #397: new-asset fields are only required for a new asset; an existing
    // asset position carries just the (positive, whole-cent) partial amount.
    const seenAssetIds = new Set<string>();
    values.positions.forEach((position, index) => {
        if (position.assetId.trim() === '') {
            if (position.name.trim() === '') {
                context.addIssue({code: z.ZodIssueCode.custom, path: ['positions', index, 'name'], message: t`Bitte einen Namen angeben`});
            }
            if (!isValidShareText(position.businessShare)) {
                context.addIssue({code: z.ZodIssueCode.custom, path: ['positions', index, 'businessShare'], message: t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`});
            }
            const years = Number(position.usefulLifeYears);
            if (position.usefulLifeYears.trim() === '' || !Number.isInteger(years) || years < 1 || years > 50) {
                context.addIssue({code: z.ZodIssueCode.custom, path: ['positions', index, 'usefulLifeYears'], message: t`Nutzungsdauer in ganzen Jahren von 1 bis 50 angeben`});
            }
            return;
        }
        const assetId = Number(position.assetId);
        if (!Number.isInteger(assetId) || assetId < 1) {
            context.addIssue({code: z.ZodIssueCode.custom, path: ['positions', index, 'assetId'], message: t`Bitte ein bestehendes Anlagegut auswählen oder ein neues anlegen`});
        }
        if (seenAssetIds.has(position.assetId)) {
            context.addIssue({code: z.ZodIssueCode.custom, path: ['positions', index, 'assetId'], message: t`Ein bestehendes Anlagegut kann je Beleg nur eine Position haben`});
        }
        seenAssetIds.add(position.assetId);
    });

    if (values.createGroup) {
        if (values.groupName.trim() === '') {
            context.addIssue({code: z.ZodIssueCode.custom, path: ['groupName'], message: t`Bitte einen Gruppennamen angeben`});
        }
        if (!isValidShareText(values.groupShare)) {
            context.addIssue({code: z.ZodIssueCode.custom, path: ['groupShare'], message: t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`});
        }
    }

    // #59/D-90: the server refuses an over-allocation with 422; the form checks
    // the same boundary live so an invalid split never leaves the dialog. A
    // typed total wins, exactly like `EaDocumentPositionService::createPositions`.
    const typed = values.totalCents.trim() === '' ? null : parseGermanEuroCents(values.totalCents);
    const total = typed !== null && typed >= 0 ? typed : storedTotalCents;
    if (total === null) return;
    if (positionSumCents(values.positions) > total) {
        context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['totalCents'],
            message: t`Die Positionen überschreiten den Belegbetrag`,
        });
    }
});

type SplitFormValues = z.infer<ReturnType<typeof createSplitSchema>>;

// D-106: without both fields a document can never cover a booking, so the
// upload form treats them as mandatory instead of sending an unassigned file.
const createUploadSchema = () => z.object({
    receiptNo: z.string().trim().min(1, t`Bitte eine Belegnummer angeben`),
});

type UploadFormValues = z.infer<ReturnType<typeof createUploadSchema>>;

/** BV-02/owner decision 2026-12-10: one visible outcome per uploaded file. */
interface DocumentUploadResult {
    fileName: string;
    monthLabel: string;
    ok: boolean;
    error: string | null;
    hiddenByScope: boolean;
    scopeText: string;
    /** #403: Name einer ähnlichen vorhandenen Datei aus classify (nur Hinweis; der Upload bleibt Standard). */
    similarName: string | null;
}

const emptySplitPosition = () => ({assetId: '', name: '', amountCents: '', businessShare: '100', usefulLifeYears: '', label: ''});

const emptySplitForm = (doc: EaDocument) => ({
    totalCents: '',
    createGroup: false,
    groupName: suggestedGroupName(doc),
    groupShare: '100',
    positions: [emptySplitPosition()],
});

/**
 * #259: a receipt belongs to a group transitively through its split assets —
 * the document itself carries no group id. The group payload exposes the derived
 * `document_ids` (older payloads the enriched `documents`), so that is the only
 * truthful source for the "Gruppe lösen" state.
 */
const groupIdForDocument = (documentId: number, groups: EaAssetGroup[]): number | null =>
    groups.find((group) => group.document_ids?.includes(documentId) === true
        || group.documents?.some((entry) => entry.id === documentId) === true)?.id ?? null;

interface DocumentPositionsProps {
    doc: EaDocument;
    groups: EaAssetGroup[];
    /** #397: existing assets a partial amount can be booked onto. */
    assets: EaAsset[];
}

/**
 * #59/#102: the split/merge editor. The overview only shows the compact split
 * state; the full form lives behind the row's action in its own dialog, so a
 * receipt row stays one line high. #397: one dialog, all positions, one save —
 * each position creates a new asset or picks an existing one, optionally all
 * of them as a new group (atomic server-side).
 */
function DocumentPositions({doc, groups, assets}: DocumentPositionsProps) {
    // A11y: die Gebucht-Hinweise stehen außerhalb der Labels und werden
    // von ihren Selects per aria-describedby referenziert.
    const positionBookedHintId = useId();
    const groupBookedHintId = useId();
    const [message, setMessage] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    // BV-05: removing a position is destructive for the split (the generated
    // asset itself stays) — it needs an explicit confirmation first.
    const [removeTarget, setRemoveTarget] = useState<EaDocumentPosition | null>(null);
    const [groupSelection, setGroupSelection] = useState('');
    // A successful write is shown immediately; the refetch lags behind it.
    // The pending write is bound to the `groups` reference it was written
    // against: as soon as a fresh payload arrives the loaded data is the truth
    // again, so an out-of-band change (another tab, another operator) cannot
    // leave the button enabled against stale state.
    const [pendingWrite, setPendingWrite] = useState<{
        groupId: number | null;
        groups: EaAssetGroup[];
    } | undefined>(undefined);
    const currentGroupId = pendingWrite !== undefined && pendingWrite.groups === groups
        ? pendingWrite.groupId
        : groupIdForDocument(doc.id, groups);
    const hasGroup = currentGroupId !== null;
    const {
        control,
        register,
        handleSubmit,
        reset,
        formState: {errors, isValid, touchedFields, isSubmitted},
    } = useForm<SplitFormValues>({
        resolver: zodResolver(createSplitSchema(doc.total_cents)),
        defaultValues: emptySplitForm(doc),
        mode: 'onTouched',
    });
    const {fields, append, remove} = useFieldArray({control, name: 'positions'});

    // #99: inline errors only after the field was left or a submit was tried.
    const showError = (touched: boolean | undefined): boolean => touched === true || isSubmitted;

    // #123: the live Σ-position check mirrors the server's cap (typed total
    // first, then the stored receipt total) while the user is still typing.
    const watchedPositions = useWatch({control, name: 'positions'}) ?? [];
    const watchedTotal = useWatch({control, name: 'totalCents'}) ?? '';
    const typedTotal = watchedTotal.trim() === '' ? null : parseGermanEuroCents(watchedTotal);
    const capCents = typedTotal !== null && typedTotal >= 0
        ? typedTotal
        : doc.total_cents;
    const overAllocated = capCents !== null && positionSumCents(watchedPositions) > capCents;
    // #397: the live remainder is shown before saving — a partial allocation
    // (sum < total) is visible, never silently stored as if complete.
    const liveAllocatedCents = positionSumCents(watchedPositions);
    const liveRemainingCents = capCents !== null && !overAllocated && liveAllocatedCents > 0
        ? capCents - liveAllocatedCents
        : null;
    const liveRemainingLabel = liveRemainingCents === null ? '' : cents(liveRemainingCents);
    const watchedCreateGroup = useWatch({control, name: 'createGroup'}) ?? false;

    // #235: sorted render copy; the group list elsewhere keeps its API order.
    const sortedGroups = sortGerman(groups, (group) => group.name);
    const sortedAssets = sortGerman(assets, (asset) => asset.name);
    // BV-06: the dialog offers assign/detach, so it must also show which
    // group the document currently belongs to (or that it has none).
    const currentGroup = currentGroupId === null
        ? null
        : sortedGroups.find((group) => group.id === currentGroupId) ?? null;
    const alreadySplit = doc.positions.length > 0;
    const allocation = allocationView(doc);
    const total = allocation.totalCents === null ? '—' : cents(allocation.totalCents);
    const totalLabel = allocation.fromBooking ? `${total} (aus Buchung)` : total;
    const allocated = cents(allocation.allocatedCents);
    const remaining = allocation.remainingCents === null ? '—' : cents(allocation.remainingCents);

    const onSplit = async (values: SplitFormValues) => {
        if (busy) return;
        setBusy(true);
        setMessage(null);
        try {
            await createEaDocumentPositions(doc.id, {
                total_cents: parseGermanEuroCents(values.totalCents),
                // #397: atomic new group only when asked for — the plain split
                // payload stays exactly as before.
                ...(values.createGroup
                    ? {group_name: values.groupName.trim(), group_business_share: Number(values.groupShare)}
                    : {}),
                positions: values.positions.map((position) => {
                    const label = position.label.trim() === '' ? null : position.label.trim();
                    // The schema has already rejected everything but a positive
                    // whole-cent amount; the fallback only narrows `null` for TS.
                    const amountCents = parseGermanEuroCents(position.amountCents) ?? 0;
                    if (position.assetId.trim() !== '') {
                        // Existing asset: partial amount on the master (D-85);
                        // its confirmed acquisition cost is not touched.
                        return {asset_id: Number(position.assetId), amount_cents: amountCents, label};
                    }
                    return {
                        name: position.name.trim(),
                        amount_cents: amountCents,
                        business_share: Number(position.businessShare),
                        useful_life_years: Number(position.usefulLifeYears),
                        label,
                        method: 'linear' as const,
                    };
                }),
            });
            reset(emptySplitForm(doc));
            const count = values.positions.length;
            const createdGroupName = values.groupName.trim();
            setMessage(values.createGroup
                ? t`Der Beleg wurde in ${count} Positionen aufgeteilt und als Gruppe „${createdGroupName}“ angelegt.`
                : t`Der Beleg wurde in ${count} Positionen aufgeteilt.`);
        } catch (cause) {
            setMessage(readServerError(
                cause,
                t`Der Beleg konnte nicht aufgeteilt werden. Prüfen Sie die Beträge und versuchen Sie es erneut.`,
            ));
        } finally {
            setBusy(false);
        }
    };

    const onRemove = async (position: EaDocumentPosition) => {
        if (busy) return;
        setBusy(true);
        setMessage(null);
        try {
            await deleteEaDocumentPosition(position.id);
            const name = position.asset_name;
            setRemoveTarget(null);
            // BV-05: only the split link goes — the asset (and its AfA plan)
            // remains, and the success message must say so.
            setMessage(t`Die Position ${name} wurde vom Beleg entfernt. Das Anlagegut ${name} bleibt bestehen.`);
        } catch {
            setMessage(t`Die Position konnte nicht entfernt werden.`);
        } finally {
            setBusy(false);
        }
    };

    const onAssign = async () => {
        if (groupSelection === '') return;
        setBusy(true);
        setMessage(null);
        try {
            await setEaDocumentGroup(doc.id, Number(groupSelection));
            setPendingWrite({groupId: Number(groupSelection), groups});
            setGroupSelection('');
            setMessage(t`Der Beleg wurde der Gruppe zugeordnet.`);
        } catch {
            setMessage(t`Der Beleg konnte nicht zugeordnet werden.`);
        } finally {
            setBusy(false);
        }
    };

    const removeTargetName = removeTarget?.label ?? removeTarget?.asset_name ?? '';
    const removeTargetAssetName = removeTarget?.asset_name ?? '';
    const currentGroupName = currentGroup?.name ?? '';

    const onDetach = async () => {
        // #259: without a group there is nothing to change — no PUT, no message.
        if (!hasGroup) return;
        setBusy(true);
        setMessage(null);
        try {
            await setEaDocumentGroup(doc.id, null);
            setPendingWrite({groupId: null, groups});
            setMessage(t`Der Beleg wurde aus der Gruppe gelöst.`);
        } catch {
            setMessage(t`Der Beleg konnte nicht gelöst werden.`);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-2" data-testid={`ea-document-positions-${doc.id}`}>
            <h4 className="font-medium"><Trans>Positionen</Trans></h4>
            <p className="text-sm opacity-70">
                <Trans>Belegbetrag: {totalLabel} · verteilt: {allocated} · offen: {remaining}</Trans>
            </p>
            {doc.positions.length === 0 ? (
                <p className="text-sm opacity-70"><Trans>Noch keine Positionen erfasst.</Trans></p>
            ) : (
                <ul className="text-sm" data-testid={`ea-document-position-list-${doc.id}`}>
                    {doc.positions.map((position) => (
                        <li key={position.id} className="flex flex-wrap items-center justify-between gap-2">
                            <span>{position.label ?? position.asset_name}</span>
                            <span className="flex flex-wrap items-center gap-2">
                                <span>{position.amount_cents === null ? '—' : cents(position.amount_cents)}</span>
                                <button type="button" className="btn btn-ghost btn-xs" disabled={busy}
                                    onClick={() => {
                                        setMessage(null);
                                        setRemoveTarget(position);
                                    }}>
                                    <Trans>Position entfernen</Trans>
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            {/* BV-05: no one-click removal — the confirmation names the
                position and states that the asset itself remains. */}
            {removeTarget !== null && (
                <div className="alert alert-warning text-sm" role="alertdialog"
                     aria-label={t`Position entfernen bestätigen`}
                     data-testid="ea-document-position-remove-confirmation">
                    <span>
                        <Trans>Position „{removeTargetName}“ vom Beleg entfernen? Das Anlagegut „{removeTargetAssetName}“ bleibt bestehen — nur die Aufteilung dieses Belegs wird gelöst.</Trans>
                    </span>
                    <div className="form-actions">
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy}
                            onClick={() => setRemoveTarget(null)}>
                            <Trans>Abbrechen</Trans>
                        </button>
                        <button type="button" className="btn btn-error btn-sm" disabled={busy}
                            onClick={() => void onRemove(removeTarget)}>
                            <Trans>Endgültig entfernen</Trans>
                        </button>
                    </div>
                </div>
            )}

            {alreadySplit && (
                <p className="text-sm opacity-70">
                    <Trans>Dieser Beleg ist bereits aufgeteilt. Entfernen Sie zuerst die Positionen, um ihn erneut zu splitten.</Trans>
                </p>
            )}
            {/* #261/#397: neue Positionen erzeugen Anlagegüter — keine Position ohne AfA.
                Wer ein bestehendes Gut wählt, bucht nur einen Teilbetrag darauf. */}
            <p className="text-sm opacity-70" data-testid="ea-document-asset-split-hint">
                <Trans>Neue Positionen werden eigene Anlagegüter mit eigener Nutzungsdauer. Für ein bestehendes Gut wählen Sie es je Position aus — sein Anschaffungswert bleibt unverändert.</Trans>
            </p>
            {/*
             * `noValidate`: zod decides, and every rejection is rendered inline
             * below its field. The native bubbles would block the submit event
             * before React sees it — a silent no-op for the user and for tests.
             * The `required` attributes stay: they drive the label star.
             */}
            <form onSubmit={handleSubmit(onSplit)} noValidate className="grid grid-cols-1 gap-4">
                <fieldset disabled={alreadySplit || busy} className="space-y-2">
                    <label className="form-control">
                        <span className="label-text"><Trans>Belegbetrag (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered input-sm"
                            {...register('totalCents')}/>
                        {!overAllocated && errors.totalCents && showError(touchedFields.totalCents) && (
                            <span className="text-error-strong text-xs mt-1">{errors.totalCents.message}</span>
                        )}
                    </label>
                    {fields.map((field, index) => {
                        const isExistingAsset = (watchedPositions[index]?.assetId ?? '').trim() !== '';
                        return (
                        <div key={field.id} className="rounded-box border border-base-300 p-2 space-y-2"
                            data-testid={`ea-document-position-${index}`}>
                            {/* #397: per position choose a new asset or an existing one. */}
                            <label className="form-control">
                                <span className="label-text"><Trans>Bestehendes Anlagegut</Trans></span>
                                <select className="select select-bordered select-sm"
                                    aria-describedby={sortedAssets.some(eaAssetHasBookedYear)
                                        ? `${positionBookedHintId}-${index}` : undefined}
                                    {...register(`positions.${index}.assetId`)}>
                                    <option value=""><Trans>Neues Anlagegut anlegen</Trans></option>
                                    {sortedAssets.map((asset) => {
                                        const booked = eaAssetHasBookedYear(asset);
                                        return (
                                            <option key={asset.id} value={asset.id} disabled={booked}>
                                                {asset.name} · {cents(asset.cost_cents)}
                                                {booked && <> (<Trans>gebucht</Trans>)</>}
                                            </option>
                                        );
                                    })}
                                </select>
                                {errors.positions?.[index]?.assetId && showError(touchedFields.positions?.[index]?.assetId) && (
                                    <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.assetId?.message}</span>
                                )}
                            </label>
                            {sortedAssets.some(eaAssetHasBookedYear) && (
                                <p id={`${positionBookedHintId}-${index}`} className="text-xs opacity-70"
                                   data-testid={`ea-document-position-${index}-booked-hint`}>
                                    <Trans>Gebuchte Anlagegüter sind mit „gebucht“ markiert und nicht auswählbar.</Trans>
                                </p>
                            )}
                            {isExistingAsset && (
                                <p className="text-xs opacity-70" data-testid={`ea-document-position-${index}-existing-hint`}>
                                    <Trans>Der Anschaffungswert des bestehenden Guts bleibt unverändert — dieser Betrag ist nur der Teilbetrag des Belegs.</Trans>
                                </p>
                            )}
                            {!isExistingAsset && (
                                <>
                                    <label className="form-control">
                                        <span className="label-text"><Trans>Name</Trans></span>
                                        <input type="text" className="input input-bordered input-sm" required
                                            {...register(`positions.${index}.name`)}/>
                                        {errors.positions?.[index]?.name && showError(touchedFields.positions?.[index]?.name) && (
                                            <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.name?.message}</span>
                                        )}
                                    </label>
                                    <label className="form-control">
                                        <span className="label-text"><Trans>Betriebsanteil</Trans></span>
                                        <select className="select select-bordered select-sm" required
                                            {...register(`positions.${index}.businessShare`)}>
                                            {BUSINESS_SHARES.map((share) => (
                                                <option key={share} value={share}>{share} %</option>
                                            ))}
                                        </select>
                                        {errors.positions?.[index]?.businessShare && showError(touchedFields.positions?.[index]?.businessShare) && (
                                            <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.businessShare?.message}</span>
                                        )}
                                    </label>
                                    <label className="form-control">
                                        <span className="label-text"><Trans>Nutzungsdauer in Jahren</Trans></span>
                                        <input type="number" className="input input-bordered input-sm" required
                                            min={1} max={50} {...register(`positions.${index}.usefulLifeYears`)}/>
                                        {errors.positions?.[index]?.usefulLifeYears && showError(touchedFields.positions?.[index]?.usefulLifeYears) && (
                                            <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.usefulLifeYears?.message}</span>
                                        )}
                                    </label>
                                </>
                            )}
                            <label className="form-control">
                                <span className="label-text"><Trans>Betrag (€)</Trans></span>
                                <input type="text" inputMode="decimal" className="input input-bordered input-sm" required
                                    {...register(`positions.${index}.amountCents`)}/>
                                {errors.positions?.[index]?.amountCents && showError(touchedFields.positions?.[index]?.amountCents) && (
                                    <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.amountCents?.message}</span>
                                )}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Bezeichnung</Trans></span>
                                <input type="text" className="input input-bordered input-sm"
                                    {...register(`positions.${index}.label`)}/>
                            </label>
                            <button type="button" className="btn btn-ghost btn-xs"
                                onClick={() => remove(index)}>
                                <Trans>Zeile entfernen</Trans>
                            </button>
                        </div>
                        );
                    })}
                    {overAllocated && (
                        <p className="text-error-strong text-sm" role="alert"
                           data-testid="ea-document-positions-overallocation">
                            <Trans>Die Positionen überschreiten den Belegbetrag</Trans>
                        </p>
                    )}
                    {/* #397: a partial allocation stays visible before saving. */}
                    {liveRemainingCents !== null && (
                        <p className="text-sm" role="status" data-testid="ea-document-positions-remainder">
                            {liveRemainingCents > 0
                                ? <Trans>Offen: {liveRemainingLabel} — Teilbetrag: Der Rest des Belegs bleibt unzugeordnet.</Trans>
                                : <Trans>Der Belegbetrag ist vollständig aufgeteilt.</Trans>}
                        </p>
                    )}
                    {/* #397: all positions as one new group, written atomically with the split. */}
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                        <input type="checkbox" className="checkbox checkbox-sm" {...register('createGroup')}/>
                        <Trans>Diese Güter als neue Gruppe zusammenfassen</Trans>
                    </label>
                    {watchedCreateGroup && (
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Gruppenname</Trans></span>
                                <input type="text" className="input input-bordered input-sm" required
                                    {...register('groupName')}/>
                                {errors.groupName && showError(touchedFields.groupName) && (
                                    <span className="text-error-strong text-xs mt-1">{errors.groupName.message}</span>
                                )}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Betriebsanteil der Gruppe</Trans></span>
                                <select className="select select-bordered select-sm" required
                                    {...register('groupShare')}>
                                    {BUSINESS_SHARES.map((share) => (
                                        <option key={share} value={share}>{share} %</option>
                                    ))}
                                </select>
                                {errors.groupShare && showError(touchedFields.groupShare) && (
                                    <span className="text-error-strong text-xs mt-1">{errors.groupShare.message}</span>
                                )}
                            </label>
                        </div>
                    )}
                    <div className="form-actions">
                        <button type="button" className="btn btn-outline btn-sm"
                            onClick={() => append(emptySplitPosition())}>
                            <Trans>Position hinzufügen</Trans>
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm" disabled={!isValid || busy}>
                            <Trans>Auf Anlagegüter aufteilen</Trans>
                        </button>
                    </div>
                </fieldset>
            </form>

            {/* BV-06: the current group is visible before any reassignment. */}
            <p className="text-sm" data-testid="ea-document-current-group">
                {currentGroup !== null
                    ? <Trans>Aktuelle Gruppe: {currentGroupName}</Trans>
                    : <Trans>Keine Gruppe zugeordnet.</Trans>}
            </p>
            <div className="form-actions">
                <label className="form-control">
                    <span className="label-text"><Trans>Beleg einer Gruppe zuordnen</Trans></span>
                    <select className="select select-bordered select-sm" value={groupSelection}
                        disabled={busy}
                        aria-describedby={sortedGroups.some((group) => eaGroupHasBookedYear(group, assets))
                            ? groupBookedHintId : undefined}
                        data-testid="ea-document-group-select"
                        onChange={(event) => setGroupSelection(event.target.value)}>
                        <option value=""><Trans>Gruppe wählen</Trans></option>
                        {sortedGroups.map((group) => {
                            const groupName = group.name;
                            const isCurrentGroup = group.id === currentGroupId;
                            const booked = eaGroupHasBookedYear(group, assets);
                            return (
                                <option key={group.id} value={group.id} disabled={booked}>
                                    {isCurrentGroup
                                        ? (booked
                                            ? <Trans>{groupName} (aktuell, gebucht)</Trans>
                                            : <Trans>{groupName} (aktuell)</Trans>)
                                        : (booked
                                            ? <Trans>{groupName} (gebucht)</Trans>
                                            : groupName)}
                                </option>
                            );
                        })}
                    </select>
                </label>
                {sortedGroups.some((group) => eaGroupHasBookedYear(group, assets)) && (
                    <span id={groupBookedHintId} className="w-full text-xs opacity-70" data-testid="ea-document-group-booked-hint">
                        <Trans>Gebuchte Gruppen sind mit „gebucht“ markiert und nicht auswählbar.</Trans>
                    </span>
                )}
                <button type="button" className="btn btn-outline btn-sm"
                    disabled={busy || groupSelection === '' || Number(groupSelection) === currentGroupId}
                    onClick={() => void onAssign()}>
                    <Trans>Zuordnen</Trans>
                </button>
                <button type="button" className="btn btn-ghost btn-sm"
                    disabled={busy || !hasGroup}
                    onClick={() => void onDetach()}>
                    <Trans>Gruppe lösen</Trans>
                </button>
            </div>

            {message && (
                <p className="alert alert-info mt-2" role="status" data-testid="ea-document-positions-status">{message}</p>
            )}
        </div>
    );
}

interface DocumentPositionsDialogProps {
    doc: EaDocument;
    groups: EaAssetGroup[];
    onClose: () => void;
}

/** #102: the split form behind a row action, not permanently in the overview. */
function DocumentPositionsDialog({doc, groups, onClose}: DocumentPositionsDialogProps) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    // #397: existing assets are only needed while this dialog is open.
    const assetsQuery = useEaAssets();
    const name = doc.original_name;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-document-positions-dialog"
                 className="max-h-90vh max-h-90dvh! w-full max-w-2xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId={titleId}
                    headingLevel="h3"
                    title={<Trans>Auf Anlagegüter aufteilen: {name}</Trans>}
                    onClose={onClose}
                />
                <DocumentPositions doc={doc} groups={groups} assets={assetsQuery.data?.assets ?? []}/>
            </div>
        </div>
    );
}

interface OcrAnalysisDialogProps {
    document: EaDocument;
    analysis: EaOcrAnalysis | null;
    busy: boolean;
    failure: string | null;
    onClose: () => void;
}

/**
 * #228: the row button's visible answer. The click opens this dialog at once;
 * loading, result and failure each have their own visible region, while the
 * compact analysis stays in the row for the list view.
 */
function OcrAnalysisDialog({document, analysis, busy, failure, onClose}: OcrAnalysisDialogProps) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const name = document.original_name;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-document-ocr-dialog"
                 className="flex max-h-dvh w-full max-w-2xl flex-col gap-3 overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId={titleId}
                    headingLevel="h3"
                    title={<Trans>OCR-Hinweise: {name}</Trans>}
                    onClose={onClose}
                />
                {busy && (
                    <p className="alert alert-info" role="status" data-testid="ea-document-ocr-loading">
                        <span className="loading loading-spinner loading-sm" aria-hidden="true"/>
                        <Trans>OCR-Analyse wird geladen …</Trans>
                    </p>
                )}
                {failure !== null && (
                    <div className="alert alert-error" role="alert" data-testid="ea-document-ocr-error">
                        <span>{failure}</span>
                    </div>
                )}
                {!busy && failure === null && analysis !== null && (
                    <div className="rounded-box border border-base-300 bg-base-200 p-4"
                         data-testid="ea-document-ocr-panel">
                        <p className="text-sm font-semibold" role="status">
                            <Trans>OCR-Analyse abgeschlossen.</Trans>
                        </p>
                        <OcrAnalysisCell analysis={analysis} documentId={document.id} showText/>
                    </div>
                )}
                {!busy && failure === null && analysis === null && (
                    <p className="text-sm opacity-70">
                        <Trans>Für diesen Beleg liegt keine OCR-Analyse vor.</Trans>
                    </p>
                )}
            </div>
        </div>
    );
}

interface DocumentDeleteDialogProps {
    document: EaDocument;
    failure: ServerFailure | null;
    busy: boolean;
    onClose: () => void;
    onConfirm: () => void;
}

/**
 * BV-07: the delete confirmation follows the file's own dialog pattern —
 * `useFocusTrap` with Escape, `EaDialogHeader` with its close button, and
 * focus restoration to the row's „Löschen" button on close. Destructive
 * dialogs must not let Tab leak into the background page.
 */
function DocumentDeleteDialog({document, failure, busy, onClose, onConfirm}: DocumentDeleteDialogProps) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const name = document.original_name;
    const linkedCount = document.linked_entry_ids.length;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-document-delete-dialog"
                 className="max-h-dvh w-full max-w-lg overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId={titleId}
                    headingLevel="h3"
                    title={<Trans>Beleg löschen?</Trans>}
                    onClose={onClose}
                    closeDisabled={busy}
                />
                <p className="mt-2">
                    <Trans>Sie löschen „{name}“ dauerhaft. Die Datei wird vom Server entfernt; das lässt sich nicht rückgängig machen.</Trans>
                </p>
                <p className="mt-2 text-sm">
                    {linkedCount === 0 ? (
                        <Trans>Dieser Beleg ist mit keiner Buchung verknüpft. Das Löschen entfernt nur die Datei.</Trans>
                    ) : (
                        <Trans>Dieser Beleg ist mit <Plural value={linkedCount} one="# Buchung" other="# Buchungen"/> verknüpft. Nach dem Löschen fehlt diesen Buchungen der Nachweis; Signatur und Monatsbericht des Monats können deshalb abgelehnt werden.</Trans>
                    )}
                </p>

                {failure && (
                    <div className="alert alert-error mt-4" role="alert">
                        <span>{failure.error}</span>
                        <span>{failure.action}</span>
                    </div>
                )}

                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-ghost btn-sm"
                        onClick={onClose} disabled={busy}>
                        <Trans>Abbrechen</Trans>
                    </button>
                    <button type="button" className="btn btn-error btn-sm"
                        onClick={onConfirm} disabled={busy}>
                        <Trans>Beleg löschen</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}

export default function EaDocumentsPanel({
    year, month, visibleDocuments, scopeLabel, isYearScope, onScopeChange,
}: Props) {
    const signedUploadSectionTitleId = useId();
    const documents = useEaDocuments(year);
    const groups = useEaAssetGroups();
    // #458: die Batch-Gruppenauswahl braucht dieselben Bestandsdaten wie der
    // Split-Dialog, um gebuchte Gruppen als nicht wählbar zu markieren.
    const assets = useEaAssets();
    /**
     * A background revalidation (or a failed one) must not blank the document
     * rows: their local editors and confirmations would unmount and the user
     * would lose what they just did. The last loaded list therefore stays on
     * screen until the refetch lands, with an error banner when it fails.
     * Adjusting the state during render (instead of in an effect) is React's
     * documented pattern for deriving state from the current render's data.
     */
    const [lastLoaded, setLastLoaded] = useState<{year: number; documents: EaDocument[]} | null>(null);
    const fetched = documents.data?.documents;
    if (fetched !== undefined
        && (lastLoaded === null || lastLoaded.year !== year || lastLoaded.documents !== fetched)) {
        setLastLoaded({year, documents: fetched});
    }
    const loadedItems = fetched !== undefined
        ? fetched
        : lastLoaded !== null && lastLoaded.year === year
            ? lastLoaded.documents
            : undefined;
    // Owner decision 2026-12-10: the documents form takes several files and
    // uploads them sequentially (one document per request stays the backend
    // contract); each file gets its own result entry below.
    const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
    // The month is a required field and follows the cockpit selection; a
    // changed cockpit month must not leave a stale value in the upload form.
    // BV-02: track the previous cockpit month instead of resetting whenever
    // the values differ — otherwise a month picked manually in the form
    // would snap straight back to the cockpit month and could never differ
    // from the visible scope (which the success hint below is about).
    const [uploadMonth, setUploadMonth] = useState(month);
    const [previousCockpitMonth, setPreviousCockpitMonth] = useState(month);
    if (month !== previousCockpitMonth) {
        setPreviousCockpitMonth(month);
        setUploadMonth(month);
    }
    const [isSaving, setIsSaving] = useState(false);
    const {
        register: registerUpload,
        handleSubmit: handleUploadSubmit,
        reset: resetUpload,
        formState: {errors: uploadErrors, isValid: uploadIsValid, touchedFields: uploadTouched, isSubmitted: uploadSubmitted},
    } = useForm<UploadFormValues>({
        resolver: zodResolver(createUploadSchema()),
        defaultValues: {receiptNo: ''},
        mode: 'onTouched',
    });
    const showUploadError = (field: keyof UploadFormValues): boolean =>
        uploadTouched[field] === true || uploadSubmitted;
    const [csvFile, setCsvFile] = useState<File | null>(null);
    const [isImporting, setIsImporting] = useState(false);
    const [csvMessage, setCsvMessage] = useState<string | null>(null);
    const [csvError, setCsvError] = useState<string | null>(null);
    const [csvResult, setCsvResult] = useState<EaImportResult | null>(null);
    // #399/R7: picker and drop share the one guard — the form picker gets the
    // accept/size check it lacked; rejections stay inline next to the field.
    // (Selection rejections render per file in `rejectedDocumentFiles` below.)
    // BV-02: a saved document answers with its name and month; when the
    // upload month differs from the visible month scope the row is filtered
    // out, so the per-file success entry must say so instead of looking lost.
    const [uploadResults, setUploadResults] = useState<DocumentUploadResult[]>([]);
    // Files the picker/drop guard refused at selection time (name + reason).
    const [rejectedDocumentFiles, setRejectedDocumentFiles] = useState<{fileName: string; message: string}[]>([]);
    // BV-01: the CSV import stays single-file — files beyond the first in a
    // multi-drop are named inline instead of being discarded silently.
    const [ignoredCsvNames, setIgnoredCsvNames] = useState<string[]>([]);
    const {selectFiles: selectDocumentFiles} = useFileSelectionGuard({
        accept: EA_DOCUMENT_ACCEPT,
        maxBytes: EA_DOCUMENT_MAX_BYTES,
        rejectMessage: t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`,
        notify: false,
        onFile: (chosen) => {
            setSelectedFiles([chosen]);
            setUploadResults([]);
            setRejectedDocumentFiles([]);
        },
        onFiles: (chosen) => {
            setSelectedFiles(chosen);
            setUploadResults([]);
        },
        onRejectedFiles: (rejected) => {
            setRejectedDocumentFiles(rejected.map(({file, message}) => ({fileName: file.name, message})));
        },
    });
    const {selectFile: selectCsvFile} = useFileSelectionGuard({
        accept: CSV_ACCEPT,
        maxBytes: CSV_MAX_BYTES,
        rejectMessage: t`Bitte laden Sie eine CSV-Datei hoch.`,
        notify: false,
        onFile: (chosen) => {
            setCsvFile(chosen);
            setCsvMessage(null);
            setIgnoredCsvNames([]);
        },
        onReject: setCsvError,
    });
    const [correctionKind, setCorrectionKind] = useState<EaCorrectionKind>('monthly');
    // #235: correction PDFs are ordered by their rendered German label, not by kind code.
    const correctionKinds = sortGerman([
        {value: 'monthly', label: t`Monatsbericht`},
        {value: 'interne_ausgabe', label: t`Interne Ausgabe`},
        {value: 'assets', label: t`Anlagenverzeichnis`},
        {value: 'annual', label: t`Jahresbericht`},
        {value: 'berichtigung', label: t`Berichtigung`},
    ], (option) => option.label);
    const [correctionMonth, setCorrectionMonth] = useState(month);
    // #430: the correction month follows the cockpit selection exactly like
    // the upload month above (BV-02). Without the sync the field kept the month
    // read at mount, while #430 resolves the cockpit month only after
    // `closed_months` has loaded — a correction PDF then landed in a month the
    // visible Belege list filters out (CI 48601226862: the created row never
    // appeared, so its signed-upload cell could not be reached).
    const [previousCorrectionCockpitMonth, setPreviousCorrectionCockpitMonth] = useState(month);
    if (month !== previousCorrectionCockpitMonth) {
        setPreviousCorrectionCockpitMonth(month);
        setCorrectionMonth(month);
    }
    // #223: Jahresdokumente have no month; the disabled field says why.
    const correctionMonthUnavailable = correctionKind === 'assets' || correctionKind === 'annual';
    // #451: die Berichtigung setzt eine signierte Monats-PDF und Änderungen
    // seit der Signatur voraus — dieselben Bedingungen, die der Endpunkt beim
    // Schreiben ablehnt. Die Dokumentenliste liefert die Bereitschaft je
    // Monat; fehlt sie (noch), bleibt der Knopf gesperrt statt zu raten.
    const berichtigungReadiness = documents.data?.berichtigung_readiness
        ?.find((entry) => entry.month === correctionMonth);
    let berichtigungBlockedReason: string | null = null;
    if (correctionKind === 'berichtigung' && berichtigungReadiness?.allowed !== true) {
        const monthName = EUR_MONTHS[correctionMonth - 1] ?? String(correctionMonth);
        if (berichtigungReadiness === undefined) {
            berichtigungBlockedReason = t`Die Voraussetzungen der Berichtigung werden noch geladen …`;
        } else if (!berichtigungReadiness.signed_pdf) {
            berichtigungBlockedReason = t`Für ${monthName} ${year} fehlt die signierte Fassung des Monatsberichts. Erzeugen und signieren Sie zuerst den Monatsbericht.`;
        } else {
            berichtigungBlockedReason = t`Seit der Signatur des Monatsberichts gibt es keine Änderungen an Buchungen von ${monthName} ${year}. Es wird kein Berichtigungs-PDF erzeugt.`;
        }
    }
    const [isCreatingCorrection, setIsCreatingCorrection] = useState(false);
    const [correctionDocId, setCorrectionDocId] = useState<number | null>(null);
    const [correctionError, setCorrectionError] = useState<string | null>(null);
    const [signedErrors, setSignedErrors] = useState<Record<number, ServerFailure>>({});
    const [signedDocs, setSignedDocs] = useState<Record<number, EaDocument>>({});
    const [signedBusyId, setSignedBusyId] = useState<number | null>(null);
    const [ocrAnalyses, setOcrAnalyses] = useState<Record<number, EaOcrAnalysis>>({});
    const [ocrBusyId, setOcrBusyId] = useState<number | null>(null);
    // #228: the click opens the dialog before the request starts, so even a
    // slow or failing OCR is a visible reaction.
    const [ocrTargetId, setOcrTargetId] = useState<number | null>(null);
    const [ocrFailure, setOcrFailure] = useState<{id: number; message: string} | null>(null);
    const [deleteTarget, setDeleteTarget] = useState<EaDocument | null>(null);
    const [deleteFailure, setDeleteFailure] = useState<ServerFailure | null>(null);
    const [isDeleting, setIsDeleting] = useState(false);
    const [previewTargetId, setPreviewTargetId] = useState<number | null>(null);
    const [positionsTargetId, setPositionsTargetId] = useState<number | null>(null);
    // #397 (n→n): receipts selected for one atomic group assignment.
    const [batchDocumentIds, setBatchDocumentIds] = useState<number[]>([]);
    const [batchGroupSelection, setBatchGroupSelection] = useState('');
    const [batchGroupName, setBatchGroupName] = useState('');
    const [batchGroupShare, setBatchGroupShare] = useState('100');
    const [batchBusy, setBatchBusy] = useState(false);
    const [batchMessage, setBatchMessage] = useState<{text: string; error: boolean} | null>(null);
    // BV-10: rein anzeigende Textsuche über der bereits geladenen Liste —
    // sie filtert nur die Anzeige (Dateiname, Belegnummer, Status).
    const [documentSearch, setDocumentSearch] = useState('');
    const fileInputId = useId();
    const csvInputId = useId();
    const correctionMonthReasonId = useId();
    const berichtigungReasonId = useId();
    const batchGroupBookedHintId = useId();
    const batchGroupAssetsHintId = useId();
    const csvTargetPeriod = `${EUR_MONTHS[month - 1]} ${year}`;
    const csvDuplicateOverflow = csvResult ? Math.max(csvResult.duplicate_rows.length - 20, 0) : 0;
    const csvErrorOverflow = csvResult ? Math.max(csvResult.errors.length - 20, 0) : 0;

    const submit = async (values: UploadFormValues) => {
        if (selectedFiles.length === 0 || isSaving) return;
        setIsSaving(true);
        setUploadResults([]);
        setRejectedDocumentFiles([]);

        // Snapshot of the batch: month and receipt number are form-level
        // values for this submit (D-104 stays per document on the server —
        // one document per request). A file that reaches the loop without a
        // number is reported in its own result entry, never skipped silently.
        const filesToProcess = [...selectedFiles];
        const submittedMonth = uploadMonth;
        const submittedReceiptNo = values.receiptNo.trim();
        const submittedMonthLabel = `${EUR_MONTHS[submittedMonth - 1]} ${year}`;
        const successScopeText = scopeLabel ?? `${EUR_MONTHS[month - 1]} ${year}`;

        try {
            const results = await uploadFilesSequentially(
                filesToProcess,
                async (chosen) => {
                    // #403: die Stapelform hat keine Vorschau-Auswahl je Datei;
                    // classify liefert nur den Hinweis (Standard bleibt der Upload).
                    // Ein fehlgeschlagener Hinweis darf den Upload nie blockieren.
                    let similarName: string | null = null;
                    try {
                        const decision = await classifyEaIntakeFile(chosen);
                        if (decision.kind === 'preview') {
                            const similarDocuments = decision.similar_documents ?? [];
                            const similarHit = similarDocuments.find((similar) => similar.requires_choice)
                                ?? similarDocuments[0];
                            similarName = similarHit?.original_name ?? null;
                        }
                    } catch {
                        similarName = null;
                    }
                    const uploaded = await uploadEaDocument({
                        file: chosen,
                        year,
                        month: submittedMonth,
                        receipt_no: submittedReceiptNo,
                    });
                    return {...uploaded, similarName};
                },
                {
                    validate: (chosen) => {
                        const rejection = selectedFileRejection(chosen, {
                            accept: EA_DOCUMENT_ACCEPT,
                            maxBytes: EA_DOCUMENT_MAX_BYTES,
                            rejectMessage: t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`,
                        });
                        if (rejection !== null) return rejection;
                        if (submittedReceiptNo === '') return t`Bitte eine Belegnummer angeben`;
                        return null;
                    },
                    errorText: (cause) => readServerError(
                        cause,
                        t`Der Beleg konnte nicht hochgeladen werden. Prüfen Sie die Datei und die Belegnummer und versuchen Sie es erneut.`,
                    ),
                },
            );

            let anySuccess = false;
            const entries: DocumentUploadResult[] = results.map((result) => {
                if (!result.ok) {
                    return {
                        fileName: result.file.name,
                        monthLabel: submittedMonthLabel,
                        ok: false,
                        error: result.error,
                        hiddenByScope: false,
                        scopeText: successScopeText,
                        similarName: null,
                    };
                }
                anySuccess = true;
                const {document, ocr, similarName} = result.value;
                // Der Beleg ist gespeichert, auch wenn OCR nichts lesen konnte.
                setOcrAnalyses((previous) => ({...previous, [document.id]: ocr}));
                const savedMonth = document.month ?? submittedMonth;
                // BV-02: in month scope the row only shows when its month is
                // the cockpit month; in year scope it always shows; without a
                // scoped list the panel shows the whole year.
                const hiddenByScope = visibleDocuments !== undefined
                    && isYearScope !== true
                    && savedMonth !== month;
                return {
                    fileName: document.original_name,
                    monthLabel: `${EUR_MONTHS[savedMonth - 1]} ${year}`,
                    ok: true,
                    error: null,
                    hiddenByScope,
                    scopeText: successScopeText,
                    similarName: similarName ?? null,
                };
            });
            setUploadResults(entries);
            // The batch is consumed either way; failed files are named in the
            // result list and can be picked again (the input resets itself).
            setSelectedFiles([]);
            resetUpload({receiptNo: ''});
            if (anySuccess) void documents.mutate();
        } finally {
            setIsSaving(false);
        }
    };

    const requestDelete = (document: EaDocument) => {
        setDeleteFailure(null);
        setDeleteTarget(document);
    };

    const cancelDelete = () => {
        if (isDeleting) return;
        setDeleteFailure(null);
        setDeleteTarget(null);
    };

    const confirmDelete = async () => {
        if (deleteTarget === null || isDeleting) return;
        setIsDeleting(true);
        setDeleteFailure(null);

        try {
            await deleteEaDocument(deleteTarget.id);
            setDeleteTarget(null);
            // Beleg, laufender Monat und Übersicht hängen zusammen: ein
            // gelöschter Beleg ändert die Beleg-Vollständigkeit des Monats.
            // Ein fehlgeschlagenes Nachladen darf den erfolgreichen Löschvorgang
            // nicht als Fehler ausgeben; SWR behält den letzten Stand.
            await revalidateEa().catch(() => undefined);
        } catch (cause) {
            setDeleteFailure(readServerFailure(cause) ?? {
                error: t`Der Beleg konnte nicht gelöscht werden.`,
                action: t`Laden Sie die Belege erneut und versuchen Sie es noch einmal.`,
            });
        } finally {
            setIsDeleting(false);
        }
    };

    const importCsv = async () => {
        if (!csvFile || isImporting) return;
        setIsImporting(true);
        setCsvMessage(null);
        setCsvError(null);
        setCsvResult(null);

        try {
            const result = await importEaEntries({file: csvFile, year, month});
            setCsvResult(result);
            const {created, skipped, duplicates} = result;
            setCsvMessage(duplicates === 1
                ? t`Import abgeschlossen: ${created} angelegt, ${skipped} übersprungen, davon 1 Duplikat.`
                : t`Import abgeschlossen: ${created} angelegt, ${skipped} übersprungen, davon ${duplicates} Duplikate.`);
            setCsvFile(null);
            // Nicht nur die Belegliste: der Import schreibt Buchungen, also
            // müssen Journal und Monatsübersicht genauso neu laden. Ein
            // fehlgeschlagenes Nachladen ist kein Importfehler.
            await revalidateEa().catch(() => undefined);
        } catch (cause) {
            // BV-15: keep the server's German reason (incl. `info.errors`)
            // instead of replacing every rejection with the generic sentence.
            setCsvError(readServerError(
                cause,
                t`Der CSV-Import ist fehlgeschlagen. Prüfen Sie die Datei und versuchen Sie es erneut.`,
            ));
        } finally {
            setIsImporting(false);
        }
    };

    const createCorrection = async () => {
        if (isCreatingCorrection || berichtigungBlockedReason !== null) return;
        setIsCreatingCorrection(true);
        setCorrectionError(null);
        setCorrectionDocId(null);

        try {
            // #392-F4: volle Vorbereitung vor monthly/annual/assets, damit
            // die Nummern im Korrektur-PDF stehen; `berichtigung` läuft über
            // den serverseitigen NEÄ-Hook und bleibt unberührt.
            if (correctionKind === 'monthly') {
                await prepareEaClosing(year, correctionMonth);
            } else if (correctionKind === 'annual' || correctionKind === 'assets') {
                await prepareEaClosing(year);
            }

            const payload: EaCorrectionPayload = correctionKind === 'assets' || correctionKind === 'annual'
                ? {kind: correctionKind, year}
                : {kind: correctionKind, year, month: correctionMonth};
            const {document} = await createEaCorrectionDocument(payload);
            setCorrectionDocId(document.id);
            void documents.mutate();
        } catch (cause) {
            setCorrectionError(readServerError(
                cause,
                t`Das Korrektur-PDF konnte nicht erstellt werden. Prüfen Sie die Auswahl und versuchen Sie es erneut.`,
            ));
        } finally {
            setIsCreatingCorrection(false);
        }
    };

    const runOcr = async (id: number) => {
        // #228: a second click while a request is in flight must not open a
        // dialog for a row that never got a request. Fail closed before any
        // dialog state is changed.
        if (ocrBusyId !== null) return;
        setOcrTargetId(id);
        setOcrFailure(null);
        setOcrBusyId(id);
        try {
            const {ocr} = await ocrEaDocument(id);
            setOcrAnalyses((previous) => ({...previous, [id]: ocr}));
        } catch {
            // Nur der Request ist gescheitert; die gespeicherte Analyse bleibt
            // gültig und wird nicht durch einen leeren Zustand ersetzt.
            const reason = t`OCR konnte nicht ausgeführt werden.`;
            setOcrAnalyses((previous) => ({
                ...previous,
                [id]: {
                    ...(previous[id] ?? emptyOcrAnalysis()),
                    status: 'unsupported',
                    reason_code: null,
                    reason,
                },
            }));
            setOcrFailure({id, message: reason});
        } finally {
            setOcrBusyId(null);
        }
    };

    const uploadSigned = async (id: number, fileToUpload: File) => {
        if (signedBusyId !== null) return;

        if (fileToUpload.size > EA_DOCUMENT_MAX_BYTES) {
            setSignedErrors((previous) => ({
                ...previous,
                [id]: {
                    error: t`Die Datei ist größer als 10 MB.`,
                    action: t`Signieren Sie die heruntergeladene Originaldatei erneut und laden Sie eine Fassung mit höchstens 10 MB hoch.`,
                },
            }));
            return;
        }

        setSignedBusyId(id);
        setSignedErrors((previous) => {
            const next = {...previous};
            delete next[id];
            return next;
        });

        try {
            const {document} = await uploadSignedEaDocument(id, fileToUpload);
            setSignedDocs((previous) => ({...previous, [id]: document}));
            void documents.mutate();
            // D-135: der Upload schließt den Monat; die Monatsübersicht muss
            // denselben SWR-Stand sehen und bietet dann den Download statt des
            // Signier-Knopfs an. Ein fehlgeschlagenes Nachladen darf den
            // erfolgreichen Upload nicht als Fehler ausgeben.
            await revalidateEa().catch(() => undefined);
        } catch (cause) {
            setSignedErrors((previous) => ({
                ...previous,
                [id]: readServerFailure(cause) ?? {
                    error: t`Die Inhaltsprüfung des signierten PDFs ist fehlgeschlagen.`,
                    action: t`Signieren Sie unser Original-PDF erneut und laden Sie es noch einmal hoch.`,
                },
            }));
        } finally {
            setSignedBusyId(null);
        }
    };

    // Only a first load without any previously loaded list shows the spinner;
    // a background revalidation keeps the rendered rows (see `lastLoaded`).
    if (loadedItems === undefined && documents.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Belege werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (loadedItems === undefined) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Belege nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Die Belegliste konnte nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie sie erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void documents.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    // The cockpit hands down the already-loaded documents filtered to the
    // active scope; without that prop the panel keeps its standalone behaviour.
    const items = visibleDocuments ?? loadedItems;
    const documentSearchQuery = documentSearch.trim().toLocaleLowerCase('de-DE');
    const visibleItems = documentSearchQuery === ''
        ? items
        : items.filter((document) => [document.original_name, document.receipt_no ?? '', document.status]
            .join(' ')
            .toLocaleLowerCase('de-DE')
            .includes(documentSearchQuery));
    const unsignedSignatureDocuments = visibleItems.filter((document) =>
        document.status === 'unsigned' && !hasSignedVersion(signedDocs[document.id] ?? document),
    );
    // Dialogs read the current row from the loaded list, so a post-write
    // refetch updates the open editor instead of leaving stale values.
    const previewDocument = items.find((document) => document.id === previewTargetId) ?? null;
    const positionsDocument = items.find((document) => document.id === positionsTargetId) ?? null;
    const ocrDocument = items.find((document) => document.id === ocrTargetId) ?? null;
    const ocrAnalysisForDialog = ocrTargetId === null
        ? null
        : ocrAnalyses[ocrTargetId] ?? ocrDocument?.ocr ?? null;
    const ocrFailureForDialog = ocrFailure?.id === ocrTargetId ? ocrFailure.message : null;
    const ocrBusyForDialog = ocrTargetId !== null && ocrBusyId === ocrTargetId;
    const ignoredCsvNamesText = ignoredCsvNames.join(', ');

    // #397 (n→n): one atomic request for all selected receipts — the server
    // either groups every linked asset or leaves everything unchanged.
    const toggleBatchDocument = (documentId: number, checked: boolean) => {
        setBatchMessage(null);
        setBatchDocumentIds((previous) => checked
            ? [...previous, documentId]
            : previous.filter((id) => id !== documentId));
    };

    const submitBatchGroup = async () => {
        if (batchBusy || batchDocumentIds.length === 0 || batchGroupSelection === '') return;
        const isNewGroup = batchGroupSelection === '__new__';
        if (isNewGroup && batchGroupName.trim() === '') return;
        setBatchBusy(true);
        setBatchMessage(null);
        try {
            const result = await assignEaDocumentsToGroup(isNewGroup
                ? {
                    document_ids: batchDocumentIds,
                    group_name: batchGroupName.trim(),
                    group_business_share: Number(batchGroupShare),
                }
                : {document_ids: batchDocumentIds, group_id: Number(batchGroupSelection)});
            const count = batchDocumentIds.length;
            const groupName = result.group?.name ?? batchGroupName.trim();
            setBatchDocumentIds([]);
            setBatchGroupSelection('');
            setBatchMessage({
                text: isNewGroup
                    ? t`Die Belege wurden als neue Gruppe „${groupName}“ zusammengefasst.`
                    : t`${count} Belege wurden der Gruppe „${groupName}“ zugeordnet.`,
                error: false,
            });
        } catch (cause) {
            setBatchMessage({
                text: readServerError(
                    cause,
                    t`Die Belege konnten nicht zusammengefasst werden. Prüfen Sie die Auswahl und versuchen Sie es erneut.`,
                ),
                error: true,
            });
        } finally {
            setBatchBusy(false);
        }
    };

    const sortedBatchGroups = sortGerman(groups.data?.groups ?? [], (group) => group.name);
    const batchAssets = assets.data?.assets ?? [];
    // #458 (fail closed): ohne Anlagedaten erscheinen gebuchte Gruppen als
    // wählbar — das Batch-Select bleibt bis dahin deaktiviert (die API-
    // 422 bleibt die Autorität); der Hinweis nennt den Grund.
    const batchAssetsReady = assets.data !== undefined;
    const batchGroupHasBooked = sortedBatchGroups.some(
        (group) => eaGroupHasBookedYear(group, batchAssets),
    );
    const batchGroupDescribedByIds = [
        batchAssetsReady ? null : batchGroupAssetsHintId,
        batchGroupHasBooked ? batchGroupBookedHintId : null,
    ].filter((id): id is string => id !== null);
    const batchGroupDescribedBy = batchGroupDescribedByIds.length === 0
        ? undefined
        : batchGroupDescribedByIds.join(' ');
    const batchNeedsGroupName = batchGroupSelection === '__new__';
    const batchDocumentCount = batchDocumentIds.length;

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Belege</Trans></h2>
                <p className="text-sm opacity-70">
                    {/* SB-12: der CSV-Import weiter unten erzeugt Buchungen — die Ablage erklärt das hier. */}
                    <Trans>Belege bleiben privat gespeichert. Jede Betriebsausgabe sollte über eine Belegnummer auffindbar sein. Über den CSV-Import weiter unten entstehen zusätzlich Buchungen.</Trans>
                </p>

                {onScopeChange !== undefined && (
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                        <p className="text-sm font-semibold" data-testid="ea-documents-scope">
                            {scopeLabel !== undefined && <Trans>Belege · {scopeLabel}</Trans>}
                        </p>
                        <span className="text-sm opacity-70">
                            <Plural value={items.length} one="# Beleg" other="# Belege" />
                        </span>
                        <label className="flex items-center gap-2 text-sm cursor-pointer"
                            data-testid="ea-documents-scope-switch">
                            {/*
                             * Uncontrolled on purpose: the router commits the
                             * URL in a transition, so a controlled toggle
                             * would render the old `checked` value for one
                             * frame and visually snap back. The key remounts
                             * the input with the URL's value once the new
                             * location lands.
                             */}
                            <input type="checkbox" className="toggle toggle-sm toggle-primary"
                                key={isYearScope === true ? 'jahr' : 'monat'}
                                defaultChecked={isYearScope ?? false}
                                onChange={(event) => onScopeChange(event.target.checked)}/>
                            <span><Trans>Ganzes Jahr</Trans></span>
                        </label>
                    </div>
                )}

                {documents.error && (
                    <div className="alert alert-error mt-4" role="alert">
                        <span><Trans>Die Belegliste konnte nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie sie erneut.</Trans></span>
                        <button type="button" className="btn btn-sm" onClick={() => void documents.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                )}

                {items.length === 0 ? (
                    // BV-10: ein leerer Monat bei vollem Jahr sagt, wo die Belege
                    // stehen — statt zum (doppelten) Upload einzuladen.
                    loadedItems.length > 0 && onScopeChange !== undefined && isYearScope !== true ? (
                        <div className="mt-4">
                            <p className="opacity-70">
                                {scopeLabel !== undefined
                                    ? <Trans>Keine Belege in {scopeLabel}.</Trans>
                                    : <Trans>Keine Belege in diesem Monat.</Trans>}
                            </p>
                            {loadedItems.some((document) => document.month === null) && (
                                <p className="text-sm opacity-70 mt-1">
                                    <Trans>Jahresbelege ohne Monat sind in der Jahresansicht sichtbar.</Trans>
                                </p>
                            )}
                            <button type="button" className="btn btn-outline btn-sm min-h-11 mt-2"
                                    data-testid="ea-documents-empty-show-year"
                                    onClick={() => onScopeChange(true)}>
                                <Trans>Ganzes Jahr anzeigen</Trans>
                            </button>
                        </div>
                    ) : (
                        <p className="opacity-70 mt-4">
                            <Trans>Noch keine Belege hinterlegt. Laden Sie unten die erste Datei hoch.</Trans>
                        </p>
                    )
                ) : (
                    <>
                        {/* #229: overflow-x-auto alone has no affordance on macOS;
                            the standing hint names the cut-off action column. */}
                        <p className="mt-4 flex items-center gap-1 text-xs opacity-70"
                           data-testid="ea-documents-scroll-hint">
                            <span className="iconify mdi--chevron-right" aria-hidden="true"/>
                            <Trans>Tabelle horizontal scrollen, um alle Aktionen zu sehen.</Trans>
                        </p>
                        {/* BV-10: Textsuche über Dateiname, Belegnummer und Status. */}
                        <label className="form-control mt-2 max-w-sm">
                            <span className="label-text"><Trans>Belege suchen</Trans></span>
                            <input type="search" className="input input-bordered min-h-11 md:min-h-0"
                                   value={documentSearch}
                                   placeholder={t`Dateiname, Belegnummer oder Status`}
                                   data-testid="ea-documents-search"
                                   onChange={(event) => setDocumentSearch(event.target.value)}/>
                        </label>
                        {visibleItems.length === 0 && (
                            <p className="text-sm opacity-70 mt-2" data-testid="ea-documents-search-empty">
                                <Trans>Keine Belege für diese Suche.</Trans>
                            </p>
                        )}
                        {/* #397 (n→n): mehrere Belege in einem Schritt zu einer Gruppe zusammenfassen. */}
                        <div className="mt-3 rounded-box border border-base-300 p-3 space-y-2"
                             data-testid="ea-documents-group-batch">
                            <p className="text-sm font-medium">
                                <Trans>Mehrere Belege zu einer Gruppe zusammenfassen</Trans>
                            </p>
                            <p className="text-xs opacity-70">
                                <Trans>Wählen Sie je Zeile die Belege aus und dann eine bestehende oder eine neue Gruppe. Alle verknüpften Güter werden in einem Schritt zugeordnet.</Trans>
                            </p>
                            <div className="flex flex-wrap items-end gap-2">
                                <span className="text-sm" data-testid="ea-documents-group-batch-count">
                                    <Trans>{batchDocumentCount} Belege ausgewählt</Trans>
                                </span>
                                <label className="form-control">
                                    <span className="label-text"><Trans>Zielgruppe</Trans></span>
                                    <select className="select select-bordered select-sm" value={batchGroupSelection}
                                        disabled={batchBusy || !batchAssetsReady}
                                        aria-describedby={batchGroupDescribedBy}
                                        data-testid="ea-documents-group-batch-select"
                                        onChange={(event) => setBatchGroupSelection(event.target.value)}>
                                        <option value=""><Trans>Gruppe wählen</Trans></option>
                                        {sortedBatchGroups.map((group) => {
                                            const booked = eaGroupHasBookedYear(group, batchAssets);
                                            const groupName = group.name;
                                            return (
                                                <option key={group.id} value={group.id} disabled={booked}>
                                                    {booked
                                                        ? <Trans>{groupName} (gebucht)</Trans>
                                                        : groupName}
                                                </option>
                                            );
                                        })}
                                        <option value="__new__"><Trans>Neue Gruppe anlegen</Trans></option>
                                    </select>
                                </label>
                                {!batchAssetsReady && (
                                    <span id={batchGroupAssetsHintId} className="w-full text-xs opacity-70"
                                          data-testid="ea-documents-group-batch-assets-hint">
                                        <Trans>Ohne die Anlagedaten kann die Zielgruppe nicht gewählt werden — gebuchte Gruppen erscheinen sonst als wählbar.</Trans>
                                    </span>
                                )}
                                {batchGroupHasBooked && (
                                    <span id={batchGroupBookedHintId} className="w-full text-xs opacity-70" data-testid="ea-documents-group-batch-booked-hint">
                                        <Trans>Gebuchte Gruppen sind mit „gebucht“ markiert und nicht auswählbar.</Trans>
                                    </span>
                                )}
                                {batchNeedsGroupName && (
                                    <>
                                        <label className="form-control">
                                            <span className="label-text"><Trans>Neuer Gruppenname</Trans></span>
                                            <input type="text" className="input input-bordered input-sm"
                                                value={batchGroupName}
                                                disabled={batchBusy}
                                                data-testid="ea-documents-group-batch-name"
                                                onChange={(event) => setBatchGroupName(event.target.value)}/>
                                        </label>
                                        <label className="form-control">
                                            <span className="label-text"><Trans>Betriebsanteil der Gruppe</Trans></span>
                                            <select className="select select-bordered select-sm" value={batchGroupShare}
                                                disabled={batchBusy}
                                                data-testid="ea-documents-group-batch-share"
                                                onChange={(event) => setBatchGroupShare(event.target.value)}>
                                                {BUSINESS_SHARES.map((share) => (
                                                    <option key={share} value={share}>{share} %</option>
                                                ))}
                                            </select>
                                        </label>
                                    </>
                                )}
                                <button type="button" className="btn btn-outline btn-sm"
                                    disabled={batchBusy || batchDocumentIds.length === 0 || batchGroupSelection === ''
                                        || (batchNeedsGroupName && batchGroupName.trim() === '')}
                                    data-testid="ea-documents-group-batch-submit"
                                    onClick={() => void submitBatchGroup()}>
                                    <Trans>Belege zu Gruppe zusammenfassen</Trans>
                                </button>
                            </div>
                            {batchMessage !== null && (
                                <p className={batchMessage.error ? 'alert alert-error mt-2' : 'alert alert-info mt-2'}
                                   role={batchMessage.error ? 'alert' : 'status'}
                                   data-testid="ea-documents-group-batch-status">{batchMessage.text}</p>
                            )}
                        </div>
                        <div className="mt-2 overflow-x-auto" data-testid="ea-documents-table-scroll">
                            <table className="table table-sm" data-testid="ea-documents-table">
                                <thead>
                                    <tr>
                                        <th><Trans>Datei</Trans></th>
                                        <th><Trans>Belegnummer</Trans></th>
                                        <th><Trans>Eigene Nr.</Trans></th>
                                        <th><Trans>Monat</Trans></th>
                                        <th><Trans>Größe</Trans></th>
                                        <th><Trans>Status</Trans></th>
                                        <th><Trans>Signatur (Berichtigungs-PDF)</Trans></th>
                                        <th><Trans>Aktion</Trans></th>
                                        <th><Trans>Aufteilung</Trans></th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {visibleItems.map((document) => {
                                        const name = document.original_name;
                                        // #466: die Sammelbelege der Abschlussvorbereitung tragen ihre
                                        // eigene Nummer (`NES-…`/`AFS-…`) statt einer Einzelnummer.
                                        const collectiveKind = document.receipt_no?.startsWith('NES-')
                                            ? 'nutzungseinlagen'
                                            : document.receipt_no?.startsWith('AFS-') ? 'abschreibungen' : null;
                                        const documentYear = document.year;
                                        const allocation = allocationView(document);
                                        const total = allocation.totalCents === null ? '—' : cents(allocation.totalCents);
                                        const totalLabel = allocation.fromBooking ? `${total} (aus Buchung)` : total;
                                        const allocated = cents(allocation.allocatedCents);
                                        const remaining = allocation.remainingCents === null ? '—' : cents(allocation.remainingCents);
                                        const analysis = ocrAnalyses[document.id] ?? document.ocr;
                                        // #261: eine Buchung mit derselben Belegnummer sperrt die
                                        // Anlagegut-Aufteilung — im Panel wie in der API. Bereits
                                        // aufgeteilte Belege behalten den Blick auf ihre Positionen.
                                        const splitBlocked = document.linked_entry_ids.length > 0
                                            && document.positions.length === 0;
                                        const splitBlockReason = t`Dieser Beleg ist bereits einer Buchung zugeordnet und kann nicht auf Anlagegüter aufgeteilt werden.`;
                                        const splitReasonId = `ea-document-split-reason-${document.id}`;
                                        // #457: Spiegel des API-Lösch-Guards (`EaDocumentController::destroy`)
                                        // — ein Beleg mit signierter Fassung ist der Nachweis des Monats.
                                        const signedDeleteBlocked = document.status === 'signed'
                                            || document.signed_storage_path !== null;
                                        const signedDeleteReason = t`Ein Beleg mit signierter Fassung kann nicht gelöscht werden.`;
                                        const signedDeleteReasonId = `ea-document-signed-delete-reason-${document.id}`;

                                        return (
                                            <tr key={document.id} data-testid={`ea-document-row-${document.id}`}>
                                                <td>
                                                    {/* #397 (n→n): receipt selection for the group batch above. */}
                                                    <label className="mb-1 flex items-center gap-1 text-xs cursor-pointer">
                                                        <input type="checkbox" className="checkbox checkbox-sm"
                                                            checked={batchDocumentIds.includes(document.id)}
                                                            data-testid={`ea-document-group-batch-${document.id}`}
                                                            aria-label={t`Beleg ${name} für Gruppenzuordnung auswählen`}
                                                            onChange={(event) => toggleBatchDocument(document.id, event.target.checked)}/>
                                                        <Trans>Für Gruppe auswählen</Trans>
                                                    </label>
                                                    {/* BV-09: lange Dateinamen kürzen statt die Tabelle zu sprengen. */}
                                                    <span className="block max-w-56 truncate" title={name}>{name}</span>
                                                    {collectiveKind === 'nutzungseinlagen' && (
                                                        <span className="block text-xs font-semibold" data-testid={`ea-document-collective-kind-${document.id}`}>
                                                            <Trans>Sammelbeleg · Nutzungseinlagen {documentYear}</Trans>
                                                        </span>
                                                    )}
                                                    {collectiveKind === 'abschreibungen' && (
                                                        <span className="block text-xs font-semibold" data-testid={`ea-document-collective-kind-${document.id}`}>
                                                            <Trans>Sammelbeleg · Abschreibungen {documentYear}</Trans>
                                                        </span>
                                                    )}
                                                    {isImageDocument(document) && (
                                                        <button type="button"
                                                            aria-label={t`Vorschau des Belegs ${name} öffnen`}
                                                            onClick={() => setPreviewTargetId(document.id)}
                                                            className="mt-1 block min-h-11 rounded-box focus-visible:outline-2 focus-visible:outline-primary"
                                                        >
                                                            <img
                                                                src={eaDocumentPreviewUrl(document.id)}
                                                                alt=""
                                                                aria-hidden="true"
                                                                loading="lazy"
                                                                className="h-16 w-16 rounded-box border border-base-300 object-cover"
                                                            />
                                                        </button>
                                                    )}
                                                    {analysis !== null && (
                                                        <OcrAnalysisCell analysis={analysis} documentId={document.id}/>
                                                    )}
                                                </td>
                                                {/* #173: Belegnummern sind ein Token und brechen nicht um. */}
                                                <td className="whitespace-nowrap" data-testid="ea-document-receipt">{document.receipt_no ?? '—'}</td>
                                                {/* #172: own reference of the linked booking, shown
                                                    separately from the receipt number. */}
                                                <td className="whitespace-nowrap" data-testid="ea-document-own-receipt">
                                                    {document.linked_own_receipt_nos?.length
                                                        ? document.linked_own_receipt_nos.join(', ')
                                                        : '—'}
                                                </td>
                                                {/* BV-16: Monatsname statt Monatszahl. */}
                                                <td>{document.month === null ? '—' : (EUR_MONTHS[document.month - 1] ?? document.month)}</td>
                                                <td>{formatSize(document.size_bytes)}</td>
                                                <td>
                                                    {document.status === 'uploaded' ? <Trans>Hochgeladen</Trans>
                                                        : document.status === 'unsigned' ? <Trans>Unsigniert</Trans>
                                                            : document.status === 'signed' ? <Trans>Signiert</Trans>
                                                                : <Trans>Unbekannt</Trans>}
                                                </td>
                                                <td>
                                                    <SignedCell document={document} uploaded={signedDocs[document.id]}/>
                                                </td>
                                                <td>
                                                    <div className="flex flex-wrap gap-1">
                                                        {/* BV-08/BV-16: 44-px-Ziele und Namen mit Dokumentkontext. */}
                                                        <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0"
                                                            aria-label={t`Vorschau: ${name}`}
                                                            onClick={() => setPreviewTargetId(document.id)}>
                                                            <Trans>Vorschau</Trans>
                                                        </button>
                                                        <a className="btn btn-ghost btn-xs min-h-11 md:min-h-0" href={eaDocumentDownloadUrl(document.id)}
                                                           aria-label={t`Dokument öffnen: ${name}`}>
                                                            <span className="iconify mdi--open-in-new" aria-hidden="true"/>
                                                            <Trans>Öffnen</Trans>
                                                        </a>
                                                        <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0"
                                                            aria-label={t`OCR-Hinweise: ${name}`}
                                                            disabled={ocrBusyId === document.id}
                                                            onClick={() => void runOcr(document.id)}>
                                                            <Trans>OCR-Hinweise</Trans>
                                                        </button>
                                                        <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0"
                                                            aria-label={t`Löschen: ${name}`}
                                                            disabled={signedDeleteBlocked}
                                                            title={signedDeleteBlocked ? signedDeleteReason : undefined}
                                                            aria-describedby={signedDeleteBlocked ? signedDeleteReasonId : undefined}
                                                            onClick={() => requestDelete(document)}>
                                                            {/* #230: deleting the file is "Löschen", in
                                                                the row and in the dialog. */}
                                                            <Trans>Löschen</Trans>
                                                        </button>
                                                        {signedDeleteBlocked && (
                                                            <span id={signedDeleteReasonId} className="w-full text-xs text-error-strong"
                                                                 data-testid={`ea-document-signed-delete-reason-${document.id}`}>
                                                                {signedDeleteReason}
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td>
                                                    <div className="flex flex-col items-start gap-1">
                                                        <span className="text-xs whitespace-nowrap opacity-70">
                                                            {allocation.totalCents === null
                                                                ? <Trans>Beleg — · nicht zugeordnet</Trans>
                                                                : <Trans>Beleg {totalLabel} · verteilt {allocated} · offen {remaining}</Trans>}
                                                        </span>
                                                        <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0"
                                                            disabled={splitBlocked}
                                                            title={splitBlocked ? splitBlockReason : undefined}
                                                            aria-describedby={splitBlocked ? splitReasonId : undefined}
                                                            onClick={() => setPositionsTargetId(document.id)}>
                                                            {document.positions.length === 0
                                                                ? <Trans>Auf Anlagegüter aufteilen</Trans>
                                                                : <Trans>Positionen</Trans>}
                                                        </button>
                                                        {splitBlocked && (
                                                            <span id={splitReasonId} className="text-xs text-error-strong"
                                                                data-testid={`ea-document-split-reason-${document.id}`}>
                                                                {splitBlockReason}
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                            </tr>
                                            );
                                    })}
                                </tbody>
                            </table>
                        </div>
                        {unsignedSignatureDocuments.length > 0 && (
                            <section className="mt-6 space-y-3" aria-labelledby={signedUploadSectionTitleId}>
                                <h3 id={signedUploadSectionTitleId} className="font-semibold">
                                    <Trans>Signierte Berichtigungs-PDFs hochladen</Trans>
                                </h3>
                                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                    {unsignedSignatureDocuments.map((document) => (
                                        <SignedUploadCard
                                            key={document.id}
                                            document={signedDocs[document.id] ?? document}
                                            failure={signedErrors[document.id]}
                                            busy={signedBusyId === document.id}
                                            onUpload={(id, chosen) => void uploadSigned(id, chosen)}
                                        />
                                    ))}
                                </div>
                            </section>
                        )}
                    </>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Beleg hochladen</Trans></h3>
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Monat und Belegnummer sind Pflichtfelder. Ohne Belegnummer kann der Beleg keine Buchung belegen.</Trans>
                </p>
                <form onSubmit={handleUploadSubmit((values) => void submit(values))} noValidate className="mt-2">
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="form-control">
                            <span className="label-text"><Trans>Datei</Trans></span>
                            <input
                                id={fileInputId}
                                type="file"
                                multiple
                                accept={EA_DOCUMENT_ACCEPT.join(',')}
                                className="peer sr-only"
                                onChange={(event) => {
                                    selectDocumentFiles(Array.from(event.target.files ?? []));
                                    event.target.value = '';
                                }} required/>
                            <label
                                htmlFor={fileInputId}
                                className="btn btn-outline btn-sm min-h-11 w-full cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                                <Trans>Datei auswählen</Trans>
                            </label>
                            <DocumentDropZone
                                testId="ea-document-upload-dropzone"
                                accept={EA_DOCUMENT_ACCEPT}
                                maxBytes={EA_DOCUMENT_MAX_BYTES}
                                onFiles={selectDocumentFiles}
                                hint={<Trans>PDF, PNG oder JPEG, max. 10 MB — mehrere Dateien werden nacheinander hochgeladen; gespeichert wird erst über „Hochladen".</Trans>}
                                className="mt-2 w-full"
                            />
                            <span className="text-sm opacity-70 mt-1" aria-live="polite">
                                {selectedFiles.length > 0
                                    ? selectedFiles.map((chosen) => chosen.name).join(', ')
                                    : <Trans>Keine Datei ausgewählt</Trans>}
                            </span>
                            {rejectedDocumentFiles.length > 0 && (
                                <span className="text-error-strong text-xs mt-1" role="alert"
                                      data-testid="ea-document-upload-rejected-files">
                                    {rejectedDocumentFiles.map(({fileName, message}) => (
                                        <span key={fileName} className="block">
                                            <span>{fileName}: </span>
                                            <span>{message}</span>
                                        </span>
                                    ))}
                                </span>
                            )}
                            {uploadSubmitted && selectedFiles.length === 0 && (
                                <span className="text-error-strong text-xs mt-1"><Trans>Bitte eine Datei auswählen</Trans></span>
                            )}
                        </div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Monat</Trans></span>
                            {/* #235: chronological order is factual — months stay in calendar order. */}
                            <select className="select select-bordered" required
                                    value={uploadMonth}
                                    onChange={(event) => setUploadMonth(Number(event.target.value))}>
                                {EUR_MONTHS.map((name, index) => (
                                    <option key={name} value={index + 1}>{name} {year}</option>
                                ))}
                            </select>
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Belegnummer</Trans></span>
                            <input type="text" className="input input-bordered" required
                                   {...registerUpload('receiptNo')}/>
                            {showUploadError('receiptNo') && uploadErrors.receiptNo && (
                                <span className="text-error-strong text-xs mt-1">{uploadErrors.receiptNo.message}</span>
                            )}
                        </label>
                    </div>

                    {uploadResults.length > 0 && (
                        <div className="mt-4 space-y-2">
                            <ul className="space-y-1 text-sm" data-testid="ea-document-upload-results">
                                {uploadResults.map((result, index) => {
                                    const resultFileName = result.fileName;
                                    const resultMonthLabel = result.monthLabel;
                                    const resultErrorText = result.error ?? '';
                                    const resultScopeText = result.scopeText;
                                    const resultSimilarName = result.similarName;
                                    return (
                                        <li key={`${result.fileName}-${index}`}
                                            data-testid={`ea-document-upload-result-${index}`}
                                            className={result.ok ? 'alert alert-success' : 'alert alert-error'}>
                                            <span>
                                                {result.ok
                                                    ? <Trans>Beleg „{resultFileName}“ wurde für {resultMonthLabel} gespeichert.</Trans>
                                                    : <Trans>„{resultFileName}“ ({resultMonthLabel}): {resultErrorText}</Trans>}
                                                {result.ok && result.hiddenByScope && (
                                                    <> <Trans>Aktuell angezeigt: {resultScopeText}. Der Beleg ist in dieser Ansicht nicht sichtbar.</Trans></>
                                                )}
                                                {result.ok && resultSimilarName !== null && (
                                                    <> <Trans>Hinweis (#403): Die ähnliche Datei {resultSimilarName} ist bereits vorhanden; diese Datei wurde zusätzlich gespeichert.</Trans></>
                                                )}
                                            </span>
                                        </li>
                                    );
                                })}
                            </ul>
                            {onScopeChange !== undefined
                                && uploadResults.some((result) => result.ok && result.hiddenByScope) && (
                                <button type="button" className="btn btn-outline btn-sm"
                                        data-testid="ea-document-upload-show-year"
                                        onClick={() => onScopeChange(true)}>
                                    <Trans>Ganzes Jahr anzeigen</Trans>
                                </button>
                            )}
                        </div>
                    )}

                    <div className="form-actions mt-4">
                        <button type="submit" data-testid="ea-document-upload-submit"
                                className="btn btn-primary btn-sm min-h-11 md:min-h-0"
                                disabled={!uploadIsValid || selectedFiles.length === 0 || isSaving}>
                            <Trans>Hochladen</Trans>
                        </button>
                        {(!uploadIsValid || selectedFiles.length === 0) && (
                            <p className="text-sm opacity-70 mt-2">
                                <Trans>Wählen Sie eine Datei und tragen Sie Monat sowie Belegnummer ein.</Trans>
                            </p>
                        )}
                    </div>
                </form>

                <div className="divider my-4"/>

                {/* SB-11/SB-12: Buchungen entstehen hier — Überschrift, Zielmonat und Format stehen am Feld. */}
                <h3 className="font-semibold"><Trans>Buchungen importieren (CSV)</Trans></h3>
                <p className="text-sm opacity-70">
                    <Trans>Buchungen für {csvTargetPeriod} importieren. Die Datei braucht eine Kopfzeile (zum Beispiel Datum;Richtung;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer), Trennzeichen ; oder , — Datum als TT.MM.JJJJ oder JJJJ-MM-TT, Betrag deutsch wie 1.234,56, Richtung E oder A. Fehlt das Datum, gilt der gewählte Monat. Bereits vorhandene Zeilen werden übersprungen.</Trans>
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 items-end">
                    <div className="form-control">
                        <span className="label-text"><Trans>CSV-Datei</Trans></span>
                        <input
                            id={csvInputId}
                            type="file"
                            accept=".csv,text/csv"
                            className="peer sr-only"
                            onChange={(event) => {
                                selectCsvFile(event.target.files?.[0]);
                                event.target.value = '';
                            }}
                        />
                        <label
                            htmlFor={csvInputId}
                            className="btn btn-outline btn-sm min-h-11 w-full cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
                        >
                            <Trans>CSV-Datei auswählen</Trans>
                        </label>
                        <DocumentDropZone
                            testId="ea-csv-upload-dropzone"
                            accept={CSV_ACCEPT}
                            maxBytes={CSV_MAX_BYTES}
                            onFile={selectCsvFile}
                            onIgnoredFiles={(ignored) => setIgnoredCsvNames(ignored.map((chosen) => chosen.name))}
                            hint={<Trans>CSV, max. 2 MB — importiert wird erst über „CSV importieren".</Trans>}
                            className="mt-2 w-full"
                        />
                        <span className="text-sm opacity-70 mt-1" aria-live="polite">
                            {csvFile ? csvFile.name : <Trans>Keine CSV-Datei ausgewählt</Trans>}
                        </span>
                        {ignoredCsvNames.length > 0 && (
                            <span className="text-error-strong text-xs mt-1" role="alert"
                                  data-testid="ea-csv-upload-ignored-files">
                                <Trans>Nicht verarbeitet: {ignoredCsvNamesText}. Es wird jeweils nur eine Datei übernommen — bitte legen Sie Dateien einzeln ab.</Trans>
                            </span>
                        )}
                    </div>
                    <div className="form-actions">
                        <button type="button" className="btn btn-primary btn-sm min-h-11" onClick={() => void importCsv()}
                            aria-busy={isImporting}
                            disabled={!csvFile || isImporting}>
                            {isImporting
                                ? <span className="inline-flex items-center gap-2"><span className="loading loading-spinner loading-sm" aria-hidden="true"/><Trans>Import läuft …</Trans></span>
                                : <Trans>CSV importieren</Trans>}
                        </button>
                    </div>
                </div>

                {csvMessage && <p className="alert alert-success mt-3" role="status">{csvMessage}</p>}
                {csvError && <p className="alert alert-error mt-3" role="alert">{csvError}</p>}
                {/* SB-14: Ergebnislisten begrenzen — bei großen Dateien sonst hunderte Zeilen unter dem Formular. */}
                {csvResult && csvResult.duplicate_rows.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm" aria-label={t`Übersprungene Duplikate`}>
                        {csvResult.duplicate_rows.slice(0, 20).map(({line, receipt_no, message}) => (
                            <li key={`${line}-${receipt_no}`}>
                                <Trans>Zeile {line}: {message}</Trans>
                            </li>
                        ))}
                        {csvResult.duplicate_rows.length > 20 && (
                            <li>{t`und weitere ${csvDuplicateOverflow} Zeilen`}</li>
                        )}
                    </ul>
                )}
                {csvResult && csvResult.errors.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm text-error-strong" aria-label={t`Importfehler`}>
                        {csvResult.errors.slice(0, 20).map(({line, message}) => (
                            <li key={`${line}-${message}`}>
                                <Trans>Zeile {line}: {message}</Trans>
                            </li>
                        ))}
                        {csvResult.errors.length > 20 && (
                            <li>{t`und weitere ${csvErrorOverflow} Zeilen`}</li>
                        )}
                    </ul>
                )}

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>Korrektur-PDF</Trans></h3>
                <p className="text-sm opacity-70">
                    <Trans>Erstellen Sie ein unsigniertes PDF für einen Monatsbericht, eine interne Ausgabe, das Anlagenverzeichnis oder den Jahresbericht. Signieren Sie die Datei extern und laden Sie sie anschließend in der Zeile des Dokuments wieder hoch. Nur die neu erzeugte Zeile bietet den Upload an; ein gewöhnlicher Beleg benötigt keine Signatur.</Trans>
                </p>
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Die Inhaltsprüfung belegt genau drei Dinge:</Trans>
                </p>
                <ul className="text-sm opacity-70 mt-1 list-disc list-inside">
                    <li><Trans>Der Inhalt vor dem Marker ist byte-identisch mit unserem Original-PDF, inklusive des unsichtbaren Inhaltsmarkers.</Trans></li>
                    <li><Trans>Der Inhaltsmarker bindet den SHA-256-Hash der Ursprungsbytes sowie Belegart, Brand, Jahr und Monat.</Trans></li>
                    <li><Trans>Eine kryptografisch gültige Signatur deckt genau diese Bytes ab.</Trans></li>
                </ul>
                <p className="text-sm opacity-70 mt-1">
                    <Trans>Nicht geprüft werden der gerenderte Inhalt und eine Vertrauens- oder Zertifikatskette. Es ist keine qualifizierte elektronische Signatur.</Trans>
                </p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-2 items-end">
                    <label className="form-control">
                        <span className="label-text"><Trans>Art des Korrektur-PDF</Trans></span>
                        <select className="select select-bordered" value={correctionKind} required
                            onChange={(event) => setCorrectionKind(event.target.value as EaCorrectionKind)}>
                            {correctionKinds.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Monat des Korrektur-PDF</Trans></span>
                        {/* #235: chronological order is factual — months stay in calendar order. */}
                        <select className="select select-bordered" value={correctionMonth}
                            disabled={correctionMonthUnavailable}
                            required={correctionKind === 'monthly' || correctionKind === 'interne_ausgabe'
                                || correctionKind === 'berichtigung'}
                            aria-describedby={correctionMonthUnavailable ? correctionMonthReasonId : undefined}
                            onChange={(event) => setCorrectionMonth(Number(event.target.value))}>
                            {EUR_MONTHS.map((name, index) => (
                                <option key={name} value={index + 1}>{name}</option>
                            ))}
                        </select>
                        {correctionMonthUnavailable && (
                            <span id={correctionMonthReasonId} className="text-xs opacity-70 mt-1"
                                data-testid="ea-correction-month-unavailable">
                                <Trans>Jahresdokumente haben keinen Monat.</Trans>
                            </span>
                        )}
                    </label>
                </div>
                {/* Own action row below the fields, like the upload and CSV
                    actions above: as the third item of the one-column mobile
                    grid the button's click point landed on the preceding
                    month field (CI interception logs), and at `btn-sm`
                    height it missed the panel's 44-px touch target. */}
                <div className="form-actions mt-4">
                    <button type="button" className="btn btn-primary btn-sm min-h-11"
                        onClick={() => void createCorrection()}
                        disabled={isCreatingCorrection || berichtigungBlockedReason !== null}
                        aria-describedby={berichtigungBlockedReason !== null ? berichtigungReasonId : undefined}>
                        <Trans>Korrektur-PDF erstellen</Trans>
                    </button>
                </div>
                {berichtigungBlockedReason !== null && (
                    <p id={berichtigungReasonId} className="text-sm text-warning-strong mt-1" role="status"
                        data-testid="ea-berichtigung-disabled-reason">
                        {berichtigungBlockedReason}
                    </p>
                )}
                {correctionKind === 'berichtigung' && (
                    <p className="text-sm opacity-70 mt-1" data-testid="ea-berichtigung-hint">
                        <Trans>Die Berichtigung listet Änderungen an Buchungen nach der Signatur auf und setzt einen signierten Monatsbericht voraus.</Trans>
                    </p>
                )}

                {correctionDocId !== null && (
                    <p className="alert alert-success mt-3" role="status">
                        <a className="link" href={eaDocumentDownloadUrl(correctionDocId)}
                           aria-label={t`Unsigniertes Korrektur-PDF herunterladen`}>
                            <span className="iconify mdi--open-in-new" aria-hidden="true"/>
                            <Trans>Unsigniertes Korrektur-PDF herunterladen</Trans>
                        </a>
                    </p>
                )}
                {correctionError && (
                    <p className="alert alert-error mt-3" role="alert">{correctionError}</p>
                )}

                {previewDocument && (
                    <EaDocumentPreviewDialog document={previewDocument} onClose={() => setPreviewTargetId(null)}/>
                )}

                {ocrDocument && (
                    <OcrAnalysisDialog
                        document={ocrDocument}
                        analysis={ocrAnalysisForDialog}
                        busy={ocrBusyForDialog}
                        failure={ocrFailureForDialog}
                        onClose={() => setOcrTargetId(null)}
                    />
                )}

                {positionsDocument && (
                    <DocumentPositionsDialog
                        doc={positionsDocument}
                        groups={groups.data?.groups ?? []}
                        onClose={() => setPositionsTargetId(null)}
                    />
                )}

                {/*
                 * Löschen ist nie ein Ein-Klick-Vorgang: der Dialog nennt die
                 * verknüpften Buchungen und die Folge, bevor die Datei
                 * verschwindet. Der Server prüft dieselbe Grenze erneut und
                 * antwortet mit 422, wenn der Beleg Nachweis ist.
                 */}
                {deleteTarget && (
                    <DocumentDeleteDialog
                        document={deleteTarget}
                        failure={deleteFailure}
                        busy={isDeleting}
                        onClose={cancelDelete}
                        onConfirm={() => void confirmDelete()}
                    />
                )}
            </div>
        </div>
    );
}
