import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { apiUpload } from '../../../api';
import { formatEuro } from '../../../logic/formatCurrency';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import {
    createEaInvoicePreparation,
    deleteEaInvoicePreparation,
    markEaInvoicePreparationPaid,
    useEaInvoicePreparations,
    useEaNextInvoiceNumber,
    type EaInvoicePreparation,
} from '../../../logic/useEa';
import EaDialogHeader from './EaDialogHeader';
import DocumentDropZone from '../components/DocumentDropZone';
import {
    createPreviewUrl, EA_DOCUMENT_MAX_BYTES, isEaDocumentTooLarge, revokePreviewUrl,
} from '../../../logic/useEaDocumentIntake';
import {documentTooLargeMessage} from '../../../logic/useDocumentDrop';

/** #297: same types as the invoice picker's `accept`. */
const PDF_ACCEPT = ['application/pdf', '.pdf'];

/** #265: der Server meldet einen Doppelbeleg mit genau diesem Text. */
const DUPLICATE_MESSAGE = 'Für diese Rechnungsnummer existiert bereits eine Rechnungsvorbereitung.';

interface Props {
    year: number;
    month: number;
    onClose: () => void;
    onCreated: () => void;
}

interface DateParts {
    year: number;
    month: number;
    day: number;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/** Lokaler Kalendertag als `YYYY-MM-DD`; `toISOString()` würde nach UTC umrechnen. */
const todayIso = (): string => {
    const now = new Date();
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
};

/** `2026-05-01` → `01.05.2026`; ein mitgelieferter Zeitanteil wird ignoriert. */
const formatIsoDate = (value: string): string => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
};

/** Zerlegt ein `<input type="date">`-Datum und weist nicht existente Tage ab. */
const dateParts = (value: string): DateParts | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (year < 2024 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
    }

    const probe = new Date(Date.UTC(year, month - 1, day));
    const isRealDate = probe.getUTCFullYear() === year
        && probe.getUTCMonth() === month - 1
        && probe.getUTCDate() === day;

    return isRealDate ? {year, month, day} : null;
};

/** Euro-Text (deutsches Komma erlaubt) → ganze Cent; null ist ein Feldfehler. */
const amountCentsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    const amount = Number(value.replace(',', '.'));
    if (!Number.isFinite(amount) || amount <= 0) return null;
    const cents = Math.round(amount * 100);
    return Number.isSafeInteger(cents) && cents >= 1 ? cents : null;
};

// Schema-Factory im Component-Body: ein `t`-Makro auf Modulebene würde vor
// i18n.activate() ausgewertet werden und abstürzen (siehe main.tsx).
const createInvoiceSchema = () => z.object({
    invoiceDate: z.string().refine((value) => dateParts(value) !== null,
        t`Bitte ein gültiges Rechnungsdatum wählen`),
    amountEuro: z.string().refine((value) => amountCentsOrNull(value) !== null,
        t`Bitte einen gültigen Rechnungsbetrag über null angeben`),
    note: z.string(),
});

type InvoiceFormValues = z.infer<ReturnType<typeof createInvoiceSchema>>;

const paidBadge = 'badge badge-success';
const unpaidBadge = 'badge badge-warning';

