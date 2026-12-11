import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { sortGerman } from '../../../logic/sortGerman';
import { firstServerValidationError, hasReservedAngPrefix, isCalendarIsoDate, isFutureIsoDate, localTodayIsoDate } from '../../../logic/eaInputGuards';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { useUI } from '../../components/UIContext';
import {
    deleteEaDocument, eaDocumentPreviewUrl, EUR_MONTHS as MONTHS, revalidateEa, updateEaEntry, uploadEaDocument,
    useEaDocuments, useEaReference,
    type EaDocument, type EaEntry, type EaEntryPayload,
} from '../../../logic/useEa';
import { isImageDocument } from './eaDocumentPreview';
import { kzFromE1a } from './kindCode';
import { createPreviewUrl, revokePreviewUrl } from '../../../logic/useEaDocumentIntake';
import EaReceiptPicker from './EaReceiptPicker';

/** BE-02: ganze Cent als deutscher Euro-Text für die Erfolgsmeldung. */
const euroText = (cents: number): string => {
    const formatted = formatGermanEuroInput(cents);
    return formatted === '' ? '—' : `${formatted} €`;
};

interface Props {
    entry: EaEntry;
    onClose: () => void;
}

const isBusinessShare = (value: string): boolean => {
    if (value.trim() === '') return false;
    const share = Number(value);
    return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
};

/** #80: `YYYY-MM-DD` on a real calendar day — `2026-02-31` is rejected. */
const pad = (value: number): string => String(value).padStart(2, '0');

/** The entry's stored day as a valid date in its own month; a missing day is the 1st. */
const entryDate = (entry: EaEntry): string => {
    const day = typeof entry.day === 'number' && entry.day >= 1 && entry.day <= 31 ? entry.day : 1;
    return `${entry.year}-${pad(entry.month)}-${pad(day)}`;
};

// BE-01: Vorbelegung und Parsen laufen über dasselbe deutsche Formatpaar
// (`formatGermanEuroInput`/`parseGermanEuroCents`) wie Anlegen und Liste —
// Beträge ab 1.000 € erscheinen mit Tausenderpunkt und bleiben speicherbar.

// Factory called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
// #393-HIGH1: eine Buchung ohne gespeicherte Nummer (vor der
// Abschlussvorbereitung) darf leer bleiben; mit gespeicherter Nummer bleibt
// die Belegnummer Pflicht.
const createEditSchema = (entry: EaEntry) => z.object({
    // #453: spiegelt `NotFutureDate::splitRule` der API — ein geändertes
    // Zukunftsdatum ist ungültig, das unveränderte gespeicherte Datum einer
    // Altbuchung bleibt gültig und speicherbar.
    date: z.string()
        .refine(isCalendarIsoDate, t`Bitte ein gültiges Datum (JJJJ-MM-TT) angeben`)
        .refine(
            (value) => value.trim() === entryDate(entry) || !isFutureIsoDate(value),
            t`Das Datum darf nicht in der Zukunft liegen.`,
        ),
    // D-107: die Kategorie ist der Pflicht-Name der Art aus dem Katalog.
    kindType: z.string().trim().min(1, t`Bitte eine Kategorie auswählen`),
    // EUE-036: the journal checks flag a missing category/description, so a
    // correction must be able to fill both — and may not save them empty.
    // The 190-character cap mirrors `EaEntryDialog` and the server rule.
    category: z.string().trim().min(1, t`Bitte eine Kategorie angeben`)
        .max(190, t`Kategorie darf höchstens 190 Zeichen lang sein`),
    description: z.string().trim().min(1, t`Bitte eine Beschreibung angeben`)
        .max(190, t`Beschreibung darf höchstens 190 Zeichen lang sein`),
    amountEuro: z.string().refine((value) => parseGermanEuroCents(value) !== null,
        t`Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.`),
    businessShare: z.string().refine(isBusinessShare,
        t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // BE-17: auch ein leerer String aus Altbeständen gilt als „keine Nummer“.
    // #459: Spiegel von `EaReceiptNumberGuard` (#211) — eine geänderte/neue
    // ANG-Nummer ist ungültig; die unveränderte gespeicherte ANG-Nummer einer
    // automatischen Entnahme bleibt dagegen gültig (Ausnahme nur unverändert).
    receiptNo: (entry.receipt_no === null || entry.receipt_no.trim() === ''
        ? z.string().trim().max(64, t`Belegnummer darf höchstens 64 Zeichen lang sein`)
        : z.string().trim().min(1, t`Bitte eine Belegnummer angeben`))
        .refine(
            (value) => value.trim() === (entry.receipt_no ?? '').trim() || !hasReservedAngPrefix(value),
            t`Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.`,
        ),
    // #172: optional own reference; 64 characters mirror the server rule.
    ownReceiptNo: z.string().trim().max(64, t`Eigene Belegnummer darf höchstens 64 Zeichen lang sein`),
    paymentMethod: z.string(),
    projectId: z.string(),
    vatKind: z.string(),
    note: z.string(),
});

type EditFormValues = z.infer<ReturnType<typeof createEditSchema>>;

/** D-107: `9100 - Waren` → `Waren`; `E1B 9460 – Mieteinnahmen` → `Mieteinnahmen`. */
const catalogName = (e1a: string | null | undefined): string =>
    (e1a ?? '').replace(/^\s*(?:E1A|E1B)?\s*\d+\s*[-–—:.]?\s*/i, '').trim();

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the server's German reason from `ApiError.info`, never from raw JSON.
 * #404: zuerst die Feldmeldung aus `errors.*` (z. B. das Zukunftsdatum),
 * damit sie unverändert erscheint statt als generische Validierungszeile.
 */
const readServerError = (cause: unknown, fallback: string): string => {
    const fieldError = firstServerValidationError(cause);
    if (fieldError !== null) return fieldError;
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && typeof info.message === 'string' && info.message.length > 0) return info.message;
    return fallback;
};

