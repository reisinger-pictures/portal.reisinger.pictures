import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans, Plural } from '@lingui/react/macro';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatEuro } from '../../../logic/formatCurrency';
import { parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { sortGerman } from '../../../logic/sortGerman';
import { formatLocaleDate } from '../../../logic/utils';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { OcrAnalysisCell } from './EaOcrAnalysisView';
import { emptyOcrAnalysis } from './ocrAnalysis';
import EaDocumentPreviewDialog from './EaDocumentPreviewDialog';
import { isImageDocument } from './eaDocumentPreview';
import EaDialogHeader from './EaDialogHeader';
import DocumentDropZone from '../components/DocumentDropZone';
import {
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
    revalidateEa,
    setEaDocumentGroup,
    uploadEaDocument,
    uploadSignedEaDocument,
    useEaAssetGroups,
    useEaDocuments,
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

/** Beträge kommen als ganze Cent an; die Anzeige rechnet nur für die Ausgabe. */
const cents = (value: number): string => formatEuro(value / 100);

interface SignedCellProps {
    document: EaDocument;
    uploaded: EaDocument | undefined;
    failure: ServerFailure | undefined;
    busy: boolean;
    onUpload: (id: number, file: File) => void;
}

function SignedCell({document, uploaded, failure, busy, onUpload}: SignedCellProps) {
    const signedInputId = `ea-signed-upload-${document.id}`;
    const current = uploaded ?? document;
    const receiptNo = current.receipt_no;
    const signedOn = current.signed_at === null ? '' : formatLocaleDate(new Date(current.signed_at));
    const documentLabel = receiptNo !== null && receiptNo !== '' ? receiptNo : current.original_name;

    if (hasSignedVersion(current)) {
        return (
            <div className="flex flex-col gap-1">
                <a className="btn btn-ghost btn-xs" href={eaDocumentSignedDownloadUrl(document.id)}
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

    return (
        <div className="form-control">
            <span className="label-text"><Trans>Signiertes PDF hochladen</Trans></span>
            <input
                id={signedInputId}
                type="file"
                accept="application/pdf,.pdf"
                className="peer sr-only"
                aria-label={t`Signiertes PDF hochladen`}
                onChange={(event) => {
                    const chosen = event.target.files?.[0];
                    if (chosen) onUpload(document.id, chosen);
                }}
                disabled={busy}
                required
            />
            <label htmlFor={signedInputId}
                   className="btn btn-outline btn-xs cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                <Trans>Signiertes PDF auswählen</Trans>
            </label>
            <DocumentDropZone
                testId={`ea-signed-upload-dropzone-${document.id}`}
                accept={PDF_ACCEPT}
                maxBytes={SIGNED_MAX_BYTES}
                disabled={busy}
                onFile={(file) => onUpload(document.id, file)}
                rejectMessage={t`Bitte laden Sie eine PDF-Datei hoch.`}
                hint={<Trans>PDF, max. 10 MB, exakt die heruntergeladene Datei.</Trans>}
                className="mt-2 w-full"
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
    );
}

/** #59: the API accepts 0–100 in 5-% steps, just like the group editor. #235: numeric ascending is a factual order. */
const BUSINESS_SHARES = Array.from({length: 21}, (_, index) => index * 5);

/** #279: the server refuses anything above 10 MB; check it before sending. */
const SIGNED_MAX_BYTES = 10 * 1024 * 1024;

/** #297: drop rules mirror the native pickers and the backend `mimes` rules. */
const PDF_ACCEPT = ['application/pdf', '.pdf'];
const DOCUMENT_ACCEPT = ['application/pdf', '.pdf', 'image/png', '.png', 'image/jpeg', '.jpg', '.jpeg'];
const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
const CSV_ACCEPT = ['text/csv', '.csv'];
const CSV_MAX_BYTES = 2 * 1024 * 1024;

/** A 422 carries the server's German reason on `error`; keep it if present. */
const readServerError = (cause: unknown, fallback: string): string => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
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

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createSplitSchema = (storedTotalCents: number | null) => z.object({
    totalCents: z.string().refine((value) => {
        if (value.trim() === '') return true;
        const amount = parseGermanEuroCents(value);
        return amount !== null && amount >= 0;
    }, t`Belegbetrag bitte als gültigen Eurobetrag angeben`),
    positions: z.array(z.object({
        name: z.string().trim().min(1, t`Bitte einen Namen angeben`),
        amountCents: z.string().refine((value) => {
            const amount = parseGermanEuroCents(value);
            return amount !== null && amount > 0;
        }, t`Betrag bitte als gültigen Eurobetrag angeben`),
        businessShare: z.string().refine((value) => {
            const share = Number(value);
            return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
        }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
        usefulLifeYears: z.string().refine((value) => {
            const years = Number(value);
            return value.trim() !== '' && Number.isInteger(years) && years >= 1 && years <= 50;
        }, t`Nutzungsdauer in ganzen Jahren von 1 bis 50 angeben`),
        label: z.string(),
    })).min(1, t`Mindestens eine Position angeben`),
}).superRefine((values, context) => {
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

const emptySplitPosition = () => ({name: '', amountCents: '', businessShare: '100', usefulLifeYears: '', label: ''});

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
}

/**
 * #59/#102: the split/merge editor. The overview only shows the compact split
 * state; the full form lives behind the row's action in its own dialog, so a
 * receipt row stays one line high.
 */
function DocumentPositions({doc, groups}: DocumentPositionsProps) {
    const [message, setMessage] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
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
        defaultValues: {totalCents: '', positions: [emptySplitPosition()]},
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

    // #235: sorted render copy; the group list elsewhere keeps its API order.
    const sortedGroups = sortGerman(groups, (group) => group.name);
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
                positions: values.positions.map((position) => ({
                    name: position.name.trim(),
                    // The schema has already rejected everything but a positive
                    // whole-cent amount; the fallback only narrows `null` for TS.
                    amount_cents: parseGermanEuroCents(position.amountCents) ?? 0,
                    business_share: Number(position.businessShare),
                    useful_life_years: Number(position.usefulLifeYears),
                    label: position.label.trim() === '' ? null : position.label.trim(),
                    method: 'linear',
                })),
            });
            reset({totalCents: '', positions: [emptySplitPosition()]});
            const count = values.positions.length;
            setMessage(t`Der Beleg wurde in ${count} Positionen aufgeteilt.`);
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
        setBusy(true);
        setMessage(null);
        try {
            await deleteEaDocumentPosition(position.id);
            const name = position.asset_name;
            setMessage(t`Die Position ${name} wurde entfernt.`);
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
                                    onClick={() => void onRemove(position)}>
                                    <Trans>Position entfernen</Trans>
                                </button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}

            {alreadySplit && (
                <p className="text-sm opacity-70">
                    <Trans>Dieser Beleg ist bereits aufgeteilt. Entfernen Sie zuerst die Positionen, um ihn erneut zu splitten.</Trans>
                </p>
            )}
            {/* #261: die Aufteilung erzeugt Anlagegüter — keine Position ohne AfA. */}
            <p className="text-sm opacity-70" data-testid="ea-document-asset-split-hint">
                <Trans>Jede Position wird ein eigenes Anlagegut mit eigener Nutzungsdauer.</Trans>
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
                    {fields.map((field, index) => (
                        <div key={field.id} className="rounded-box border border-base-300 p-2 space-y-2"
                            data-testid={`ea-document-position-${index}`}>
                            <label className="form-control">
                                <span className="label-text"><Trans>Name</Trans></span>
                                <input type="text" className="input input-bordered input-sm" required
                                    {...register(`positions.${index}.name`)}/>
                                {errors.positions?.[index]?.name && showError(touchedFields.positions?.[index]?.name) && (
                                    <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.name?.message}</span>
                                )}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Betrag (€)</Trans></span>
                                <input type="text" inputMode="decimal" className="input input-bordered input-sm" required
                                    {...register(`positions.${index}.amountCents`)}/>
                                {errors.positions?.[index]?.amountCents && showError(touchedFields.positions?.[index]?.amountCents) && (
                                    <span className="text-error-strong text-xs mt-1">{errors.positions[index]?.amountCents?.message}</span>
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
                    ))}
                    {overAllocated && (
                        <p className="text-error-strong text-sm" role="alert"
                           data-testid="ea-document-positions-overallocation">
                            <Trans>Die Positionen überschreiten den Belegbetrag</Trans>
                        </p>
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

            <div className="form-actions">
                <label className="form-control">
                    <span className="label-text"><Trans>Beleg einer Gruppe zuordnen</Trans></span>
                    <select className="select select-bordered select-sm" value={groupSelection}
                        disabled={busy}
                        data-testid="ea-document-group-select"
                        onChange={(event) => setGroupSelection(event.target.value)}>
                        <option value=""><Trans>Gruppe wählen</Trans></option>
                        {sortedGroups.map((group) => (
                            <option key={group.id} value={group.id}>{group.name}</option>
                        ))}
                    </select>
                </label>
                <button type="button" className="btn btn-outline btn-sm"
                    disabled={busy || groupSelection === ''}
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
    const name = doc.original_name;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-document-positions-dialog"
                 className="max-h-dvh w-full max-w-2xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId={titleId}
                    headingLevel="h3"
                    title={<Trans>Auf Anlagegüter aufteilen: {name}</Trans>}
                    onClose={onClose}
                />
                <DocumentPositions doc={doc} groups={groups}/>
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

export default function EaDocumentsPanel({
    year, month, visibleDocuments, scopeLabel, isYearScope, onScopeChange,
}: Props) {
    const documents = useEaDocuments(year);
    const groups = useEaAssetGroups();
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
    const [file, setFile] = useState<File | null>(null);
    // The month is a required field and follows the cockpit selection; a
    // changed month must not leave a stale value in the upload form.
    const [uploadMonth, setUploadMonth] = useState(month);
    if (uploadMonth !== month) setUploadMonth(month);
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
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
    // #223: Jahresdokumente have no month; the disabled field says why.
    const correctionMonthUnavailable = correctionKind === 'assets' || correctionKind === 'annual';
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
    const fileInputId = useId();
    const csvInputId = useId();
    const deleteDialogTitleId = useId();
    const correctionMonthReasonId = useId();

    const submit = async (values: UploadFormValues) => {
        if (!file || isSaving) return;
        setIsSaving(true);
        setSaveError(null);

        try {
            const {document, ocr} = await uploadEaDocument({
                file,
                year,
                month: uploadMonth,
                receipt_no: values.receiptNo.trim(),
            });
            // Der Beleg ist gespeichert, auch wenn OCR nichts lesen konnte.
            setOcrAnalyses((previous) => ({...previous, [document.id]: ocr}));
            setFile(null);
            resetUpload({receiptNo: ''});
            void documents.mutate();
        } catch (cause) {
            setSaveError(readServerError(
                cause,
                t`Der Beleg konnte nicht hochgeladen werden. Prüfen Sie die Datei und die Belegnummer und versuchen Sie es erneut.`,
            ));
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
        } catch {
            setCsvError(t`Der CSV-Import ist fehlgeschlagen. Prüfen Sie die Datei und versuchen Sie es erneut.`);
        } finally {
            setIsImporting(false);
        }
    };

    const createCorrection = async () => {
        if (isCreatingCorrection) return;
        setIsCreatingCorrection(true);
        setCorrectionError(null);
        setCorrectionDocId(null);

        try {
            const payload: EaCorrectionPayload = correctionKind === 'assets' || correctionKind === 'annual'
                ? {kind: correctionKind, year}
                : {kind: correctionKind, year, month: correctionMonth};
            const {document} = await createEaCorrectionDocument(payload);
            setCorrectionDocId(document.id);
            void documents.mutate();
        } catch {
            setCorrectionError(t`Das Korrektur-PDF konnte nicht erstellt werden. Prüfen Sie die Auswahl und versuchen Sie es erneut.`);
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

        if (fileToUpload.size > SIGNED_MAX_BYTES) {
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
    const deleteName = deleteTarget?.original_name ?? '';
    const deleteLinkedCount = deleteTarget?.linked_entry_ids.length ?? 0;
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

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Belege</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Belege bleiben privat gespeichert. Jede Betriebsausgabe sollte über eine Belegnummer auffindbar sein.</Trans>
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
                    <p className="opacity-70 mt-4">
                        <Trans>Noch keine Belege hinterlegt. Laden Sie unten die erste Datei hoch.</Trans>
                    </p>
                ) : (
                    <>
                        {/* #229: overflow-x-auto alone has no affordance on macOS;
                            the standing hint names the cut-off action column. */}
                        <p className="mt-4 flex items-center gap-1 text-xs opacity-70"
                           data-testid="ea-documents-scroll-hint">
                            <span className="iconify mdi--chevron-right" aria-hidden="true"/>
                            <Trans>Tabelle horizontal scrollen, um alle Aktionen zu sehen.</Trans>
                        </p>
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
                                    {items.map((document) => {
                                        const name = document.original_name;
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

                                        return (
                                            <tr key={document.id} data-testid={`ea-document-row-${document.id}`}>
                                                <td>
                                                    {name}
                                                    {isImageDocument(document) && (
                                                        <img
                                                            src={eaDocumentPreviewUrl(document.id)}
                                                            alt={t`Belegvorschau ${name}`}
                                                            loading="lazy"
                                                            className="mt-1 h-16 w-16 rounded-box border border-base-300 object-cover"
                                                        />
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
                                                <td>{document.month ?? '—'}</td>
                                                <td>{formatSize(document.size_bytes)}</td>
                                                <td>
                                                    {document.status === 'uploaded' ? <Trans>Hochgeladen</Trans>
                                                        : document.status === 'unsigned' ? <Trans>Unsigniert</Trans>
                                                            : document.status === 'signed' ? <Trans>Signiert</Trans>
                                                                : document.status}
                                                </td>
                                                <td>
                                                    <SignedCell
                                                        document={document}
                                                        uploaded={signedDocs[document.id]}
                                                        failure={signedErrors[document.id]}
                                                        busy={signedBusyId === document.id}
                                                        onUpload={(id, chosen) => void uploadSigned(id, chosen)}
                                                    />
                                                </td>
                                                <td>
                                                    <div className="flex flex-wrap gap-1">
                                                        <button type="button" className="btn btn-ghost btn-xs"
                                                            onClick={() => setPreviewTargetId(document.id)}>
                                                            <Trans>Vorschau</Trans>
                                                        </button>
                                                        <a className="btn btn-ghost btn-xs" href={eaDocumentDownloadUrl(document.id)}
                                                           aria-label={t`Dokument öffnen`}>
                                                            <span className="iconify mdi--open-in-new" aria-hidden="true"/>
                                                            <Trans>Öffnen</Trans>
                                                        </a>
                                                        <button type="button" className="btn btn-ghost btn-xs"
                                                            disabled={ocrBusyId === document.id}
                                                            onClick={() => void runOcr(document.id)}>
                                                            <Trans>OCR-Hinweise</Trans>
                                                        </button>
                                                        <button type="button" className="btn btn-ghost btn-xs"
                                                            onClick={() => requestDelete(document)}>
                                                            {/* #230: deleting the file is "Löschen", in
                                                                the row and in the dialog. */}
                                                            <Trans>Löschen</Trans>
                                                        </button>
                                                    </div>
                                                </td>
                                                <td>
                                                    <div className="flex flex-col items-start gap-1">
                                                        <span className="text-xs whitespace-nowrap opacity-70">
                                                            {allocation.totalCents === null
                                                                ? <Trans>Beleg — · nicht zugeordnet</Trans>
                                                                : <Trans>Beleg {totalLabel} · verteilt {allocated} · offen {remaining}</Trans>}
                                                        </span>
                                                        <button type="button" className="btn btn-ghost btn-xs"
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
                                className="peer sr-only"
                                onChange={(event) => setFile(event.target.files?.[0] ?? null)} required/>
                            <label
                                htmlFor={fileInputId}
                                className="btn btn-outline btn-sm w-full cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                                <Trans>Datei auswählen</Trans>
                            </label>
                            <DocumentDropZone
                                testId="ea-document-upload-dropzone"
                                accept={DOCUMENT_ACCEPT}
                                maxBytes={DOCUMENT_MAX_BYTES}
                                onFile={setFile}
                                hint={<Trans>PDF, PNG oder JPEG, max. 10 MB — gespeichert wird erst über „Hochladen".</Trans>}
                                className="mt-2 w-full"
                            />
                            <span className="text-sm opacity-70 mt-1" aria-live="polite">
                                {file ? file.name : <Trans>Keine Datei ausgewählt</Trans>}
                            </span>
                            {uploadSubmitted && file === null && (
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

                    {saveError && (
                        <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                    )}

                    <div className="form-actions mt-4">
                        <button type="submit" data-testid="ea-document-upload-submit"
                                className="btn btn-primary btn-sm"
                                disabled={!uploadIsValid || file === null || isSaving}>
                            <Trans>Hochladen</Trans>
                        </button>
                        {(!uploadIsValid || file === null) && (
                            <p className="text-sm opacity-70 mt-2">
                                <Trans>Wählen Sie eine Datei und tragen Sie Monat sowie Belegnummer ein.</Trans>
                            </p>
                        )}
                    </div>
                </form>

                <div className="divider my-4"/>

                <h3 className="font-semibold"><Trans>CSV-Import</Trans></h3>
                <p className="text-sm opacity-70">
                    <Trans>Buchungen aus einer CSV-Datei in den gewählten Monat importieren. Bereits vorhandene Zeilen werden übersprungen.</Trans>
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 items-end">
                    <div className="form-control">
                        <span className="label-text"><Trans>CSV-Datei</Trans></span>
                        <input
                            id={csvInputId}
                            type="file"
                            accept=".csv,text/csv"
                            className="peer sr-only"
                            onChange={(event) => setCsvFile(event.target.files?.[0] ?? null)}
                        />
                        <label
                            htmlFor={csvInputId}
                            className="btn btn-outline btn-sm w-full cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary"
                        >
                            <Trans>CSV-Datei auswählen</Trans>
                        </label>
                        <DocumentDropZone
                            testId="ea-csv-upload-dropzone"
                            accept={CSV_ACCEPT}
                            maxBytes={CSV_MAX_BYTES}
                            onFile={setCsvFile}
                            hint={<Trans>CSV, max. 2 MB — importiert wird erst über „CSV importieren".</Trans>}
                            className="mt-2 w-full"
                        />
                        <span className="text-sm opacity-70 mt-1" aria-live="polite">
                            {csvFile ? csvFile.name : <Trans>Keine CSV-Datei ausgewählt</Trans>}
                        </span>
                    </div>
                    <div className="form-actions">
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void importCsv()}
                            disabled={!csvFile || isImporting}>
                            <Trans>CSV importieren</Trans>
                        </button>
                    </div>
                </div>

                {csvMessage && <p className="alert alert-success mt-3" role="status">{csvMessage}</p>}
                {csvError && <p className="alert alert-error mt-3" role="alert">{csvError}</p>}
                {csvResult && csvResult.duplicate_rows.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm" aria-label={t`Übersprungene Duplikate`}>
                        {csvResult.duplicate_rows.map(({line, receipt_no, message}) => (
                            <li key={`${line}-${receipt_no}`}>
                                <Trans>Zeile {line}: {message}</Trans>
                            </li>
                        ))}
                    </ul>
                )}
                {csvResult && csvResult.errors.length > 0 && (
                    <ul className="mt-2 space-y-1 text-sm text-error-strong" aria-label={t`Importfehler`}>
                        {csvResult.errors.map(({line, message}) => (
                            <li key={`${line}-${message}`}>
                                <Trans>Zeile {line}: {message}</Trans>
                            </li>
                        ))}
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
                    <div className="form-actions">
                        <button type="button" className="btn btn-primary btn-sm"
                            onClick={() => void createCorrection()} disabled={isCreatingCorrection}>
                            <Trans>Korrektur-PDF erstellen</Trans>
                        </button>
                    </div>
                </div>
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
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                        <div role="dialog" aria-modal="true" aria-labelledby={deleteDialogTitleId}
                             data-testid="ea-document-delete-dialog"
                             className="max-h-dvh w-full max-w-lg overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                            <h3 id={deleteDialogTitleId} className="text-xl font-semibold">
                                <Trans>Beleg löschen?</Trans>
                            </h3>
                            <p className="mt-2">
                                <Trans>Sie löschen „{deleteName}“ dauerhaft. Die Datei wird vom Server entfernt; das lässt sich nicht rückgängig machen.</Trans>
                            </p>
                            <p className="mt-2 text-sm">
                                {deleteLinkedCount === 0 ? (
                                    <Trans>Dieser Beleg ist mit keiner Buchung verknüpft. Das Löschen entfernt nur die Datei.</Trans>
                                ) : (
                                    <Trans>Dieser Beleg ist mit <Plural value={deleteLinkedCount} one="# Buchung" other="# Buchungen"/> verknüpft. Nach dem Löschen fehlt diesen Buchungen der Nachweis; Signatur und Monatsbericht des Monats können deshalb abgelehnt werden.</Trans>
                                )}
                            </p>

                            {deleteFailure && (
                                <div className="alert alert-error mt-4" role="alert">
                                    <span>{deleteFailure.error}</span>
                                    <span>{deleteFailure.action}</span>
                                </div>
                            )}

                            <div className="form-actions mt-6">
                                <button type="button" className="btn btn-ghost btn-sm"
                                    onClick={cancelDelete} disabled={isDeleting}>
                                    <Trans>Abbrechen</Trans>
                                </button>
                                <button type="button" className="btn btn-error btn-sm"
                                    onClick={() => void confirmDelete()} disabled={isDeleting}>
                                    <Trans>Beleg löschen</Trans>
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
