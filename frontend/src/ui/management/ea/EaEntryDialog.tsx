import { useContext, useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
    createEaEntry,
    EUR_MONTHS as MONTHS,
    uploadEaDocument,
    type EaEntry,
    type EaEntryPayload,
    type EaOcrAnalysis,
    type EaReference,
} from '../../../logic/useEa';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { UIContext } from '../../components/UIContext';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { firstServerValidationError, hasReservedAngPrefix, isCalendarIsoDate, isFutureIsoDate, localTodayIsoDate } from '../../../logic/eaInputGuards';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { sortGerman } from '../../../logic/sortGerman';
import { OcrAnalysisCell } from './EaOcrAnalysisView';
import { kzFromE1a } from './kindCode';
import { CIRCLE_SCHEME_FROM_YEAR, suggestReceiptNo } from './receiptSuggestion';
import EaDialogHeader from './EaDialogHeader';
import EaReceiptPicker from './EaReceiptPicker';
import {createPreviewUrl, revokePreviewUrl} from '../../../logic/useEaDocumentIntake';

interface Props {
    year: number;
    /** Selected month in the cockpit; the dialog must not silently start in January. */
    month?: number;
    /** #79: fixed by the calling button, no direction select inside the dialog. */
    direction: 'income' | 'expense';
    /** #79: existing entries of the year, used for the receipt-number suggestion. */
    entries?: EaEntry[];
    reference?: EaReference;
    /**
     * #179: vorbelegter Entwurf (SV-Zahlung) aus der Übersicht. Er füllt nur
     * das Formular; gespeichert wird erst über „Buchung speichern" und damit
     * durch dieselbe Serverseite inklusive Monatssperre (D-97, D-104).
     */
    draft?: EaEntryDraft;
    /**
     * #168: the brand's `default_business_share` from `GET /ea/settings`. It is
     * the proposal for a new booking until a category with its own catalog
     * default is chosen, and never overrides a typed value.
     */
    defaultBusinessShare?: number;
    onClose: () => void;
    onCreated: () => void;
}

/** #179/#296: Felder, die ein vorbereiteter Entwurf vorbelegen darf. */
export interface EaEntryDraft {
    /** Ohne Monat bleibt der Monat des Cockpits bzw. des vorbelegten Datums maßgeblich. */
    month?: number;
    kindType: string;
    amountCents?: number;
    businessShare: number;
    description: string;
    /**
     * #180: Herkunft des Entwurfs. `sv` blendet den Beleg-Upload im selben
     * Flow ein; `intake` markiert einen Vorschlag aus dem Upload-Dialog.
     */
    draftKind?: 'sv';
    kind?: 'intake';
    /** #296: OCR-Vorschläge und Dateiname — alles bleibt im Ziel-Dialog editierbar. */
    receiptNo?: string;
    sourceFileName?: string;
    file?: File;
    date?: string;
    /**
     * #403: Nutzer hat in der Duplikat-Vorschau „bestehende verwenden" gewählt.
     * Die Buchung verknüpft über ihre Belegnummer mit diesem vorhandenen Beleg;
     * es wird keine zweite Datei hochgeladen und kein zweites Dokument erzeugt.
     */
    existingDocumentId?: number;
}


const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * #404: die deutsche Servermeldung (422) unverändert zeigen — zuerst die
 * Feldmeldung (`errors.*`), dann `error`/`message` der Antwort.
 */
const readServerError = (cause: unknown, fallback: string): string => {
    const fieldError = firstServerValidationError(cause);
    if (fieldError !== null) return fieldError;
    const info = isRecord(cause) && 'info' in cause ? cause.info : null;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && typeof info.message === 'string' && info.message.length > 0) return info.message;
    return fallback;
};

const isBusinessShare = (value: string): boolean => {
    if (value.trim() === '') return false;
    const share = Number(value);
    return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
};

/** #80: `YYYY-MM-DD` on a real calendar day — `2026-02-31` is rejected. */

/** Keeps the chosen day when the month changes; falls back to the 1st. */
const dayFromDate = (value: string): string => {
    const match = /^\d{4}-\d{2}-(\d{2})$/.exec(value.trim());
    return match ? match[1] : '01';
};

/** The last day of the given calendar month. */
const daysInMonth = (year: number, month: number): number =>
    new Date(Date.UTC(year, month, 0)).getUTCDate();