export default function EaInvoiceDialog({year, month, onClose, onCreated}: Props) {
    // #298: die ausgewählte Rechnung wird vor dem Speichern lokal angezeigt.
    const [fileSelection, setFileSelection] = useState<{file: File; previewUrl: string} | null>(null);
    const file = fileSelection?.file ?? null;
    const [sizeError, setSizeError] = useState<string | null>(null);
    const chooseFile = (file: File | null) => {
        // #298: der Picker darf die 10-MiB-Grenze des Drops nicht umgehen.
        if (file !== null && isEaDocumentTooLarge(file)) {
            setSizeError(documentTooLargeMessage(EA_DOCUMENT_MAX_BYTES));
            return;
        }
        setSizeError(null);
        if (fileSelection !== null) revokePreviewUrl(fileSelection.previewUrl);
        setFileSelection(file === null ? null : {file, previewUrl: createPreviewUrl(file)});
    };
    const close = () => {
        if (fileSelection !== null) revokePreviewUrl(fileSelection.previewUrl);
        onClose();
    };
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: close});
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [payingId, setPayingId] = useState<number | null>(null);
    const [payDate, setPayDate] = useState(todayIso);
    const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
    const [rowBusy, setRowBusy] = useState(false);
    const [rowError, setRowError] = useState<string | null>(null);

    const {data, error, isLoading, mutate} = useEaInvoicePreparations(year);
    const preparations: EaInvoicePreparation[] = data?.preparations ?? [];
    const selectedFileName = file === null ? null : file.name;
    const previewTitleName = selectedFileName ?? '';

    const {register, handleSubmit, control, formState: {errors}} = useForm<InvoiceFormValues>({
        resolver: zodResolver(createInvoiceSchema()),
        defaultValues: {
            invoiceDate: `${year}-${pad(month)}-01`,
            amountEuro: '',
            note: '',
        },
        mode: 'onTouched',
    });

    // SWR-Key folgt dem Jahr des Rechnungsdatums: ein Wechsel holt die nächste
    // Nummer dieses Jahres, ohne etwas zu reservieren.
    const invoiceDate = useWatch({control, name: 'invoiceDate'}) ?? '';
    const numberYear = dateParts(invoiceDate)?.year ?? year;
    const {
        data: preview,
        error: previewError,
        isLoading: previewLoading,
        mutate: refreshPreview,
    } = useEaNextInvoiceNumber(numberYear);
    // Ein Fehler macht eine zuvor geladene Nummer ungültig: SWR behält bei
    // einer fehlgeschlagenen Revalidierung die alten Daten, die Nummer dahinter
    // ist aber nicht mehr belegt (z. B. nach einer Duplikatmeldung).
    const invoiceNumber = previewError ? '' : preview?.invoice_number ?? '';

    const submit = async (values: InvoiceFormValues) => {
        if (isSaving || invoiceNumber === '') return;

        const parts = dateParts(values.invoiceDate);
        const amountCents = amountCentsOrNull(values.amountEuro);
        if (!parts || amountCents === null) return;

        setIsSaving(true);
        setSaveError(null);

        try {
            let documentId: number | null = null;
            if (file !== null) {
                const body = new FormData();
                body.append('file', file);
                body.append('year', String(parts.year));
                body.append('month', String(parts.month));
                body.append('receipt_no', invoiceNumber);
                const uploaded = await apiUpload<{document: {id: number}}>(
                    '/api/management/ea/documents',
                    body,
                );
                documentId = uploaded.document.id;
            }

            await createEaInvoicePreparation({
                invoice_number: invoiceNumber,
                year: parts.year,
                month: parts.month,
                day: parts.day,
                amount_cents: amountCents,
                document_id: documentId,
                note: values.note.trim() === '' ? null : values.note.trim(),
            });

            await mutate();
            onCreated();
            close();
        } catch (cause) {
            // Ein Doppelbeleg lässt das Formular stehen und holt eine neue
            // Vorschau; der Nutzer verliert Datum, Betrag und Datei nicht.
            if (cause instanceof Error && cause.message === DUPLICATE_MESSAGE) {
                await refreshPreview().catch(() => undefined);
            }
            setSaveError(cause instanceof Error && cause.message.trim() !== ''
                ? cause.message
                : t`Die Rechnung konnte nicht vorbereitet werden. Prüfen Sie die Pflichtfelder und versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    const startPaying = (id: number) => {
        setPayingId(id);
        setPayDate(todayIso());
        setConfirmDeleteId(null);
        setRowError(null);
    };

    const confirmPaid = async (id: number) => {
        if (rowBusy || payDate.trim() === '') return;

        setRowBusy(true);
        setRowError(null);

        try {
            await markEaInvoicePreparationPaid(id, payDate);
            setPayingId(null);
            await mutate();
            onCreated();
        } catch (cause) {
            setRowError(cause instanceof Error && cause.message.trim() !== ''
                ? cause.message
                : t`Die Zahlung konnte nicht gespeichert werden. Bitte erneut versuchen.`);
        } finally {
            setRowBusy(false);
        }
    };

    const remove = async (id: number) => {
        if (rowBusy) return;

        setRowBusy(true);
        setRowError(null);

        try {
            await deleteEaInvoicePreparation(id);
            setConfirmDeleteId(null);
            await mutate();
            onCreated();
        } catch (cause) {
            setRowError(cause instanceof Error && cause.message.trim() !== ''
                ? cause.message
                : t`Die unbezahlte Rechnung konnte nicht gelöscht werden. Bitte erneut versuchen.`);
        } finally {
            setRowBusy(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-invoice-dialog-title"
                 data-testid="ea-invoice-dialog"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId="ea-invoice-dialog-title"
                    title={<Trans>Rechnung vorbereiten</Trans>}
                    intro={<Trans>Erfassen Sie die Rechnung mit Datum und Betrag und laden Sie optional das PDF als Beleg hoch.</Trans>}
                    onClose={close}
                />

                <p className="alert alert-info mt-4 text-sm" role="note">
                    <span>
                        <Trans>Die Rechnung wird zunächst nur vorbereitet: Die Buchung entsteht erst, wenn Sie das Zahlungsdatum setzen. Bis dahin bleibt sie unbezahlt.</Trans>
                    </span>
                </p>

                <form onSubmit={handleSubmit(submit)} className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5" noValidate>
                    <div className="form-control">
                        <span className="label-text"><Trans>Rechnungsnummer</Trans></span>
                        {previewLoading ? (
                            <span className="text-sm opacity-70" role="status">
                                <Trans>Nächste Rechnungsnummer wird geladen …</Trans>
                            </span>
                        ) : previewError || invoiceNumber === '' ? (
                            <span className="text-error-strong text-sm" role="alert">
                                <Trans>Die nächste Rechnungsnummer konnte nicht geladen werden.</Trans>
                            </span>
                        ) : (
                            <span className="font-semibold" data-testid="ea-invoice-number">{invoiceNumber}</span>
                        )}
                        <span className="text-xs opacity-70 mt-1"><Trans>Die Nummer wird beim Speichern verbindlich.</Trans></span>
                    </div>
                    <label className="form-control">
                        <span className="label-text"><Trans>Rechnungsdatum</Trans></span>
                        <input type="date" className="input input-bordered" {...register('invoiceDate')} required/>
                        {errors.invoiceDate && <span className="text-error-strong text-xs mt-1">{errors.invoiceDate.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betrag (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered" placeholder={t`149,00`}
                            {...register('amountEuro')} required/>
                        {errors.amountEuro && <span className="text-error-strong text-xs mt-1">{errors.amountEuro.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Notiz</Trans></span>
                        <input type="text" className="input input-bordered" {...register('note')}/>
                    </label>
                    <div className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Rechnung (PDF)</Trans></span>
                        <input id="ea-invoice-dialog-file" type="file" accept="application/pdf"
                            className="peer sr-only"
                            aria-label={t`Rechnung (PDF)`}
                            aria-describedby="ea-invoice-dialog-file-hint"
                            onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}/>
                        <label htmlFor="ea-invoice-dialog-file"
                            className="btn btn-outline btn-sm w-fit cursor-pointer peer-focus-visible:ring-2 peer-focus-visible:ring-primary">
                            <Trans>PDF auswählen</Trans>
                        </label>
                        <DocumentDropZone
                            testId="ea-invoice-dialog-dropzone"
                            accept={PDF_ACCEPT}
                            onFile={chooseFile}
                            maxBytes={EA_DOCUMENT_MAX_BYTES}
                            rejectMessage={t`Bitte laden Sie eine PDF-Datei hoch.`}
                            hint={<Trans>PDF — die Datei wird erst mit „Rechnung vorbereiten" gespeichert.</Trans>}
                            className="mt-2"
                        />
                        <span id="ea-invoice-dialog-file-hint" className="text-xs opacity-70 mt-1">
                            {selectedFileName === null
                                ? <Trans>Ohne Datei wird nur die Rechnung vorbereitet; der Beleg kann später nachgereicht werden.</Trans>
                                : <Trans>Ausgewählt: {selectedFileName}</Trans>}
                        </span>
                        {fileSelection !== null && (
                            <div className="mt-2" data-testid="ea-invoice-dialog-preview">
                                <iframe src={fileSelection.previewUrl}
                                        title={t`Vorschau ${previewTitleName}`}
                                        className="h-48 w-full rounded-box border border-base-300"/>
                                <button type="button" className="btn btn-ghost btn-xs mt-1"
                                        onClick={() => chooseFile(null)}>
                                    <Trans>Auswahl entfernen</Trans>
                                </button>
                            </div>
                        )}
                        {sizeError && (
                            <p className="alert alert-error mt-2 text-xs" role="alert">{sizeError}</p>
                        )}
                    </div>
                    <div className="md:col-span-2 flex justify-end gap-2 mt-2">
                        <button type="button" className="btn btn-outline" onClick={close}><Trans>Abbrechen</Trans></button>
                        <button type="submit" className="btn btn-primary" disabled={isSaving || invoiceNumber === ''}>
                            <Trans>Rechnung vorbereiten</Trans>
                        </button>
                    </div>
                </form>

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <section className="mt-8">
                    <h3 className="font-semibold"><Trans>Vorbereitete Rechnungen</Trans></h3>
                    <p className="text-sm opacity-70">
                        <Trans>Unbezahlte Rechnungen sind vorgemerkt. Erst das Zahlungsdatum schaltet sie auf bezahlt und macht sie buchhalterisch wirksam.</Trans>
                    </p>

                    {isLoading && (
                        <p className="text-sm opacity-70 mt-2"><Trans>Rechnungen werden geladen …</Trans></p>
                    )}
                    {error && (
                        <p className="alert alert-error mt-2 text-sm" role="alert">
                            <Trans>Die vorbereiteten Rechnungen konnten nicht geladen werden.</Trans>
                        </p>
                    )}
                    {rowError && (
                        <div className="alert alert-error mt-2 text-sm" role="alert"><span>{rowError}</span></div>
                    )}
                    {!isLoading && !error && preparations.length === 0 && (
                        <p className="text-sm opacity-70 mt-2">
                            <Trans>Für dieses Jahr ist noch keine Rechnung vorbereitet.</Trans>
                        </p>
                    )}

                    {preparations.length > 0 && (
                        <ul className="mt-3 space-y-3">
                            {preparations.map((preparation) => {
                                const invoiceDate = formatIsoDate(
                                    `${preparation.year}-${pad(preparation.month)}-${pad(preparation.day)}`,
                                );
                                const paidSince = preparation.paid_at === null
                                    ? null
                                    : formatIsoDate(preparation.paid_at);
                                const isPaid = preparation.paid_at !== null;

                                return (
                                    <li key={preparation.id} className="rounded-box border border-base-300 p-3">
                                        <div className="flex flex-wrap items-start justify-between gap-2">
                                            <div>
                                                <p className="font-semibold">{preparation.invoice_number}</p>
                                                <p className="text-sm opacity-70">
                                                    <Trans>Rechnungsdatum: {invoiceDate}</Trans>
                                                    {' · '}
                                                    {formatEuro(preparation.amount_cents / 100)}
                                                </p>
                                                {preparation.note !== null && preparation.note.trim() !== '' && (
                                                    <p className="text-sm opacity-70">{preparation.note}</p>
                                                )}
                                            </div>
                                            <div className="flex flex-col items-end gap-1">
                                                <span className={isPaid ? paidBadge : unpaidBadge}>
                                                    {isPaid ? <Trans>Bezahlt</Trans> : <Trans>Unbezahlt</Trans>}
                                                </span>
                                                {paidSince !== null && (
                                                    <span className="text-sm">
                                                        <Trans>Bezahlt seit {paidSince}</Trans>
                                                    </span>
                                                )}
                                            </div>
                                        </div>

                                        {!isPaid && (
                                            <div className="flex flex-wrap items-end gap-2 mt-3">
                                                {payingId === preparation.id ? (
                                                    <>
                                                        <label className="form-control">
                                                            <span className="label-text"><Trans>Zahlungsdatum</Trans></span>
                                                            <input type="date" className="input input-bordered input-sm"
                                                                value={payDate}
                                                                onChange={(event) => setPayDate(event.target.value)}
                                                                required/>
                                                        </label>
                                                        <button type="button" className="btn btn-primary btn-sm"
                                                            disabled={rowBusy || payDate.trim() === ''}
                                                            onClick={() => confirmPaid(preparation.id)}>
                                                            <Trans>Zahlung speichern</Trans>
                                                        </button>
                                                        <button type="button" className="btn btn-ghost btn-sm"
                                                            onClick={() => setPayingId(null)}>
                                                            <Trans>Zahlung abbrechen</Trans>
                                                        </button>
                                                    </>
                                                ) : (
                                                    <button type="button" className="btn btn-outline btn-sm"
                                                        onClick={() => startPaying(preparation.id)}>
                                                        <Trans>Als bezahlt markieren</Trans>
                                                    </button>
                                                )}

                                                {confirmDeleteId === preparation.id ? (
                                                    <>
                                                        <button type="button" className="btn btn-error btn-sm"
                                                            disabled={rowBusy}
                                                            onClick={() => remove(preparation.id)}>
                                                            <Trans>Löschen bestätigen</Trans>
                                                        </button>
                                                        <button type="button" className="btn btn-ghost btn-sm"
                                                            onClick={() => setConfirmDeleteId(null)}>
                                                            <Trans>Löschen abbrechen</Trans>
                                                        </button>
                                                    </>
                                                ) : (
                                                    <button type="button" className="btn btn-ghost btn-sm"
                                                        onClick={() => {
                                                            setConfirmDeleteId(preparation.id);
                                                            setPayingId(null);
                                                        }}>
                                                        <Trans>Löschen</Trans>
                                                    </button>
                                                )}
                                            </div>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>
            </div>
        </div>
    );
}
