import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Plural, Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatLocaleDate } from '../../../logic/utils';
import {
    EUR_MONTHS,
    prepareEaClosing,
    useEaDocuments,
    useEaMonth,
    useEaSignatures,
    type EaDocument,
    type EaMonthLine,
} from '../../../logic/useEa';
import {monthPdfFailure} from '../../../logic/eaMonthlySignatureUpload';
import {
    signAllEaSignatures,
    useEaSignatureBatchPreview,
    type EaSignatureBatchResult,
    type EaSignatureBatchSkipped,
} from '../../../logic/eaSignatureBatchApi';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import EaSignatureDialog from './EaSignatureDialog';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    year: number;
    month: number;
    /** Tab navigation offered by the 422 guidance inside the dialog. */
    onOpenReceipts?: () => void;
    onOpenMonth?: () => void;
}

const isTestProvider = (provider: string): boolean => provider.toLowerCase().includes('test');

/** Same German mapping as the month panel (`none`, `pending`, `signed`, `failed`). */
function signatureStatusLabel(status: string): string {
    switch (status) {
        case 'signed': return t`vorhanden`;
        case 'pending': return t`ausstehend`;
        case 'failed': return t`fehlgeschlagen`;
        case 'none': return t`keine`;
        default: return t`unbekannt`;
    }
}

/** `signed_at` is an ISO timestamp; the overview shows the German calendar date. */
function signedAtLabel(value: string | null): string {
    if (value === null) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '—' : formatLocaleDate(date);
}

const monthName = (month: number): string => EUR_MONTHS[month - 1] ?? String(month);

/** German label for a stored provider code; unknown providers keep their name. */
function signatureProviderLabel(provider: string): string {
    switch (provider) {
        case 'signaturdienst': return t`Signaturdienst`;
        case 'test-signaturdienst': return t`Test-Signaturdienst`;
        default: return provider;
    }
}

/**
 * MS-02: the API answers `sign-all` skips with English reason codes
 * (`EaSignatureController::plan`); the German UI never shows a bare code —
 * only the unknown-code fallback names it, so a new backend code stays visible.
 */
function batchSkippedReasonLabel(entry: EaSignatureBatchSkipped): string {
    const count = entry.count;
    const reason = entry.reason;
    switch (reason) {
        case 'missing_receipts':
            return count !== undefined
                ? t`unvollständig – ${count} Beleg(e) fehlen`
                : t`unvollständig – Belege fehlen`;
        case 'pending_afa': return t`Abschlussvorbereitung ausstehend`;
        case 'already_signed': return t`bereits signiert`;
        default: return t`Unbekannter Grund (${reason})`;
    }
}

/**
 * D-100: AfA (`AV-…`) and group withdrawals (`GR-…`) are system bookings; their
 * source is the asset plan or the group itself and no receipt document exists
 * for them. Everything else must have a receipt in the same month.
 */
const SYSTEM_RECEIPT_PREFIXES = ['AV-', 'GR-'];

interface MissingReceipts {
    receipts: string[];
    count: number;
}

/**
 * #123: the client-side counterpart of `EaMonthCompletenessService`. The month
 * lines and the already loaded documents of that month are enough to name the
 * gaps before the request. A line without a receipt number has no nameable
 * receipt (the API falls back to its entry id), so the request goes through and
 * the 422 stays the fallback for exactly those bookings.
 */
const missingReceiptsForMonth = (lines: EaMonthLine[], documents: EaDocument[]): MissingReceipts => {
    const known = new Set(
        documents
            .map((document) => document.receipt_no?.trim() ?? '')
            .filter((receiptNo) => receiptNo !== ''),
    );

    const missing = new Set<string>();

    for (const line of lines) {
        const receiptNo = line.receipt_no?.trim() ?? '';
        if (receiptNo === '') continue;
        if (SYSTEM_RECEIPT_PREFIXES.some((prefix) => receiptNo.startsWith(prefix))) continue;
        if (!known.has(receiptNo)) {
            missing.add(receiptNo);
        }
    }

    return {receipts: [...missing].sort(), count: missing.size};
};

