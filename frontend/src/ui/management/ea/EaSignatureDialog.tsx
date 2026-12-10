import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
    createEaSignature,
    EUR_MONTHS,
    prepareEaClosing,
    type EaDocument,
} from '../../../logic/useEa';
import {monthPdfFailure} from '../../../logic/eaMonthlySignatureUpload';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { sortGerman } from '../../../logic/sortGerman';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    year: number;
    month: number;
    documents: EaDocument[];
    /**
     * #123: client-side completeness pre-check of the month, derived by the
     * panel from the loaded month data and documents. The API stays the
     * fallback for everything the browser cannot see (e.g. warehouse rows).
     */
    missingReceipts?: {receipts: string[]; count: number} | null;
    onClose: () => void;
    /** Called after the server accepted the record; `isTest` marks a test provider. */
    onSigned: (isTest: boolean) => void;
    onOpenReceipts?: () => void;
    onOpenMonth?: () => void;
}

/** Built inside the component: a module-scope `t` runs before i18n.activate(). */
const createSchema = () => z.object({
    provider: z.string().min(1, t`Bitte einen Anbieter wählen`),
    documentId: z.string(),
    note: z.string().max(2000, t`Die Notiz darf höchstens 2000 Zeichen enthalten`),
});

type FormValues = z.infer<ReturnType<typeof createSchema>>;

/**
 * #249: `original_name` alone is not an identifier — four internal expense vouchers with the
 * same filename are indistinguishable. The receipt number is the first
 * disambiguator; equal labels then get the month/year and, only if that is
 * still equal, the document id. The option `value` always stays the document id.
 */
const documentOptionLabels = (documents: EaDocument[]): Map<number, string> => {
    const base = new Map<number, string>();
    const baseCounts = new Map<string, number>();
    for (const document of documents) {
        const receiptNo = document.receipt_no?.trim() ?? '';
        const label = receiptNo === ''
            ? document.original_name
            : `${document.original_name} · ${receiptNo}`;
        base.set(document.id, label);
        baseCounts.set(label, (baseCounts.get(label) ?? 0) + 1);
    }

    const labels = new Map<number, string>();
    const used = new Set<string>();
    for (const document of documents) {
        const initial = base.get(document.id) ?? document.original_name;
        const month = document.month === null ? '—' : String(document.month).padStart(2, '0');
        let label = (baseCounts.get(initial) ?? 0) > 1
            ? `${initial} · ${month}/${document.year}`
            : initial;
        if (used.has(label)) label = `${label} · Beleg ${document.id}`;
        used.add(label);
        labels.set(document.id, label);
    }
    return labels;
};

interface CompletenessFailure {
    message: string;
    missing: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the substantive 422 body of the completeness gate out of
 * `ApiError.info`. `handleApiError` prefers the short `error` field, which
 * would hide the actionable `message` (count plus internal-expense guidance), so the
 * dialog reads the body itself and only falls back to the generic text for
 * everything else.
 */
const readCompletenessFailure = (cause: unknown): CompletenessFailure | null => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (!isRecord(info)) return null;

    const {message, count, missing_receipts: missingReceipts} = info;
    if (typeof message !== 'string' || message.trim() === '') return null;
    // #392-F3: auch das AfA-Gate (ohne fehlende Belege) zeigt seine Meldung.
    if (typeof count !== 'number' && !Array.isArray(missingReceipts) && info.pending_afa !== true) return null;

    const missing = Array.isArray(missingReceipts)
        ? missingReceipts
            .filter((value): value is string | number => typeof value === 'string' || typeof value === 'number')
            .map(String)
        : [];

    return {message, missing};
};

/**
 * The same German sentence the API answers with (#91): the pre-check must name
 * the month, the count and the missing receipt numbers, not just a generic
 * hint. `07/` uses the API's zero-padded month format.
 */
const buildPrecheckFailure = (year: number, month: number, missing: string[], count: number): CompletenessFailure => {
    const monthKey = `${String(month).padStart(2, '0')}/${year}`;
    return {
        message: t`Der Monat ${monthKey} ist unvollständig: ${count} Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor der Signatur.`,
        missing,
    };
};