const dateForMonth = (year: number, month: number, day: string): string =>
    `${year}-${String(month).padStart(2, '0')}-${day}`;

// Built by a factory called inside the component: a `t` macro evaluated at
// module scope would run before i18n.activate() and crash (see main.tsx).
const createEaEntrySchema = () => z.object({
    month: z.string().refine((value) => {
        const month = Number(value);
        return value.trim() !== '' && Number.isInteger(month) && month >= 1 && month <= 12;
    }, t`Monat zwischen 1 und 12 wählen`),
    // #80: the exact booking day, validated as an ISO date.
    // #453: spiegelt `NotFutureDate` der API (Formular hat `noValidate`, das
    // HTML-`max` allein validiert nicht) — Zukunftsdaten sind ungültig.
    date: z.string()
        .refine(isCalendarIsoDate, t`Bitte ein gültiges Datum (JJJJ-MM-TT) angeben`)
        .refine((value) => !isFutureIsoDate(value), t`Das Datum darf nicht in der Zukunft liegen.`),
    // D-107: die Kategorie ist der Pflicht-Name der Einnahmen-/Ausgabenart aus
    // dem Katalog; es gibt kein Freitext-Feld mehr.
    kindType: z.string().min(1, t`Bitte eine Kategorie auswählen`),
    // BE-01: derselbe deutsche Parser wie für die Anzeige — Tausenderpunkte
    // (`1.234,56`) und die Float-Falle (`8,29`) sind damit abgedeckt.
    amountEuro: z.string().refine((value) => parseGermanEuroCents(value) !== null,
        t`Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.`),
    businessShare: z.string().refine(isBusinessShare,
        t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // #79: required and prefilled with a suggestion, but editable.
    // #459: Spiegel von `EaReceiptNumberGuard` (#211) — der reservierte
    // ANG-Kreis wird ausschließlich für Anlagegüter vergeben.
    receiptNo: z.string().trim().min(1, t`Bitte eine Belegnummer angeben`)
        .refine((value) => !hasReservedAngPrefix(value),
            t`Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.`),
    // D-104 / API: eine Buchung ohne Beschreibung ist unvollständig und wird
    // interaktiv blockiert, statt erst vom Server mit 422 abgelehnt zu werden.
    description: z.string().trim().min(1, t`Bitte eine Beschreibung angeben`)
        .max(190, t`Beschreibung darf höchstens 190 Zeichen lang sein`),
    // EUE-005/006: optionale Zuordnung, '' bedeutet "nicht gesetzt".
    paymentMethod: z.string(),
    projectId: z.string(),
    // EUE-039/040: optionale USt-Behandlung aus dem gepinnten Katalog.
    vatKind: z.string(),
});

type EaEntryFormValues = z.infer<ReturnType<typeof createEaEntrySchema>>;

/** The dialog defaults to the first month of the selected business year. */
const DEFAULT_MONTH = 1;

// The reference table stores descriptive labels such as
// "9190 - Provisionen und Lizenzen", but `e1a_code` only accepts up to 8
// characters. Keep the leading KZ digits, mirroring EaAssetController.
/** D-107: `9100 - Waren` → `Waren`; `E1B 9460 – Mieteinnahmen` → `Mieteinnahmen`. */
const catalogName = (e1a: string | null | undefined): string =>
    (e1a ?? '').replace(/^\s*(?:E1A|E1B)?\s*\d+\s*[-–—:.]?\s*/i, '').trim();

/** BE-02: ganze Cent als deutscher Euro-Text für die Erfolgsmeldung. */
const euroText = (cents: number): string => {
    const formatted = formatGermanEuroInput(cents);
    return formatted === '' ? '—' : `${formatted} €`;
};

export default function EaEntryDialog({
    year,
    month: selectedMonth,
    direction,
    entries,
    reference,
    draft,
    defaultBusinessShare = 100,
    onClose,
    onCreated,
}: Props) {
    // BE-02: Erfolgs-Toast über den optionalen UI-Kontext (Muster
    // `useDocumentDrop`) — ohne Provider bleibt er still statt zu werfen.
    const showToast = useContext(UIContext)?.showToast ?? (() => undefined);
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // #298: in jedem Modus gibt es denselben lokalen Beleg; der Intake-Draft
    // bringt ihn bereits mit. Das Formular ändert ihn erst beim Speichern.
    const [receiptSelection, setReceiptSelection] = useState<{file: File; previewUrl: string} | null>(() => {
        const file = draft?.kind === 'intake' ? draft.file : undefined;
        return file === undefined ? null : {file, previewUrl: createPreviewUrl(file)};
    });
    const receiptInputId = useId();
    // BE-09: Feldfehler und Eingaben sind per `aria-describedby`/`aria-invalid`
    // verknüpft; die IDs brauchen einen selector-freundlichen Präfix.
    const uid = useId().replace(/:/g, '');
    const monthErrorId = `${uid}-month-error`;
    const dateErrorId = `${uid}-date-error`;
    const kindTypeErrorId = `${uid}-kindType-error`;
    const amountErrorId = `${uid}-amountEuro-error`;
    const businessShareErrorId = `${uid}-businessShare-error`;
    const receiptNoErrorId = `${uid}-receiptNo-error`;
    const descriptionErrorId = `${uid}-description-error`;
    const formHintId = `${uid}-form-hint`;
    // #180: die Prüfung ist beratend; bei Abweichung verlangt das Speichern
    // eine ausdrückliche Bestätigung. Ein geprüfter Beleg wird nicht erneut
    // hochgeladen.
    const [svAnalysis, setSvAnalysis] = useState<EaOcrAnalysis | null>(null);
    // #403: ein gewählter vorhandener Beleg zählt als geprüfter Beleg — das
    // Speichern lädt dann nichts erneut hoch (Datei bleibt bewusst leer).
    const [receiptDocumentId, setReceiptDocumentId] = useState<number | null>(
        draft?.existingDocumentId ?? null,
    );
    const [svUploading, setSvUploading] = useState(false);
    const [svError, setSvError] = useState<string | null>(null);
    const [deviationConfirmed, setDeviationConfirmed] = useState(false);
    /** Picker and drop share one path, including the reset of a previous check. */
    const chooseReceiptFile = (file: File | null) => {
        if (receiptSelection !== null) revokePreviewUrl(receiptSelection.previewUrl);
        setReceiptSelection(file === null ? null : {file, previewUrl: createPreviewUrl(file)});
        setSvAnalysis(null);
        setSvError(null);
        setReceiptDocumentId(null);
        setDeviationConfirmed(false);
    };
    // #170: sobald der Anteil selbst eingetragen wurde, überschreibt ihn eine
    // Kategorieauswahl nicht mehr — die Katalogvorgabe gilt nur für den ersten
    // Setzvorgang, nie gegen einen Wert des Nutzers.
    const [shareEdited, setShareEdited] = useState(false);
    const eaEntrySchema = createEaEntrySchema();
    const list = entries ?? [];
    const initialMonth = selectedMonth !== undefined && selectedMonth >= 1 && selectedMonth <= 12
        ? selectedMonth
        : DEFAULT_MONTH;
    // #179/#296: Ein vorbereiteter Entwurf bestimmt Monat und Startwerte; ohne
    // ihn bleibt der Dialog bei der Auswahl des Cockpits. Ein OCR-Datum schlägt
    // den reinen Monatswert, weil es Tag und Monat zugleich festlegt.
    const intakeDate = draft?.kind === 'intake' && draft.date !== undefined && isCalendarIsoDate(draft.date)
        ? draft.date
        : undefined;
    const startMonth = intakeDate !== undefined
        ? Number(intakeDate.slice(5, 7))
        : (draft !== undefined && draft.month !== undefined && draft.month >= 1 && draft.month <= 12
            ? draft.month
            : initialMonth);
    const {register, control, setValue, getValues, handleSubmit,
        formState: {errors, isValid, isDirty}} = useForm<EaEntryFormValues>({
        resolver: zodResolver(eaEntrySchema),
        defaultValues: {
            month: String(startMonth),
            date: intakeDate ?? dateForMonth(year, startMonth, '01'),
            kindType: draft?.kindType ?? '',
            // BE-01: Intake- und SV-Entwurf werden gleich vorbelegt — mit
            // Tausenderpunkt (`1.234,56`), exakt wie der Parser sie wieder liest.
            amountEuro: draft === undefined
                ? ''
                : formatGermanEuroInput(draft.amountCents ?? 0),
            // #168: der gespeicherte Standard-Betriebsanteil ist der Vorschlag
            // für die neue Buchung; die Katalogvorgabe der Art hat Vorrang,
            // sobald eine Art mit eigenem Anteil gewählt ist (D-110).
            businessShare: String(draft?.businessShare ?? defaultBusinessShare),
            receiptNo: draft?.kind === 'intake'
                ? (draft.receiptNo?.trim() ?? '')
                : suggestReceiptNo(list, year, startMonth, direction),
            description: draft?.description || draft?.sourceFileName || '',
            paymentMethod: '',
            projectId: '',
            vatKind: '',
        },
        // `onChange` keeps `isValid` live for the disabled submit button. With
        // `onTouched` the last edited field stays untouched until focus moves,
        // so the button remained disabled after all fields were filled (#116).
        mode: 'onChange',
    });

    // #221/#239: Escape, ✕ und „Abbrechen" verwerfen keine getippten Werte still.
    // Ein gewählter oder bereits geprüfter Beleg gehört zum Entwurf, obwohl er
    // nicht im Formularzustand liegt. Der gemeinsame Schutz von `ModalShell`
    // liefert Wortlaut und den optionalen Provider-Fallback.
    const close = () => {
        if (receiptSelection !== null) revokePreviewUrl(receiptSelection.previewUrl);
        onClose();
    };
    const requestClose = useGuardedClose(
        close,
        isDirty || receiptSelection !== null || receiptDocumentId !== null,
    );
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: requestClose});

    const kinds = direction === 'income'
        ? (reference?.income_kinds ?? [])
        : (reference?.expense_kinds ?? []);
    // #235: sorted render copy only; `kinds` keeps the API order for lookups and payloads.
    const sortedKinds = sortGerman(kinds, (kind) => kind.type);

    // D-107: Kennzahl und Bezeichnung kommen lesend aus derselben
    // Katalogzeile wie der Kategoriename – nie aus dem Freitext.
    const kindTypeValue = useWatch({control, name: 'kindType'}) ?? '';
    const selectedKind = kinds.find((candidate) => candidate.type === kindTypeValue);
    const selectedCode = kzFromE1a(selectedKind?.e1a);
    const selectedName = catalogName(selectedKind?.e1a);
    const codeText = selectedCode ?? t`ohne KZ`;
    const isSvDraft = draft?.draftKind === 'sv';
    const needsDeviationConfirmation = isSvDraft && svAnalysis?.status === 'deviation' && !deviationConfirmed;
    const receiptNoValue = useWatch({control, name: 'receiptNo'}) ?? '';
    const dateValue = useWatch({control, name: 'date'}) ?? '';
    const canCheckReceipt = receiptSelection !== null && !svUploading
        && receiptNoValue.trim() !== '' && isCalendarIsoDate(dateValue);

    // #80: live Privatanteil, derived from the business share during rendering.
    const businessShareValue = useWatch({control, name: 'businessShare'}) ?? '';
    const businessShareNumber = Number(businessShareValue);
    const privateShare = businessShareValue.trim() !== ''
        && Number.isFinite(businessShareNumber)
        && businessShareNumber >= 0
        && businessShareNumber <= 100
        ? 100 - businessShareNumber
        : null;

    // D-107/D-110: die gewählte Kategorie setzt kind_type und den Vorgabewert
    // aus ihrer Katalogzeile, solange der Anteil noch nicht selbst eingetragen
    // wurde (#170). Ohne Anteil gilt 100 %; ein eigener Wert bleibt in jedem
    // Fall stehen. Der WEB-Abgleich einer 9100-Buchung ist kein Dialog mehr,
    // sondern der Monats-Check (D-117/D-118): er entscheidet über den
    // Abschluss, nicht über das Speichern.
    const selectCategory = (type: string) => {
        const kind = kinds.find((candidate) => candidate.type === type);
        setValue('kindType', type, {shouldValidate: true});
        if (!shareEdited) {
            setValue('businessShare', String(kind?.share_percent ?? defaultBusinessShare), {shouldValidate: true});
        }
    };

    // #79/#80: the date is the single source of truth for the booking day and
    // month. The month select writes a valid date in the new month (the day is
    // clamped to the month's length), and a date edit moves the select along —
    // no effect, the handler owns the write.
    const changeMonth = (value: string) => {
        const month = Number(value);
        const previousMonth = Number(getValues('month'));
        setValue('month', value, {shouldValidate: true});
        if (!Number.isInteger(month) || month < 1 || month > 12) return;
        const day = Math.min(Number(dayFromDate(getValues('date'))), daysInMonth(year, month));
        setValue('date', dateForMonth(year, month, String(day).padStart(2, '0')), {shouldValidate: true});
        // BE-03: die Belegnummer nur nachziehen, solange noch der Vorschlag
        // des alten Monats darinsteht. Eine getippte oder aus einem Entwurf
        // übernommene Nummer (z. B. vom Papierbeleg) bleibt beim Monatswechsel
        // stehen, statt still vom neuen Vorschlag überschrieben zu werden.
        const previousSuggestion = Number.isInteger(previousMonth) && previousMonth >= 1 && previousMonth <= 12
            ? suggestReceiptNo(list, year, previousMonth, direction)
            : null;
        if (previousSuggestion !== null && getValues('receiptNo') === previousSuggestion) {
            setValue('receiptNo', suggestReceiptNo(list, year, month, direction), {shouldValidate: true});
        }
    };

    const changeDate = (value: string) => {
        if (!isCalendarIsoDate(value)) return;
        setValue('month', String(Number(value.slice(5, 7))), {shouldValidate: true});
    };

    const dateField = register('date');

    /**
     * #180/#298: lädt den gewählten Beleg hoch und prüft ihn im selben Request.
     * Der Beleg trägt die Belegnummer des Formulars; verglichen wird nur der
     * erwartete Betrag, wenn einer der Entwürfe ihn mitbringt. Ein im Beleg
     * erkanntes Datum wird angezeigt, aber nicht gegen den Buchungstag geprüft
     * und deshalb nicht als Vergleichsgrund übermittelt. Nach einer
     * erfolgreichen Prüfung bleibt der Beleg geprüft und wird nicht erneut
     * hochgeladen.
     */
    const uploadSvReceipt = async () => {
        if (receiptSelection === null || !canCheckReceipt) return;
        setSvUploading(true);
        setSvError(null);

        try {
            const date = getValues('date');
            const month = Number(date.slice(5, 7));
            const {document, ocr} = await uploadEaDocument({
                file: receiptSelection.file,
                year,
                month: Number.isInteger(month) && month >= 1 && month <= 12 ? month : (draft?.month ?? startMonth),
                receipt_no: getValues('receiptNo').trim(),
                expected_amount_cents: isSvDraft
                    ? (draft?.amountCents ?? null)
                    : (draft?.kind === 'intake' ? draft.amountCents : null),
                draft_kind: isSvDraft ? 'sv' : (draft?.kind === 'intake' ? 'intake' : null),
            });
            setReceiptDocumentId(document.id);
            setSvAnalysis(ocr);
            setDeviationConfirmed(false);
            revokePreviewUrl(receiptSelection.previewUrl);
            setReceiptSelection(null);
        } catch (cause) {
            // BE-10: den deutschen Servergrund zeigen statt nur generisch zu melden.
            setSvError(readServerError(
                cause,
                t`Der Beleg konnte nicht geprüft werden. Prüfen Sie die Datei und versuchen Sie es erneut.`,
            ));
        } finally {
            setSvUploading(false);
        }
    };

    const submit = async (values: EaEntryFormValues) => {
        if (isSaving) return;
        // #180: eine erkannte Abweichung blockiert das Speichern nur bis zur
        // ausdrücklichen Bestätigung — die entgegengenommenen Werte bleiben.
        if (needsDeviationConfirmation) return;
        // BE-01: ganze Cent aus dem deutschen Parser — keine eigene Float-Rechnung.
        const amountCents = parseGermanEuroCents(values.amountEuro);
        if (amountCents === null) return;
        setIsSaving(true);
        setSaveError(null);
        const share = Number(values.businessShare);
        const kind = kinds.find((candidate) => candidate.type === values.kindType);
        const code = kzFromE1a(kind?.e1a);

        const payload: EaEntryPayload = {
            year,
            // #80: the date field is the single source of truth for month
            // and day; the visible month select mirrors it.
            month: Number(values.date.slice(5, 7)),
            // #80: only the day is taken from the date field.
            day: Number(dayFromDate(values.date)),
            // #79: fixed by the caller, not selectable in the dialog.
            direction,
            // D-107: die Kategorie ist der Katalogname, identisch mit der Art.
            kind_type: values.kindType,
            category: values.kindType,
            // EUE-033/048: bei 0 % ist die Buchung privat und erhält keine KZ.
            e1a_code: share === 0 ? null : code,
            business_share: share,
            // Korrekturen sind negativ (−70,00 € R-2026-005, −5,00 € A1-GUT)
            // und gehen mit Vorzeichen unverändert an den Server.
            amount_cents: amountCents,
            receipt_no: values.receiptNo,
            // D-104: die Beschreibung ist Pflicht und wird getrimmt gesendet.
            description: values.description.trim(),
            payment_method: values.paymentMethod === '' ? null : values.paymentMethod,
            ea_project_id: values.projectId === '' ? null : Number(values.projectId),
            vat_kind: values.vatKind === '' ? null : values.vatKind,
        };

        // #296/#298: eine gewählte Datei wird genau einmal beim Speichern
        // hochgeladen — ob aus dem aktiven Dialog oder aus einem Intake-/SV-
        // Entwurf. Ein Fehler verhindert die Buchung und lässt alle Werte stehen.
        // Ein bereits über „Beleg prüfen" hochgeladener Beleg wird nicht erneut
        // gesendet; nach einem erfolgreichen Upload bleibt er für einen erneuten
        // Speicherversuch unter seiner Dokument-ID erhalten.
        if (receiptSelection !== null && receiptDocumentId === null) {
            try {
                const uploadedMonth = Number(values.date.slice(5, 7));
                const uploaded = await uploadEaDocument({
                    file: receiptSelection.file,
                    year,
                    month: Number.isInteger(uploadedMonth) && uploadedMonth >= 1 && uploadedMonth <= 12
                        ? uploadedMonth
                        : draft?.month ?? startMonth,
                    receipt_no: values.receiptNo.trim(),
                    expected_amount_cents: isSvDraft
                        ? (draft?.amountCents ?? null)
                        : (draft?.kind === 'intake' ? draft.amountCents : null),
                    draft_kind: isSvDraft ? 'sv' : (draft?.kind === 'intake' ? 'intake' : null),
                });
                setReceiptDocumentId(uploaded.document.id);
                revokePreviewUrl(receiptSelection.previewUrl);
                setReceiptSelection(null);
            } catch (cause) {
                // BE-10: den deutschen Servergrund zeigen statt nur generisch zu melden.
                setSaveError(readServerError(
                    cause,
                    t`Der Beleg konnte nicht hochgeladen werden. Die Buchung wurde nicht gespeichert.`,
                ));
                setIsSaving(false);
                return;
            }
        }

        try {
            await createEaEntry(payload);
            // BE-02: sichtbare Rückmeldung mit Betrag und Buchungsmonat —
            // auch wenn der Monat außerhalb der sichtbaren Listenansicht liegt.
            const amountText = euroText(amountCents);
            const monthName = MONTHS[payload.month - 1] ?? String(payload.month);
            showToast('success', t`Buchung über ${amountText} gespeichert (${monthName} ${year}).`);
            onCreated();
            onClose();
        } catch (cause) {
            setSaveError(readServerError(
                cause,
                t`Die Buchung konnte nicht gespeichert werden. Prüfen Sie die Pflichtfelder und den Betriebsanteil in 5-%-Schritten.`,
            ));
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-entry-dialog-title"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                {/* BE-12: Kopf und Fuß bleiben beim Scrollen im langen Formular
                    sichtbar (sticky), statt erst am Ende erreichbar zu sein. */}
                <div className="sticky top-0 z-10 bg-base-100">
                <EaDialogHeader
                    titleId="ea-entry-dialog-title"
                    title={direction === 'income' ? <Trans>Neue Einnahme</Trans> : <Trans>Neue Ausgabe</Trans>}
                    intro={direction === 'income'
                        ? <Trans>Erfassen Sie eine Einnahme mit Betriebsanteil und Belegnummer.</Trans>
                        : <Trans>Erfassen Sie eine Ausgabe mit Betriebsanteil und Belegnummer.</Trans>}
                    onClose={requestClose}
                />
                </div>

                {/* BE-09: echtes Formular wie im Bearbeiten-Dialog — Enter in einem
                    Textfeld speichert; `noValidate`, weil Zod die Regeln besitzt. */}
                <form onSubmit={handleSubmit(submit)} noValidate>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-5">
                    <label className="form-control">
                        <span className="label-text"><Trans>Monat</Trans></span>
                        {/* #235: chronological order is factual — months stay in calendar order.
                            BE-14: `autoFocus` aufs erste Feld — die Fokus-Falle ehrt die
                            eigene Deklaration und lässt den Schließen-Knopf nicht zuerst
                            fokussieren. */}
                        <select className="select select-bordered min-h-11 md:min-h-0" {...register('month')}
                            onChange={(event) => changeMonth(event.target.value)} required autoFocus
                            aria-invalid={errors.month ? true : undefined}
                            aria-describedby={errors.month ? monthErrorId : undefined}>
                            {MONTHS.map((name, index) => (
                                <option key={name} value={String(index + 1)}>{name}</option>
                            ))}
                        </select>
                        {errors.month && <span id={monthErrorId} className="text-error-strong text-xs mt-1">{errors.month.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Datum</Trans></span>
                        <input type="date" className="input input-bordered min-h-11 md:min-h-0" max={localTodayIsoDate()} {...dateField}
                            onChange={(event) => {
                                void dateField.onChange(event);
                                changeDate(event.target.value);
                            }} required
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
                                {sortedKinds.map((kind) => (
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
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Betrag (€)</Trans></span>
                            <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                                {...register('amountEuro')} required
                                aria-invalid={errors.amountEuro ? true : undefined}
                                aria-describedby={errors.amountEuro ? amountErrorId : undefined}/>
                        </label>
                        <span className="text-xs opacity-70 mt-1">
                            <Trans>Negative Beträge kennzeichnen eine Korrektur.</Trans>
                        </span>
                        {errors.amountEuro && <span id={amountErrorId} className="text-error-strong text-xs mt-1">{errors.amountEuro.message}</span>}
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                            <input type="number" min={0} max={100} step={5} className="input input-bordered min-h-11 md:min-h-0"
                                {...register('businessShare', {onChange: () => setShareEdited(true)})} required
                                aria-invalid={errors.businessShare ? true : undefined}
                                aria-describedby={errors.businessShare ? businessShareErrorId : undefined}/>
                        </label>
                        {privateShare !== null && (
                            <span className="text-sm opacity-70 mt-1">
                                <Trans>Privatanteil: {privateShare} %</Trans>
                            </span>
                        )}
                        {errors.businessShare && <span id={businessShareErrorId} className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Belegnummer</Trans></span>
                            <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('receiptNo')} required
                                aria-invalid={errors.receiptNo ? true : undefined}
                                aria-describedby={errors.receiptNo ? receiptNoErrorId : undefined}/>
                            {errors.receiptNo && <span id={receiptNoErrorId} className="text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                        </label>
                        {/* F18: die 2026-Ausnahme (D-122) ist bewusst, kein offener
                            Fehler — der Hinweis steht nur vor 2027 und ändert
                            weder den Vorschlag noch die Feldwerte. */}
                        {year < CIRCLE_SCHEME_FROM_YEAR && (
                            <span className="block text-xs opacity-70 mt-1" data-testid="ea-receipt-number-hint">
                                <Trans>Für {year} bleibt „B-…“ bewusst die Vorgabe; E/A-Präfixe gelten ab 2027. Eine eigene Referenz können Sie über „Eigene Nr.“ in der Buchungsübersicht vergeben.</Trans>
                            </span>
                        )}
                    </div>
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
                            {sortGerman(reference?.vat_kinds ?? [], (kind) => kind).map((kind) => (
                                <option key={kind} value={kind}>{kind}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Beschreibung</Trans></span>
                        <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('description')} required
                            aria-invalid={errors.description ? true : undefined}
                            aria-describedby={errors.description ? descriptionErrorId : undefined}/>
                        {errors.description && <span id={descriptionErrorId} className="text-error-strong text-xs mt-1">{errors.description.message}</span>}
                    </label>
                </div>

                <div className="rounded-box border border-base-300 bg-base-200/50 p-3 mt-4 text-sm">
                    <p className="font-semibold"><Trans>Betriebsanteil</Trans></p>
                    <p className="opacity-70">
                        <Trans>Geben Sie den betrieblichen Anteil in 5-%-Schritten von 0 % bis 100 % an. Der Privatanteil ergibt sich aus 100 % abzüglich des Betriebsanteils.</Trans>
                    </p>
                </div>

                <div className="rounded-box border border-base-300 p-3 mt-4 text-sm"
                     data-testid="ea-entry-receipt-section">
                    <p className="font-semibold"><Trans>Beleg</Trans></p>
                    <p className="opacity-70">
                        <Trans>Wählen Sie einen Beleg aus oder legen Sie ihn hier ab. Die Vorschau erscheint vor dem Speichern; hochgeladen wird erst mit „Buchung speichern".</Trans>
                    </p>
                    {draft?.existingDocumentId !== undefined && (
                        <p className="alert alert-info mt-2" role="status" data-testid="ea-entry-existing-document">
                            <Trans>Es wird der vorhandene Beleg verwendet; es wird keine zweite Datei gespeichert. Die Buchung wird über die Belegnummer mit ihm verknüpft.</Trans>
                        </p>
                    )}
                    <EaReceiptPicker
                        file={receiptSelection?.file ?? null}
                        previewUrl={receiptSelection?.previewUrl ?? ''}
                        inputId={receiptInputId}
                        dropTestId="ea-sv-receipt-dropzone"
                        onSelect={chooseReceiptFile}
                        previewTestId="ea-entry-receipt-preview"
                        hint={isSvDraft
                            ? <Trans>PDF, PNG oder JPEG — der Beleg wird erst über „Beleg prüfen" geprüft.</Trans>
                            : <Trans>PDF, PNG oder JPEG — der Beleg wird erst mit „Buchung speichern" hochgeladen.</Trans>}
                        className="mt-2"
                    />
                    {isSvDraft && (
                        <div className="mt-3 border-t border-base-300 pt-3" data-testid="ea-sv-receipt">
                            <p className="font-semibold"><Trans>SV-Abbuchung als Beleg</Trans></p>
                            <p className="opacity-70">
                                <Trans>Laden Sie die Abbuchung der Sozialversicherung hoch. Die Prüfung vergleicht den erkannten Betrag mit diesem Entwurf; das erkannte Datum wird nur angezeigt, nicht geprüft. Sie bucht nichts und ändert keinen Wert.</Trans>
                            </p>
                            <button type="button" className="btn btn-primary btn-sm min-h-11 md:min-h-0 mt-2"
                                onClick={() => void uploadSvReceipt()}
                                disabled={!canCheckReceipt}>
                                {svUploading ? <Trans>Prüfung läuft …</Trans> : <Trans>Beleg prüfen</Trans>}
                            </button>
                            {svError && (
                                <div className="alert alert-error mt-2" role="alert"><span>{svError}</span></div>
                            )}
                            {svAnalysis !== null && receiptDocumentId !== null && (
                                <OcrAnalysisCell analysis={svAnalysis} documentId={receiptDocumentId} showText/>
                            )}
                            {svAnalysis?.status === 'deviation' && (
                                <label className="label mt-2 cursor-pointer justify-start gap-2 min-h-11">
                                    <input type="checkbox" className="checkbox checkbox-warning checkbox-sm"
                                        checked={deviationConfirmed}
                                        onChange={(event) => setDeviationConfirmed(event.target.checked)}/>
                                    <span className="text-sm"><Trans>Abweichung geprüft — Buchung trotzdem speichern</Trans></span>
                                </label>
                            )}
                        </div>
                    )}
                    <p className="text-xs opacity-70 mt-2">
                        <Trans>Der Beleg wird unter der oben eingetragenen Belegnummer gespeichert und belegt damit diese Buchung.</Trans>
                    </p>
                </div>

                {!isValid && (
                    <p id={formHintId} className="text-sm opacity-70 mt-4">
                        <Trans>Datum, Kategorie, Beschreibung und Belegnummer angeben sowie Betrag und Betriebsanteil in 5-%-Schritten.</Trans>
                    </p>
                )}
                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                {/* BE-12: der Fuß bleibt beim Scrollen sichtbar; BE-09: der
                    deaktivierte Speicher-Knopf verweist auf den Hinweis. */}
                <div className="form-actions mt-6 sticky bottom-0 bg-base-100 py-3">
                    <button type="button" className="btn btn-outline min-h-11 md:min-h-0" onClick={requestClose}><Trans>Abbrechen</Trans></button>
                    <button type="submit" className="btn btn-primary min-h-11 md:min-h-0"
                        aria-describedby={!isValid ? formHintId : undefined}
                        disabled={!isValid || isSaving || needsDeviationConfirmation}>
                        <Trans>Buchung speichern</Trans>
                    </button>
                </div>
                </form>
            </div>
        </div>
    );
}