/**
 * #233: `ea_entries` has no document foreign key; the backend projects the link
 * read-only via the receipt number (`linked_entry_ids`). Prefer that projection
 * and fall back to receipt number + month for payloads without it. When several
 * receipts carry the same number, the newest one is the relevant preview.
 */
const linkedDocument = (documents: EaDocument[] | undefined, entry: EaEntry): EaDocument | null => {
    if (documents === undefined) return null;
    // #393-HIGH1: auch ohne Nummer findet die Buchung ihren Beleg über die
    // serverseitige Projektion (`linked_entry_ids`, IA-Pfad `ia-<entryId>.pdf`).
    const receiptNo = entry.receipt_no?.trim() ?? '';
    const matches = documents
        .filter((document) => document.linked_entry_ids.includes(entry.id)
            || (receiptNo !== '' && document.receipt_no?.trim() === receiptNo && document.month === entry.month))
        .sort((left, right) => right.id - left.id);
    return matches[0] ?? null;
};

/**
 * #93 / D-95: editing is a context dialog on the existing record, not a generic
 * booking mask. The direction is fixed by the entry that opened it; only the
 * fields the server validates can change.
 */
export default function EaEntryEditDialog({entry, onClose}: Props) {
    const titleId = useId();
    const {confirm, showToast} = useUI();
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // #233: Die Belegänderung gehört zum selben Speichern wie die Buchung.
    // Erst beim Speichern werden Datei und/oder Löschen wirksam.
    const [receiptFile, setReceiptFile] = useState<File | null>(null);
    const [receiptPreviewUrl, setReceiptPreviewUrl] = useState('');
    const [removeReceipt, setRemoveReceipt] = useState(false);
    const receiptInputId = useId();
    // BE-09: Feldfehler und Eingaben sind per `aria-describedby`/`aria-invalid`
    // verknüpft; die IDs brauchen einen selector-freundlichen Präfix.
    const uid = useId().replace(/:/g, '');
    const dateErrorId = `${uid}-date-error`;
    const kindTypeErrorId = `${uid}-kindType-error`;
    const descriptionErrorId = `${uid}-description-error`;
    const amountErrorId = `${uid}-amountEuro-error`;
    const businessShareErrorId = `${uid}-businessShare-error`;
    const receiptNoErrorId = `${uid}-receiptNo-error`;
    const ownReceiptNoErrorId = `${uid}-ownReceiptNo-error`;
    const {data: reference} = useEaReference();
    const {data: documentsData} = useEaDocuments(entry.year);
    const currentDocument = linkedDocument(documentsData?.documents, entry);
    // #457: Spiegel des API-Lösch-Guards (`EaDocumentController::destroy`) —
    // eine signierte Fassung ist der Nachweis des Monats und wird nie gelöscht.
    const currentDocumentSigned = currentDocument !== null
        && (currentDocument.status === 'signed' || currentDocument.signed_storage_path !== null);
    const signedRemoveReasonId = `${uid}-signed-remove-reason`;
    const editSchema = createEditSchema(entry);

    const kinds = entry.direction === 'income'
        ? (reference?.income_kinds ?? [])
        : (reference?.expense_kinds ?? []);
    // The stored kind may be a free-text legacy row; keep it selectable so the
    // dialog never silently rewrites a value it cannot offer from the catalog.
    const kindOptions = kinds.some((kind) => kind.type === entry.kind_type)
        ? kinds
        : [{type: entry.kind_type, e1a: entry.e1a_code, share_percent: null}, ...kinds];
    // #235: sorted render copy; the legacy current-kind option is included before sorting.
    const sortedKindOptions = sortGerman(kindOptions, (kind) => kind.type);

    const projectId = reference?.ea_projects?.find((project) => project.name === entry.project)?.id;

    const {register, control, setValue, handleSubmit,
        formState: {errors, isValid, isDirty}} = useForm<EditFormValues>({
        resolver: zodResolver(editSchema),
        defaultValues: {
            date: entryDate(entry),
            // D-107: der Katalogname wird vorbelegt; die gespeicherte Kategorie
            // bleibt als Namens-Snapshot erhalten und wird nie still umgeschrieben.
            kindType: entry.kind_type,
            category: entry.category ?? '',
            description: entry.description ?? '',
            amountEuro: formatGermanEuroInput(entry.amount_cents),
            businessShare: String(entry.business_share),
            receiptNo: entry.receipt_no ?? '',
            ownReceiptNo: entry.own_receipt_no ?? '',
            paymentMethod: entry.payment_method ?? '',
            projectId: projectId === undefined ? '' : String(projectId),
            vatKind: entry.vat_kind ?? '',
            note: entry.note ?? '',
        },
        // `onChange` hält `isValid` für den deaktivierten Speichern-Knopf live;
        // mit `onTouched` bleibt das letzte Feld unberührt und der Knopf gesperrt.
        mode: 'onChange',
    });

    // #239: an edit keeps its typed values and a picked receipt file instead of
    // discarding them when Escape or ✕ is pressed.
    const close = () => {
        revokePreviewUrl(receiptPreviewUrl);
        onClose();
    };
    const requestClose = useGuardedClose(
        close,
        isDirty || receiptFile !== null || removeReceipt,
    );
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: requestClose});

    // D-107: eine Kategorie ist der Katalogname. Die Kennzahl und die
    // Bezeichnung werden lesend aus derselben Katalogzeile abgeleitet.
    const kindTypeValue = useWatch({control, name: 'kindType'}) ?? '';
    const categoryValue = useWatch({control, name: 'category'}) ?? '';
    const selectedKind = kindOptions.find((candidate) => candidate.type === kindTypeValue);
    const selectedCode = kzFromE1a(selectedKind?.e1a);
    const selectedName = catalogName(selectedKind?.e1a);
    const codeText = selectedCode ?? t`ohne KZ`;
    const categoryMismatch = kindTypeValue.trim() !== '' && categoryValue.trim() !== kindTypeValue.trim();

    // D-107/D-110/#170: die Auswahl setzt Art und Kategorie auf denselben
    // Katalognamen. Den Betriebsanteil lässt sie stehen: in diesem Dialog ist
    // er immer schon gesetzt (der gespeicherte Wert der Buchung), und ein
    // Kategoriewechsel darf ihn nicht still auf den Vorgabewert der Art
    // zurücksetzen — ein bestehender Wert bleibt erhalten.
    const selectCategory = (type: string) => {
        setValue('kindType', type, {shouldValidate: true});
        setValue('category', type, {shouldValidate: true});
    };

    // Altdaten: die abweichende gespeicherte Kategorie bleibt erhalten, bis der
    // Nutzer sie ausdrücklich aus der Art übernimmt — kein stilles Umschreiben.
    const takeOverCategory = () => {
        setValue('category', kindTypeValue, {shouldValidate: true, shouldDirty: true});
    };

    // #233: eine neue Datei ersetzt eine markierte Entfernung und umgekehrt —
    // nie werden beide Operationen für denselben Speichervorgang gemeldet.
    const chooseReceiptFile = (file: File | null) => {
        revokePreviewUrl(receiptPreviewUrl);
        setReceiptFile(file);
        setReceiptPreviewUrl(file === null ? '' : createPreviewUrl(file));
        if (file !== null) setRemoveReceipt(false);
    };

    const clearReceiptFile = () => chooseReceiptFile(null);

    const toggleRemoveReceipt = (checked: boolean) => {
        setRemoveReceipt(checked);
        if (checked) clearReceiptFile();
    };

    const receiptNoValue = useWatch({control, name: 'receiptNo'}) ?? '';
    const receiptNumberChanged = receiptNoValue.trim() !== (entry.receipt_no ?? '').trim();

    const submit = async (values: EditFormValues) => {
        if (isSaving) return;
        const amountCents = parseGermanEuroCents(values.amountEuro);
        if (amountCents === null) return;

        // #231: removing a receipt deletes a stored file, not just a form value.
        // BE-05: hängt derselbe Beleg an mehreren Buchungen
        // (`linked_entry_ids`), warnt die Bestätigung vor der Zahl der
        // betroffenen Buchungen — Löschen wie Ersetzen dort jetzt explizit
        // bestätigt werden, statt andere Buchungen still auf „Beleg fehlt“
        // fallen zu lassen.
        const linkedCount = currentDocument?.linked_entry_ids.length ?? 0;
        const sharedReceipt = currentDocument !== null && linkedCount > 1;
        if (removeReceipt && currentDocument !== null) {
            const name = currentDocument.original_name || currentDocument.receipt_no || t`Beleg`;
            const docReceiptNo = currentDocument.receipt_no?.trim() || name;
            const message = sharedReceipt
                ? t`Soll der Beleg ${name} dauerhaft gelöscht werden? Er hängt an ${linkedCount} Buchungen (Belegnummer ${docReceiptNo}) und wird für alle gelöscht — die anderen Buchungen verlieren ihren Beleg. Die Datei lässt sich nicht wiederherstellen.`
                : t`Soll der Beleg ${name} dauerhaft gelöscht werden? Die Datei wird gelöscht und lässt sich nicht wiederherstellen.`;
            const confirmed = await confirm({
                title: t`Beleg löschen?`,
                message,
                confirmText: t`Beleg löschen`,
                confirmColor: 'error',
            });
            if (!confirmed) return;
        } else if (receiptFile !== null && sharedReceipt && currentDocument !== null) {
            const name = currentDocument.original_name || currentDocument.receipt_no || t`Beleg`;
            const docReceiptNo = currentDocument.receipt_no?.trim() || name;
            const confirmed = await confirm({
                title: t`Gemeinsamen Beleg ersetzen?`,
                message: t`Der bisherige Beleg ${name} hängt an ${linkedCount} Buchungen (Belegnummer ${docReceiptNo}). Wenn Sie ihn ersetzen, verlieren die anderen Buchungen ihren Beleg. Der neue Beleg wird nur mit dieser Buchung verknüpft.`,
                confirmText: t`Beleg ersetzen`,
                confirmColor: 'warning',
            });
            if (!confirmed) return;
        }

        const share = Number(values.businessShare);
        const kind = kindOptions.find((candidate) => candidate.type === values.kindType);

        const payload: EaEntryPayload = {
            year: entry.year,
            month: Number(values.date.slice(5, 7)),
            day: Number(values.date.slice(8, 10)),
            // D-95: the direction comes from the entry, never from the form.
            direction: entry.direction,
            kind_type: values.kindType,
            category: values.category.trim(),
            description: values.description.trim(),
            e1a_code: share === 0 ? null : kzFromE1a(kind?.e1a),
            business_share: share,
            amount_cents: amountCents,
            // #393-HIGH1: leer bleibt null, wenn die Buchung keine Nummer trägt.
            receipt_no: values.receiptNo.trim() === '' ? null : values.receiptNo,
            own_receipt_no: values.ownReceiptNo.trim() === '' ? null : values.ownReceiptNo.trim(),
            payment_method: values.paymentMethod === '' ? null : values.paymentMethod,
            ea_project_id: values.projectId === '' ? null : Number(values.projectId),
            vat_kind: values.vatKind === '' ? null : values.vatKind,
            note: values.note.trim() === '' ? null : values.note.trim(),
        };

        setIsSaving(true);
        setSaveError(null);

        // BE-04: Reihenfolge Upload → Buchung speichern → alten Beleg löschen.
        // Der neue Beleg wird mit Belegnummer und Monat aus dem Formular
        // geschrieben, damit eine gespeicherte Nummer nie ohne zugehörigen
        // Beleg zurückbleibt. Der alte Beleg wird erst gelöscht, wenn die
        // Buchung erfolgreich gespeichert ist — scheitert der Save (z. B. 422
        // im geschlossenen Monat), bleibt das Original erhalten statt still
        // verloren zu gehen. Ein serverseitig atomarer Austausch (Upload,
        // Buchungs-Update und Löschen in einer Transaktion) wäre der Ersatz
        // für diese Reihenfolge; bis dahin gilt: nie löschen vor dem Save.
        let uploading = false;
        let uploadedDocumentId: number | null = null;
        try {
            if (receiptFile !== null) {
                uploading = true;
                const month = Number(values.date.slice(5, 7));
                const uploaded = await uploadEaDocument({
                    file: receiptFile,
                    year: entry.year,
                    month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : entry.month,
                    receipt_no: values.receiptNo.trim(),
                });
                uploadedDocumentId = uploaded.document.id;
                uploading = false;
            }
            await updateEaEntry(entry.id, payload);
        } catch (cause) {
            const reason = readServerError(
                cause,
                uploading
                    ? t`Der Beleg konnte nicht gespeichert werden. Prüfen Sie die Datei und versuchen Sie es erneut.`
                    : t`Die Buchung konnte nicht gespeichert werden. Prüfen Sie die Pflichtfelder und den Betriebsanteil in 5-%-Schritten.`,
            );
            // BE-04: der neue Beleg liegt bereits im Dokumentenspeicher, die
            // Buchung zeigt aber weiter aufs Original — beides ehrlich sagen
            // statt zu behaupten, der Beleg sei ersetzt worden.
            setSaveError(
                uploadedDocumentId !== null
                    ? t`${reason} Der neue Beleg (Dokument ${uploadedDocumentId}) wurde bereits hochgeladen; die Buchung wurde nicht gespeichert und der bisherige Beleg bleibt erhalten.`
                    : reason,
            );
            setIsSaving(false);
            return;
        }

        // Die Buchung ist gespeichert — erst jetzt darf der alte Beleg weichen.
        // Schlägt dieses Löschen fehl, ist die Buchung trotzdem gültig: als
        // Warnung mit beiden Dokument-IDs melden statt den Erfolg zu widerrufen.
        if (currentDocument !== null && (removeReceipt || receiptFile !== null)) {
            const oldDocumentId = currentDocument.id;
            if (currentDocumentSigned) {
                // #457: eine signierte Fassung wird nie gelöscht (API-422) —
                // den garantiert scheiternden Löschversuch gar nicht erst
                // anbieten, sondern ehrlich melden, dass sie bleibt.
                showToast(
                    'error',
                    uploadedDocumentId !== null
                        ? t`Die Buchung wurde gespeichert, der neue Beleg hat die Dokument-ID ${uploadedDocumentId}. Der signierte bisherige Beleg (Dokument ${oldDocumentId}) bleibt erhalten und kann nicht gelöscht werden.`
                        : t`Die Buchung wurde gespeichert. Der signierte bisherige Beleg (Dokument ${oldDocumentId}) bleibt erhalten und kann nicht gelöscht werden.`,
                );
            } else {
                try {
                    await deleteEaDocument(oldDocumentId);
                } catch {
                    showToast(
                        'error',
                        uploadedDocumentId !== null
                            ? t`Die Buchung wurde gespeichert, der neue Beleg hat die Dokument-ID ${uploadedDocumentId}. Der bisherige Beleg (Dokument ${oldDocumentId}) konnte nicht gelöscht werden und ist noch vorhanden — bitte löschen Sie ihn über die Belegübersicht.`
                            : t`Die Buchung wurde gespeichert. Der bisherige Beleg (Dokument ${oldDocumentId}) konnte nicht gelöscht werden und ist noch vorhanden — bitte löschen Sie ihn über die Belegübersicht.`,
                    );
                }
            }
        }

        // BE-02: sichtbare Rückmeldung mit Betrag und (neuem) Buchungsmonat —
        // auch nach einem Monatswechsel, wenn die Zeile aus der sichtbaren
        // Liste gefallen ist.
        const toastMonth = Number(values.date.slice(5, 7));
        const toastMonthName = MONTHS[toastMonth - 1] ?? String(toastMonth);
        const toastYear = entry.year;
        const amountText = euroText(amountCents);
        showToast('success', t`Buchung über ${amountText} gespeichert (${toastMonthName} ${toastYear}).`);

        // The written entry feeds the journal, the summary and the month
        // view; a failed refetch must not turn a successful save into an error.
        await revalidateEa().catch(() => undefined);
        setIsSaving(false);
        revokePreviewUrl(receiptPreviewUrl);
        onClose();
    };

    const directionLabel = entry.direction === 'income' ? t`Einnahme` : t`Ausgabe`;
    // #404: Obergrenze ist heute — außer die gespeicherte Buchung liegt
    // (Bestand vor der Regel) danach; dann bleibt ihr Datum als Grenze
    // stehen, damit sie korrigierbar bleibt.
    const todayIso = localTodayIsoDate();
    const storedDate = entryDate(entry);
    const dateMax = storedDate > todayIso ? storedDate : todayIso;
    // Lingui-Makros brauchen eine einfache Variable, keinen Property-Zugriff.
    const currentDocumentName = currentDocument?.original_name ?? '';

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-entry-edit-dialog"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                {/* #234: kein `flex-wrap` — der Schließen-Button bleibt dauerhaft
                    oben rechts und bricht nicht als verwaistes Icon in die
                    Feldfläche um. Es gibt genau diese eine Verwerfen-Aktion
                    („Abbrechen" in der Fußzeile entfällt: gleiche Wirkung). */}
                {/* BE-12: der Kopf bleibt beim Scrollen sichtbar. */}
                <div className="flex items-start justify-between gap-3 sticky top-0 z-10 bg-base-100" data-testid="ea-entry-edit-header">
                    <div className="min-w-0 flex-1">
                        <h2 id={titleId} className="text-xl font-semibold">
                            {entry.direction === 'income' ? <Trans>Einnahme bearbeiten</Trans> : <Trans>Ausgabe bearbeiten</Trans>}
                        </h2>
                        <p className="text-sm opacity-70">
                            <Trans>Die Richtung ist durch die Buchung festgelegt: {directionLabel}. Ändern Sie nur die Werte, die tatsächlich falsch erfasst wurden.</Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm min-h-11 md:min-h-0 shrink-0 gap-1" onClick={requestClose}
                        aria-label={t`Schließen`}>
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"
                             className="h-4 w-4" aria-hidden="true">
                            <path d="M6.28 5.22a.75.75 0 0 0-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 1 0 1.06 1.06L10 11.06l3.72 3.72a.75.75 0 1 0 1.06-1.06L11.06 10l3.72-3.72a.75.75 0 0 0-1.06-1.06L10 8.94 6.28 5.22Z"/>
                        </svg>
                        <span><Trans>Schließen</Trans></span>
                    </button>
                </div>

                {/*
                 * `noValidate`: zod decides, and every rejection is rendered inline
                 * below its field. The `required` attributes stay: they drive the
                 * label star (see index.css).
                 */}
                <form onSubmit={handleSubmit(submit)} noValidate className="mt-5">
                    {/* #237: vier fachliche Abschnitte mit je einem eigenen Raster
                        (Mobil eine Spalte, Desktop zwei). Felder, Validierung,
                        Vorgaben und Payload bleiben unverändert. */}
                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-2"
                              data-testid="ea-entry-edit-section-buchungsdaten">
                        <legend className="text-sm font-semibold text-primary"><Trans>Buchungsdaten</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 items-start">
                            <label className="form-control">
                                <span className="label-text"><Trans>Datum</Trans></span>
                                {/* #404: keine Zukunftsdaten; ein künftiges Bestandsdatum bleibt als Obergrenze stehen, damit die Buchung korrigierbar bleibt.
                                    BE-14: `autoFocus` aufs erste Feld — die Fokus-Falle ehrt
                                    die eigene Deklaration statt den Schließen-Knopf zuerst
                                    zu fokussieren. */}
                                <input type="date" className="input input-bordered min-h-11 md:min-h-0" max={dateMax} {...register('date')} required autoFocus
                                    aria-invalid={errors.date ? true : undefined}
                                    aria-describedby={errors.date ? dateErrorId : undefined}/>
                                {errors.date && <span id={dateErrorId} className="text-error-strong text-xs mt-1">{errors.date.message}</span>}
                            </label>
                            <div>
                                <label className="form-control">
                                    <span className="label-text"><Trans>Kategorie</Trans></span>
                                    <select className="select select-bordered min-h-11 md:min-h-0" {...register('kindType')}
                                        onChange={(event) => selectCategory(event.target.value)} required
                                        aria-invalid={errors.kindType ? true : undefined}
                                        aria-describedby={errors.kindType ? kindTypeErrorId : undefined}>
                                        <option value="">—</option>
                                        {sortedKindOptions.map((kind) => (
                                            <option key={kind.type} value={kind.type}>{kind.type}</option>
                                        ))}
                                    </select>
                                    {errors.kindType && <span id={kindTypeErrorId} className="text-error-strong text-xs mt-1">{errors.kindType.message}</span>}
                                </label>
                                <span className="block text-xs opacity-70 mt-1" data-testid="ea-kind-details" aria-live="polite">
                                    {/*
                                      * Eine gespeicherte Artenliste normalisiert `e1a` auf den bare
                                      * Code (EaKindService::canonicalKz) — dann ist `selectedName`
                                      * leer und die KZ-only-Form verhindert ein hängendes "→ 9190 · ".
                                      */}
                                    {selectedKind
                                        ? (selectedName === ''
                                            ? <Trans>→ {codeText}</Trans>
                                            : <Trans>→ {codeText} · {selectedName}</Trans>)
                                        : <Trans>Kennzahl und Bezeichnung erscheinen nach der Auswahl.</Trans>}
                                </span>
                                {/* Der gespeicherte Namens-Snapshot bleibt erhalten, bis er ausdrücklich übernommen wird. */}
                                <input type="hidden" {...register('category')}/>
                            </div>
                            {categoryMismatch && (
                                <div className="alert alert-warning alert-soft text-sm md:col-span-2" role="status"
                                     data-testid="ea-entry-category-mismatch">
                                    <span>
                                        <Trans>Die gespeicherte Kategorie weicht von der Art ab:</Trans>{' '}
                                        <span className="font-semibold">{categoryValue || '—'}</span>{' '}
                                        <Trans>Sie wird nicht automatisch geändert.</Trans>
                                    </span>
                                    <button type="button" className="btn btn-ghost btn-xs min-h-11 md:min-h-0" onClick={takeOverCategory}>
                                        <Trans>Kategorie aus der Art übernehmen</Trans>
                                    </button>
                                </div>
                            )}
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4"
                              data-testid="ea-entry-edit-section-beschreibung-betrag">
                        <legend className="text-sm font-semibold text-primary"><Trans>Beschreibung und Betrag</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 items-start">
                            <label className="form-control">
                                <span className="label-text"><Trans>Beschreibung</Trans></span>
                                <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('description')} required
                                    aria-invalid={errors.description ? true : undefined}
                                    aria-describedby={errors.description ? descriptionErrorId : undefined}/>
                                {errors.description && <span id={descriptionErrorId} className="text-error-strong text-xs mt-1">{errors.description.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Betrag (€)</Trans></span>
                                <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                                    {...register('amountEuro')} required
                                    aria-invalid={errors.amountEuro ? true : undefined}
                                    aria-describedby={errors.amountEuro ? amountErrorId : undefined}/>
                                {errors.amountEuro && <span id={amountErrorId} className="text-error-strong text-xs mt-1">{errors.amountEuro.message}</span>}
                            </label>
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4"
                              data-testid="ea-entry-edit-section-anteil-beleg">
                        <legend className="text-sm font-semibold text-primary"><Trans>Anteil und Beleg</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 items-start">
                            <label className="form-control">
                                <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                                <input type="number" min={0} max={100} step={5} className="input input-bordered min-h-11 md:min-h-0"
                                    {...register('businessShare')} required
                                    aria-invalid={errors.businessShare ? true : undefined}
                                    aria-describedby={errors.businessShare ? businessShareErrorId : undefined}/>
                                {errors.businessShare && <span id={businessShareErrorId} className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>Belegnummer</Trans></span>
                                <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('receiptNo')}
                                    required={entry.receipt_no !== null && entry.receipt_no.trim() !== ''}
                                    aria-invalid={errors.receiptNo ? true : undefined}
                                    aria-describedby={errors.receiptNo ? receiptNoErrorId : undefined}/>
                                {errors.receiptNo && <span id={receiptNoErrorId} className="text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                            </label>
                            {/* #172: die eigene Nummer steht neben der Belegnummer und
                                ersetzt sie nicht; leer bedeutet "nicht gesetzt". */}
                            <label className="form-control">
                                <span className="label-text"><Trans>Eigene Belegnummer</Trans></span>
                                <input type="text" className="input input-bordered min-h-11 md:min-h-0" maxLength={64}
                                    aria-label={t`Eigene Belegnummer`}
                                    aria-invalid={errors.ownReceiptNo ? true : undefined}
                                    aria-describedby={errors.ownReceiptNo ? ownReceiptNoErrorId : undefined}
                                    {...register('ownReceiptNo')}/>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Optional: Ihre eigene Referenz neben der Belegnummer.</Trans>
                                </span>
                                {errors.ownReceiptNo && <span id={ownReceiptNoErrorId} className="text-error-strong text-xs mt-1">{errors.ownReceiptNo.message}</span>}
                            </label>
                            {/* #233: Vorschau, Austausch und Entfernen des Belegs gehören
                                zur selben Operation wie das Speichern der Buchung. */}
                            <section className="rounded-box border border-base-300 p-3 md:col-span-2"
                                     aria-label={t`Beleg`} data-testid="ea-entry-receipt-section">
                                <h3 className="font-semibold"><Trans>Beleg</Trans></h3>
                                {currentDocument === null ? (
                                    <p className="text-sm opacity-70 mt-1">
                                        <Trans>Für diese Buchung ist kein Beleg hinterlegt.</Trans>
                                    </p>
                                ) : removeReceipt ? (
                                    <p className="text-sm mt-1" role="status">
                                        <Trans>Der aktuelle Beleg wird beim Speichern gelöscht.</Trans>
                                    </p>
                                ) : (
                                    <div className="mt-2">
                                        {isImageDocument(currentDocument) ? (
                                            <img src={eaDocumentPreviewUrl(currentDocument.id)}
                                                 alt={t`Belegvorschau ${currentDocumentName}`}
                                                 className="max-h-48 w-full rounded-box border border-base-300 object-contain"/>
                                        ) : (
                                            <iframe src={eaDocumentPreviewUrl(currentDocument.id)}
                                                    title={t`Vorschau ${currentDocumentName}`}
                                                    className="h-48 w-full rounded-box border border-base-300"/>
                                        )}
                                        <p className="text-xs opacity-70 mt-1">{currentDocument.original_name}</p>
                                    </div>
                                )}
                                <div className="mt-2">
                                    {currentDocument !== null && (
                                        <>
                                            <label className="label cursor-pointer justify-start gap-2 min-h-11">
                                                <input type="checkbox" className="checkbox checkbox-sm"
                                                       checked={removeReceipt}
                                                       disabled={currentDocumentSigned}
                                                       aria-describedby={currentDocumentSigned ? signedRemoveReasonId : undefined}
                                                       onChange={(event) => toggleRemoveReceipt(event.target.checked)}/>
                                                <span className="text-sm"><Trans>Aktuellen Beleg löschen</Trans></span>
                                            </label>
                                            {currentDocumentSigned && (
                                                <span id={signedRemoveReasonId} className="block text-xs text-error-strong mt-1"
                                                      data-testid="ea-entry-signed-document-remove-reason">
                                                    <Trans>Ein Beleg mit signierter Fassung kann nicht gelöscht werden.</Trans>
                                                </span>
                                            )}
                                        </>
                                    )}
                                </div>
                                <EaReceiptPicker
                                    file={receiptFile}
                                    previewUrl={receiptPreviewUrl}
                                    inputId={receiptInputId}
                                    dropTestId="ea-entry-receipt-dropzone"
                                    onSelect={chooseReceiptFile}
                                    onRemove={clearReceiptFile}
                                    hint={<Trans>Ein ausgewählter Beleg ersetzt den aktuellen; wirksam erst mit „Buchung speichern".</Trans>}
                                    previewTestId="ea-entry-edit-receipt-preview"
                                    className="mt-2"
                                />
                                {currentDocument !== null && receiptNumberChanged && receiptFile === null && (
                                    <p className="text-xs text-warning-strong mt-2" role="status">
                                        <Trans>Bei geänderter Belegnummer ohne neuen Beleg bleibt der bisherige Beleg unter der alten Nummer.</Trans>
                                    </p>
                                )}
                                <p className="text-xs opacity-70 mt-2">
                                    <Trans>Ein ausgewählter Beleg ersetzt den aktuellen; Löschen und Ersetzen werden erst mit „Buchung speichern" wirksam.</Trans>
                                </p>
                            </section>
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0 border-0 p-0 m-0 mt-4"
                              data-testid="ea-entry-edit-section-zuordnung-steuer">
                        <legend className="text-sm font-semibold text-primary"><Trans>Zuordnung und Steuer</Trans></legend>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2 items-start">
                            <label className="form-control">
                                <span className="label-text"><Trans>Zahlungsart</Trans></span>
                                <select className="select select-bordered min-h-11 md:min-h-0" {...register('paymentMethod')}>
                                    <option value="">—</option>
                                    {sortGerman(reference?.payment_methods ?? [], (method) => method.kind).map((method) => (
                                        <option key={method.kind} value={method.kind}>{method.kind}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>EA-Projekt</Trans></span>
                                <select className="select select-bordered min-h-11 md:min-h-0" {...register('projectId')}>
                                    <option value="">—</option>
                                    {sortGerman(reference?.ea_projects ?? [], (project) => project.name).map((project) => (
                                        <option key={project.id} value={project.id}>{project.name}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="form-control">
                                <span className="label-text"><Trans>USt-Behandlung</Trans></span>
                                <select className="select select-bordered min-h-11 md:min-h-0" {...register('vatKind')}>
                                    <option value="">—</option>
                                    {sortGerman(reference?.vat_kinds ?? [], (vatKind) => vatKind).map((vatKind) => (
                                        <option key={vatKind} value={vatKind}>{vatKind}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="form-control md:col-span-2">
                                <span className="label-text"><Trans>Notiz</Trans></span>
                                <textarea className="textarea textarea-bordered" rows={2} {...register('note')}/>
                            </label>
                        </div>
                    </fieldset>

                    <p className="text-sm opacity-70 mt-4">
                        <Trans>Mit dem Datum ändern sich Monat und Buchungstag der Buchung.</Trans>
                    </p>

                    {saveError && (
                        <div className="alert alert-error text-sm mt-4" role="alert"><span>{saveError}</span></div>
                    )}

                    {/* #234: nur die Kopfzeile schließt den Dialog. „Abbrechen"
                        unten hatte dieselbe Wirkung ohne Unterschied. */}
                    {/* BE-12: der Fuß bleibt beim Scrollen sichtbar. */}
                    <div className="form-actions mt-4 sticky bottom-0 bg-base-100 py-3">
                        <button type="submit" className="btn btn-primary min-h-11 md:min-h-0"
                            disabled={!isValid || isSaving}>
                            <Trans>Buchung speichern</Trans>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