export default function EaSignatureDialog({
    year,
    month,
    documents,
    missingReceipts = null,
    onClose,
    onSigned,
    onOpenReceipts,
    onOpenMonth,
}: Props) {
    const schema = createSchema();
    const [isSaving, setIsSaving] = useState(false);
    const [failure, setFailure] = useState<CompletenessFailure | null>(null);
    const [genericError, setGenericError] = useState<string | null>(null);
    const titleId = useId();
    const providerErrorId = `${titleId}-provider-error`;
    const noteErrorId = `${titleId}-note-error`;
    const {register, handleSubmit, control, formState: {errors, isDirty, touchedFields, isSubmitted, isValid}} = useForm<FormValues>({
        resolver: zodResolver(schema),
        defaultValues: {provider: '', documentId: '', note: ''},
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
    // #99: Fehler erst nach Berühren/Verlassen oder einem Submit-Versuch.
    const showError = (field: keyof FormValues): boolean =>
        touchedFields[field] === true || isSubmitted;
    const provider = useWatch({control, name: 'provider'}) ?? '';
    // #235: sorted render copy; the documents prop keeps its API order.
    const sortedDocuments = sortGerman(documents, (document) => document.original_name);
    const optionLabels = documentOptionLabels(sortedDocuments);
    const monthLabel = EUR_MONTHS[month - 1] ?? String(month);
    const missingList = failure ? failure.missing.join(', ') : '';

    const submit = async (values: FormValues) => {
        if (isSaving) return;

        // #123: if the already loaded data already proves an incomplete month,
        // say so before the request; the API stays the fallback for the rest.
        if (missingReceipts !== null && missingReceipts.count > 0) {
            setGenericError(null);
            setFailure(buildPrecheckFailure(year, month, missingReceipts.receipts, missingReceipts.count));
            return;
        }

        setIsSaving(true);
        setFailure(null);
        setGenericError(null);

        try {
            // #392-F3: die Abschlussvorbereitung läuft vor der Signatur —
            // sonst sperrt ein signierter Dezember die AfA für immer.
            // Schlägt sie fehl (409), wird nicht signiert und der deutsche
            // Servergrund erscheint hier.
            try {
                await prepareEaClosing(year, month);
            } catch (cause) {
                setGenericError(monthPdfFailure(
                    cause,
                    t`Die Abschlussvorbereitung konnte vor der Signatur nicht abgeschlossen werden. Die Signatur wurde nicht erfasst.`,
                ).message);
                return;
            }

            const result = await createEaSignature({
                year,
                month,
                ea_document_id: values.documentId === '' ? null : Number(values.documentId),
                provider: values.provider,
                status: 'signed',
                note: values.note.trim() === '' ? null : values.note.trim(),
            });
            onSigned(result.is_test);
            onClose();
        } catch (error) {
            const completeness = readCompletenessFailure(error);
            if (completeness) {
                setFailure(completeness);
            } else {
                setGenericError(t`Die Signatur konnte nicht erfasst werden. Prüfen Sie Anbieter und Beleg und versuchen Sie es erneut.`);
            }
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-h-90dvh max-w-2xl overflow-y-auto" role="dialog" aria-modal="true"
                 aria-labelledby={titleId} ref={dialogRef}
                 data-testid="ea-signature-dialog">
                <EaDialogHeader
                    title={<Trans>Signatur für {monthLabel} {year} erfassen</Trans>}
                    titleId={titleId}
                    titleClassName="card-title text-primary"
                    intro={<Trans>Mit dem Bestätigen halten Sie die bereits erfolgte externe Signatur dieses Monats fest. Das Portal erzeugt keine Signatur, sondern dokumentiert die vorhandene.</Trans>}
                    onClose={guardedClose}
                    closeDisabled={isSaving}
                />

                <form onSubmit={handleSubmit((values) => void submit(values))} className="mt-4" noValidate>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
                            <span className="label-text"><Trans>Beleg</Trans></span>
                            <select className="select select-bordered" data-testid="ea-signature-document-select"
                                {...register('documentId')}>
                                <option value="">—</option>
                                {sortedDocuments.map((document) => (
                                    <option key={document.id} value={document.id}>
                                        {optionLabels.get(document.id) ?? document.original_name}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="form-control md:col-span-2">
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
                            <span><Trans>Testanbieter: Diese Erfassung ist als Testsignatur gekennzeichnet und ersetzt keine rechtsverbindliche Signatur.</Trans></span>
                        </div>
                    )}

                    {failure && (
                        <div className="alert alert-error mt-4" role="alert">
                            <div>
                                <p>{failure.message}</p>
                                {failure.missing.length > 0 && (
                                    <p className="text-sm mt-1">
                                        <Trans>Fehlende Belege: {missingList}</Trans>
                                    </p>
                                )}
                                <p className="text-sm mt-1">
                                    <Trans>Ergänzen Sie die fehlenden Belege unter „Belege“ oder erstellen Sie im Monatsabschluss eine interne Ausgabe für Ausgaben ohne externe Rechnung.</Trans>
                                </p>
                                {(onOpenReceipts || onOpenMonth) && (
                                    <div className="flex flex-wrap gap-2 mt-2">
                                        {onOpenReceipts && (
                                            <button type="button" className="btn btn-sm min-h-11 md:min-h-0"
                                                    data-testid="ea-signature-open-receipts"
                                                    onClick={() => {
                                                        onClose();
                                                        onOpenReceipts();
                                                    }}>
                                                <Trans>Belege öffnen</Trans>
                                            </button>
                                        )}
                                        {onOpenMonth && (
                                            <button type="button" className="btn btn-sm min-h-11 md:min-h-0"
                                                    data-testid="ea-signature-open-month"
                                                    onClick={() => {
                                                        onClose();
                                                        onOpenMonth();
                                                    }}>
                                                <Trans>Monatsabschluss öffnen</Trans>
                                            </button>
                                        )}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {genericError && (
                        <div className="alert alert-error mt-4" role="alert"><span>{genericError}</span></div>
                    )}

                    <div className="form-actions sticky bottom-0 mt-6 bg-base-100 pt-3 pb-1">
                        <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0" onClick={guardedClose} disabled={isSaving}>
                            <Trans>Abbrechen</Trans>
                        </button>
                        <button type="submit" className="btn btn-primary btn-sm min-h-11 md:min-h-0" disabled={!isValid || isSaving}
                                aria-busy={isSaving} data-testid="ea-signature-confirm">
                            {isSaving
                                ? <><span className="loading loading-spinner loading-sm" aria-hidden="true"/><Trans>Signatur wird erfasst …</Trans></>
                                : <Trans>Vorhandene Signatur erfassen</Trans>}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