/**
 * Built inside the component: a module-scope `t` runs before i18n.activate().
 * The batch dialog only needs the provider and an optional note; the backend
 * derives the months and applies the completeness gate per month.
 */
const createBatchSchema = () => z.object({
    provider: z.string().min(1, t`Bitte einen Anbieter wählen`),
    note: z.string().max(2000, t`Die Notiz darf höchstens 2000 Zeichen enthalten`),
});

type BatchFormValues = z.infer<ReturnType<typeof createBatchSchema>>;

interface BatchDialogProps {
    year: number;
    onClose: () => void;
    /** Called after the server answered; the parent refreshes the signature list. */
    onCompleted: (result: EaSignatureBatchResult, isTest: boolean) => void;
}

/**
 * Small confirmation dialog for `POST /ea/signatures/sign-all`. It never
 * selects months itself: the backend only records complete months up to the
 * current month and leaves already signed months untouched.
 */
function EaSignatureBatchDialog({year, onClose, onCompleted}: BatchDialogProps) {
    const batchSchema = createBatchSchema();
    const preview = useEaSignatureBatchPreview(year);
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const titleId = useId();
    const providerErrorId = `${titleId}-provider-error`;
    const noteErrorId = `${titleId}-note-error`;
    const {register, handleSubmit, control, formState: {errors, isValid, isDirty, touchedFields, isSubmitted}} = useForm<BatchFormValues>({
        resolver: zodResolver(batchSchema),
        defaultValues: {provider: '', note: ''},
        mode: 'onTouched',
    });
    // MS-04/MS-11: Escape, ✕ und „Abbrechen" schließen weder während der
    // Speicherung noch ohne Rückfrage bei getippter Eingabe; nach erfolgreicher
    // Speicherung ruft `submit` `onClose` direkt.
    const requestClose = useGuardedClose(onClose, isDirty);
    const guardedClose = () => {
        if (isSaving) return;
        requestClose();
    };
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: guardedClose});
    // MS-03: blind bestätigen war möglich — der Confirm wartet auf die Vorschau.
    const previewReady = preview.data !== undefined && !preview.isLoading && !preview.error;
    // MS-03: `pending_afa` steht in der Vorschau auf Skip, der Lauf bereitet
    // das Jahr aber zuerst vor (`prepareEaClosing` in `submit`) und der
    // Server plant danach neu — der Monat wird dann erfasst. Er zählt daher
    // in der Vorschau mit und wird als solcher ausgewiesen, statt die Zahl
    // zu unterschreiten.
    const pendingAfaCount = preview.data?.months.filter((entry) => entry.reason === 'pending_afa').length ?? 0;
    const effectivePreviewCount = (preview.data?.count ?? 0) + pendingAfaCount;
    // #99/#123: zeigen erst nach Verlassen des Feldes oder einem Submit-Versuch.
    const showError = (field: keyof BatchFormValues): boolean =>
        touchedFields[field] === true || isSubmitted;
    const provider = useWatch({control, name: 'provider'}) ?? '';

    const submit = async (values: BatchFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setError(null);

        try {
            // #392-F3: die Jahresvorbereitung läuft vor dem Sammellauf —
            // sonst bliebe der Dezember mit offener AfA unsignierbar stehen.
            try {
                await prepareEaClosing(year);
            } catch (cause) {
                setError(monthPdfFailure(
                    cause,
                    t`Die Abschlussvorbereitung konnte vor der Sammelsignatur nicht abgeschlossen werden. Die Sammelsignatur wurde nicht erfasst.`,
                ).message);
                return;
            }

            const result = await signAllEaSignatures({
                year,
                provider: values.provider,
                status: 'signed',
                note: values.note.trim() === '' ? null : values.note.trim(),
            });
            onCompleted(result, isTestProvider(values.provider));
            onClose();
        } catch (cause) {
            setError(cause instanceof Error && cause.message.trim() !== ''
                ? cause.message
                : t`Die Sammelsignatur konnte nicht erfasst werden. Prüfen Sie den Anbieter und versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-h-90dvh max-w-xl overflow-y-auto" role="dialog" aria-modal="true"
                 aria-labelledby={titleId} ref={dialogRef}
                 data-testid="ea-signature-batch-dialog">
                <EaDialogHeader
                    title={<Trans>Alle offenen Monate als signiert erfassen</Trans>}
                    titleId={titleId}
                    titleClassName="card-title text-primary"
                    intro={<Trans>Es werden nur vollständige Monate bis einschließlich des aktuellen Monats im Jahr {year} erfasst. Bereits signierte Monate bleiben unverändert.</Trans>}
                    onClose={guardedClose}
                    closeDisabled={isSaving}
                />

                {/* #251: the plan is visible before the confirmation click. */}
                <div className="mt-3" data-testid="ea-signature-batch-preview">
                    <p className="text-sm font-semibold"><Trans>Betroffene Monate</Trans></p>
                    {preview.isLoading && (
                        <p className="text-sm opacity-70"><Trans>Monatsstatus wird geprüft …</Trans></p>
                    )}
                    {preview.error && (
                        <p className="text-sm text-error-strong" role="alert">
                            <Trans>Die Monatsliste konnte nicht geladen werden. Bitte schließen Sie den Dialog und öffnen Sie ihn erneut.</Trans>
                        </p>
                    )}
                    {preview.data && (
                        <>
                            <ul className="mt-1 space-y-1 text-sm">
                                {preview.data.months.map((entry) => {
                                    const missingCount = entry.count ?? 0;
                                    return (
                                        <li key={entry.month} className="flex justify-between gap-3"
                                            data-testid={`ea-signature-batch-month-${entry.month}`}>
                                            <span>{EUR_MONTHS[entry.month - 1] ?? entry.month} {year}</span>
                                            <span className="opacity-70">
                                                {entry.action === 'create'
                                                    ? t`offen – wird als signiert erfasst`
                                                    : entry.reason === 'already_signed'
                                                        ? t`bereits signiert – bleibt unverändert`
                                                        : entry.reason === 'pending_afa'
                                                            ? t`Abschlussvorbereitung ausstehend – wird vorbereitet und dann erfasst`
                                                            : t`unvollständig – ${missingCount} Beleg(e) fehlen`}
                                            </span>
                                        </li>
                                    );
                                })}
                            </ul>
                            <p className="text-sm font-semibold mt-1" data-testid="ea-signature-batch-preview-count">
                                <Plural value={effectivePreviewCount} one="# Monat wird als signiert erfasst." other="# Monate werden als signiert erfasst."/>
                            </p>
                        </>
                    )}
                </div>

                {/* MS-01: der Batch erfasst nur Metadaten — kein PDF, kein Abschluss. */}
                <p className="text-sm mt-3" data-testid="ea-signature-batch-explanation">
                    <Trans>Es wird nur die bereits erfolgte Signatur erfasst (Anbieter, Status und Notiz). Es wird keine PDF hochgeladen und kein Monat abgeschlossen. Die signierte Monats-PDF laden Sie anschließend je Monat über „Monat signieren“ in der Monatsübersicht hoch.</Trans>
                </p>

                <form onSubmit={handleSubmit((values) => void submit(values))} className="mt-4" noValidate>
                    <div className="grid grid-cols-1 gap-4">
                        <label className="form-control">
                            <span className="label-text"><Trans>Anbieter</Trans></span>
                            <select className="select select-bordered" {...register('provider')} required
                                    aria-invalid={showError('provider') && errors.provider ? true : undefined}
                                    aria-describedby={showError('provider') && errors.provider ? providerErrorId : undefined}>
                                <option value=""><Trans>Bitte wählen</Trans></option>
                                <option value="signaturdienst"><Trans>Signaturdienst</Trans></option>
                                <option value="test-signaturdienst"><Trans>Test-Signaturdienst</Trans></option>
                            </select>
                            {showError('provider') && errors.provider && (
                                <span className="text-error-strong text-xs mt-1" id={providerErrorId}>{errors.provider.message}</span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Notiz</Trans></span>
                            <input type="text" className="input input-bordered" maxLength={2000}
                                   aria-invalid={showError('note') && errors.note ? true : undefined}
                                   aria-describedby={showError('note') && errors.note ? noteErrorId : undefined}
                                   {...register('note')}/>
                            {showError('note') && errors.note && (
                                <span className="text-error-strong text-xs mt-1" id={noteErrorId}>{errors.note.message}</span>
                            )}
                        </label>
                    </div>

                    {provider.toLowerCase().includes('test') && (
                        <div className="alert alert-warning mt-4" role="status">
                            <span><Trans>Testanbieter: Die erfassten Signaturen sind als Testsignaturen gekennzeichnet und ersetzen keine rechtsverbindliche Signatur.</Trans></span>
                        </div>
                    )}

                    {error && (
                        <div className="alert alert-error mt-4" role="alert" data-testid="ea-signature-batch-error">
                            <span>{error}</span>
                        </div>
                    )}

                    {!previewReady && (
                        <p className="text-sm text-warning-strong mt-4" role="status" data-testid="ea-signature-batch-preview-hint">
                            {preview.error
                                ? <Trans>Die Monatsliste konnte nicht geladen werden. Bestätigen ist erst nach erfolgreichem Laden möglich.</Trans>
                                : <Trans>Die Monatsliste wird geladen. Bestätigen ist erst nach dem Laden möglich.</Trans>}
                        </p>
                    )}

                    <div className="form-actions sticky bottom-0 mt-6 bg-base-100 pt-3 pb-1">
                        <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0" onClick={guardedClose} disabled={isSaving}>
                            <Trans>Abbrechen</Trans>
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm min-h-11 md:min-h-0" disabled={!isValid || isSaving || !previewReady}
                                aria-busy={isSaving} data-testid="ea-signature-batch-confirm">
                            {isSaving
                                ? <><span className="loading loading-spinner loading-sm" aria-hidden="true"/><Trans>Signaturen werden erfasst …</Trans></>
                                : <Trans>Alle offenen Monate als signiert erfassen</Trans>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}

export default function EaSignaturePanel({year, month, onOpenReceipts, onOpenMonth}: Props) {
    const signatures = useEaSignatures(year);
    const documents = useEaDocuments(year);
    const monthData = useEaMonth(year, month);
    const [isDialogOpen, setIsDialogOpen] = useState(false);
    const [isBatchDialogOpen, setIsBatchDialogOpen] = useState(false);
    // MS-15: Erfolgskontext (Jahr/Monat) mitführen — ein Banner aus einem
    // anderen Jahr/Monat darf nach einem Wechsel nicht weiterlaufen.
    const [lastWasTest, setLastWasTest] = useState<{year: number; month: number} | null>(null);
    const [batchResult, setBatchResult] = useState<{result: EaSignatureBatchResult; isTest: boolean; year: number} | null>(null);

    const signed = (isTest: boolean) => {
        setLastWasTest(isTest ? {year, month} : null);
        // MS-15: eine spätere Einzelsignatur ersetzt den Batch-Kontext.
        setBatchResult(null);
        void signatures.mutate();
    };

    const batchSigned = (result: EaSignatureBatchResult, isTest: boolean) => {
        setBatchResult({result, isTest, year});
        setLastWasTest(null);
        void signatures.mutate();
    };

    const visibleBatchResult = batchResult !== null && batchResult.year === year ? batchResult : null;
    const showLastWasTest = lastWasTest !== null && lastWasTest.year === year && lastWasTest.month === month;

    if (signatures.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Signaturen werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (signatures.error || !signatures.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Signaturen nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Die Signaturen konnten nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie die Liste erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0" onClick={() => void signatures.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const items = signatures.data.signatures;
    const availableDocuments = documents.data?.documents ?? [];
    // #123: only a fully loaded month and document list can prove a gap; a
    // pending request would otherwise look like "nothing is documented".
    const monthCompleteness = documents.data !== undefined && monthData.data !== undefined
        ? missingReceiptsForMonth(
            monthData.data.lines,
            documents.data.documents.filter((document) => document.month === month),
        )
        : null;

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 className="card-title text-primary"><Trans>Signatur</Trans></h2>
                        <p className="text-sm opacity-70">
                            <Trans>Erfasste Signaturen werden hier je Monat festgehalten. Die manuelle Erfassung dokumentiert nur; der Abschluss erfordert den Upload der signierten Monats-PDF über „Monat signieren" in der Monatsübersicht. Testanbieter sind gekennzeichnet und ersetzen keine rechtsverbindliche Signatur.</Trans>
                        </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                        <button type="button" className="btn btn-sm min-h-11 md:min-h-0"
                                data-testid="ea-signature-batch-open"
                                onClick={() => {
                                    setBatchResult(null);
                                    setIsBatchDialogOpen(true);
                                }}>
                            <Trans>Alle offenen Monate als signiert erfassen</Trans>
                        </button>
                        <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0"
                                data-testid="ea-signature-open"
                                onClick={() => setIsDialogOpen(true)}>
                            <Trans>Signatur erfassen</Trans>
                        </button>
                        {onOpenReceipts && (
                            <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0"
                                    data-testid="ea-signature-open-receipts"
                                    onClick={onOpenReceipts}>
                                <Trans>Zu den Belegen</Trans>
                            </button>
                        )}
                    </div>
                </div>

                {visibleBatchResult && (
                    <div className="alert alert-success mt-4" role="status" data-testid="ea-signature-batch-result">
                        <div>
                            <p className="font-semibold">
                                <Plural value={visibleBatchResult.result.count} one="# Signatur erfasst." other="# Signaturen erfasst."/>
                            </p>
                            <p className="text-sm"><Trans>Bereits signierte Monate blieben unverändert.</Trans></p>
                            {visibleBatchResult.isTest && (
                                <p className="text-sm">
                                    <Trans>Testanbieter: Diese Signaturen ersetzen keine rechtsverbindliche Signatur.</Trans>
                                </p>
                            )}
                            {visibleBatchResult.result.skipped.length > 0 && (
                                <div className="mt-2">
                                    <p className="text-sm font-semibold"><Trans>Übersprungene Monate:</Trans></p>
                                    <ul className="text-sm list-disc list-inside">
                                        {visibleBatchResult.result.skipped.map((entry) => (
                                            <li key={`${entry.month}-${entry.reason}`}>
                                                {monthName(entry.month)}: {batchSkippedReasonLabel(entry)}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {showLastWasTest && (
                    <div className="alert alert-warning mt-4" role="status">
                        <span><Trans>Testmodus: Die zuletzt erfasste Signatur dient nur zur Erprobung.</Trans></span>
                    </div>
                )}

                {items.length === 0 ? (
                    <p className="opacity-70 mt-4">
                        <Trans>Noch keine Signaturen erfasst. Erfassen Sie die vorhandene Signatur eines Monats über die Schaltfläche „Signatur erfassen“.</Trans>
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-4">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Monat</Trans></th>
                                    <th><Trans>Anbieter</Trans></th>
                                    <th><Trans>Status</Trans></th>
                                    <th><Trans>Signiert am</Trans></th>
                                    <th><Trans>Notiz</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {items.map((signature) => (
                                    <tr key={signature.id}>
                                        <td>{monthName(signature.month)}</td>
                                        <td>
                                            {signatureProviderLabel(signature.provider)}
                                            {isTestProvider(signature.provider) && (
                                                <span className="badge badge-warning ml-2"><Trans>Test</Trans></span>
                                            )}
                                        </td>
                                        <td>{signatureStatusLabel(signature.status)}</td>
                                        <td>{signedAtLabel(signature.signed_at)}</td>
                                        <td>{signature.note ?? '—'}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}

                {isDialogOpen && (
                    <EaSignatureDialog
                        year={year}
                        month={month}
                        documents={availableDocuments}
                        missingReceipts={monthCompleteness !== null && monthCompleteness.count > 0 ? monthCompleteness : null}
                        onClose={() => setIsDialogOpen(false)}
                        onSigned={signed}
                        onOpenReceipts={onOpenReceipts}
                        onOpenMonth={onOpenMonth}
                    />
                )}

                {isBatchDialogOpen && (
                    <EaSignatureBatchDialog
                        year={year}
                        onClose={() => setIsBatchDialogOpen(false)}
                        onCompleted={batchSigned}
                    />
                )}
            </div>
        </div>
    );
}
