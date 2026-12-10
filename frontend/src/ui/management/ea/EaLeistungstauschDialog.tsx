import { useEffect, useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
    createEaLeistungstausch,
    EUR_MONTHS as MONTHS,
    uploadEaDocument,
    type EaEntry,
    type EaLeistungstauschPayload,
    type EaReference,
} from '../../../logic/useEa';
import { parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { sortGerman } from '../../../logic/sortGerman';
import { firstServerValidationError, localTodayIsoDate } from '../../../logic/eaInputGuards';
import { parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { createPreviewUrl, revokePreviewUrl } from '../../../logic/useEaDocumentIntake';
import { suggestReceiptNo } from './receiptSuggestion';
import EaDialogHeader from './EaDialogHeader';
import EaReceiptPicker from './EaReceiptPicker';

interface Props {
    year: number;
    /** Selected month in the cockpit; the dialog must not silently start in January. */
    month?: number;
    /** Existing entries of the year, used for the receipt-number suggestion. */
    entries: EaEntry[];
    reference?: EaReference;
    onClose: () => void;
    onCreated: () => void;
}

/** D-114/D-115: the one kind that exists as an income and as an expense. */
const LEISTUNGSTAUSCH = 'Leistungstausch';

/**
 * D-115 keeps **one** receipt number for both rows. D-122 knows only the
 * circles E and A, so the shared number is suggested in the E circle (the
 * document is the received side); the expense row carries the same number
 * unchanged. No third circle is introduced.
 */
const SHARED_RECEIPT_DIRECTION = 'income' as const;

/** SB-05: deutscher Euro-Text über den gemeinsamen Parser — ganze Cent, nie Float. */
const amountCentsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    // #402/Item 11: derselbe deutsche Parser wie überall — „1.234,56“ wird
    // zu 123456 Cent statt an der Tausendergruppe zu scheitern.
    return parseGermanEuroCents(value);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** #404: die deutsche Servermeldung (422) unverändert zeigen, Feldmeldung zuerst. */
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

/** `YYYY-MM-DD` on a real calendar day — `2026-02-31` is rejected. */
const isIsoDate = (value: string): boolean => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
};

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
const createEaLeistungstauschSchema = () => {
    // The server books barter amounts with `min:1`; a negative correction is not
    // a barter. Zero and unparseable values are blocked interactively.
    const amountEuro = z.string().refine((value) => {
        const cents = amountCentsOrNull(value);
        return cents !== null && cents > 0;
    }, t`Bitte einen positiven Betrag angeben`);
    const businessShare = z.string().refine(isBusinessShare,
        t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`);

    return z.object({
        month: z.string().refine((value) => {
            const month = Number(value);
            return value.trim() !== '' && Number.isInteger(month) && month >= 1 && month <= 12;
        }, t`Monat zwischen 1 und 12 wählen`),
        // The date is the single source of truth for month and day.
        date: z.string().refine(isIsoDate, t`Bitte ein gültiges Datum (JJJJ-MM-TT) angeben`),
        receiptNo: z.string().trim().min(1, t`Bitte eine Belegnummer angeben`),
        description: z.string().trim().min(1, t`Bitte eine Beschreibung angeben`)
            .max(190, t`Beschreibung darf höchstens 190 Zeichen lang sein`),
        // D-115: gleich hohe Beträge sind der Standard, abweichende erlaubt.
        sameAmounts: z.boolean(),
        incomeType: z.string().min(1, t`Bitte eine Einnahme-Kategorie auswählen`),
        incomeAmountEuro: amountEuro,
        incomeBusinessShare: businessShare,
        expenseType: z.string().min(1, t`Bitte eine Ausgabe-Kategorie auswählen`),
        // Only validated when "Beträge gleich" is unchecked; the field is
        // hidden while the single shared amount drives both sides.
        expenseAmountEuro: z.string(),
        expenseBusinessShare: businessShare,
    }).superRefine((values, ctx) => {
        if (values.sameAmounts) return;
        const cents = amountCentsOrNull(values.expenseAmountEuro);
        if (cents !== null && cents > 0) return;
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['expenseAmountEuro'],
            message: t`Bitte einen positiven Betrag angeben`,
        });
    });
};

type EaLeistungstauschFormValues = z.infer<ReturnType<typeof createEaLeistungstauschSchema>>;

const DEFAULT_MONTH = 1;

export default function EaLeistungstauschDialog({
    year, month: selectedMonth, entries, reference, onClose, onCreated,
}: Props) {
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // #298: exactly one optional receipt belongs to both bookings. The local
    // file is only uploaded together with the shared save.
    const [receiptSelection, setReceiptSelection] = useState<{file: File; previewUrl: string} | null>(null);
    // SB-09: nach erfolgreichem Upload bleibt die Dokument-ID für den Retry
    // erhalten — dieselbe Datei wird nie ein zweites Mal hochgeladen.
    const [uploadedReceiptDocumentId, setUploadedReceiptDocumentId] = useState<number | null>(null);
    // SB-08: eine selbst getippte Belegnummer wird vom Monatswechsel nicht
    // mehr still durch den neuen Vorschlag ersetzt.
    const [receiptEdited, setReceiptEdited] = useState(false);
    const receiptInputId = useId();
    const chooseReceiptFile = (file: File | null) => {
        if (receiptSelection !== null) revokePreviewUrl(receiptSelection.previewUrl);
        setUploadedReceiptDocumentId(null);
        setReceiptSelection(file === null ? null : {file, previewUrl: createPreviewUrl(file)});
    };
    const close = () => {
        if (receiptSelection !== null) revokePreviewUrl(receiptSelection.previewUrl);
        onClose();
    };
    const leistungstauschSchema = createEaLeistungstauschSchema();
    const incomeKinds = reference?.income_kinds ?? [];
    const expenseKinds = reference?.expense_kinds ?? [];
    // #235: sorted render copies; the default-kind lookups keep the API order.
    const sortedIncomeKinds = sortGerman(incomeKinds, (kind) => kind.type);
    const sortedExpenseKinds = sortGerman(expenseKinds, (kind) => kind.type);
    const defaultIncomeType = incomeKinds.find((kind) => kind.type === LEISTUNGSTAUSCH)?.type ?? '';
    const defaultExpenseType = expenseKinds.find((kind) => kind.type === LEISTUNGSTAUSCH)?.type ?? '';
    const initialMonth = selectedMonth !== undefined && selectedMonth >= 1 && selectedMonth <= 12
        ? selectedMonth
        : DEFAULT_MONTH;

    const {register, control, setValue, getValues, handleSubmit, formState: {errors, isValid, isDirty}} =
        useForm<EaLeistungstauschFormValues>({
            resolver: zodResolver(leistungstauschSchema),
            defaultValues: {
                month: String(initialMonth),
                date: dateForMonth(year, initialMonth, '01'),
                receiptNo: suggestReceiptNo(entries, year, initialMonth, SHARED_RECEIPT_DIRECTION),
                description: '',
                sameAmounts: true,
                incomeType: defaultIncomeType,
                incomeAmountEuro: '',
                // D-115: beide Betriebsanteile sind mit 100 % vorbelegt.
                incomeBusinessShare: '100',
                expenseType: defaultExpenseType,
                expenseAmountEuro: '',
                expenseBusinessShare: '100',
            },
            mode: 'onChange',
        });

    // #393-LOW5: Schließen über den bestehenden `close`-Wrapper, aber erst
    // nach Rückfrage bei ungespeicherten Eingaben (Formular oder Beleg).
    const requestClose = useGuardedClose(close, isDirty || receiptSelection !== null);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: requestClose});

    const sameAmounts = useWatch({control, name: 'sameAmounts'}) !== false;
    const incomeTypeValue = useWatch({control, name: 'incomeType'}) ?? '';
    const expenseTypeValue = useWatch({control, name: 'expenseType'}) ?? '';

    // The reference is fetched in parallel with the cockpit, so it can arrive
    // after this dialog mounted. Apply the pinned Leistungstausch default once
    // the lists are known instead of leaving both selects empty.
    useEffect(() => {
        if (defaultIncomeType !== '' && incomeTypeValue === '') {
            setValue('incomeType', defaultIncomeType, {shouldValidate: true});
        }
        if (defaultExpenseType !== '' && expenseTypeValue === '') {
            setValue('expenseType', defaultExpenseType, {shouldValidate: true});
        }
    }, [defaultExpenseType, defaultIncomeType, expenseTypeValue, incomeTypeValue, setValue]);

    // The month select writes a valid date in the new month (the day is clamped
    // to the month's length), and a date edit moves the select along.
    const changeMonth = (value: string) => {
        const month = Number(value);
        setValue('month', value, {shouldValidate: true});
        if (!Number.isInteger(month) || month < 1 || month > 12) return;
        const day = Math.min(Number(dayFromDate(getValues('date'))), daysInMonth(year, month));
        setValue('date', dateForMonth(year, month, String(day).padStart(2, '0')), {shouldValidate: true});
        // SB-08: den Vorschlag nur nachziehen, solange das Feld unberührt ist.
        if (!receiptEdited) {
            setValue('receiptNo', suggestReceiptNo(entries, year, month, SHARED_RECEIPT_DIRECTION), {shouldValidate: true});
        }
    };

    const changeDate = (value: string) => {
        if (!isIsoDate(value)) return;
        const month = Number(value.slice(5, 7));
        const previousMonth = getValues('month');
        setValue('month', String(month), {shouldValidate: true});
        // SB-08: derselbe Schutz beim Datumswechsel in einen anderen Monat.
        if (!receiptEdited && String(month) !== previousMonth) {
            setValue('receiptNo', suggestReceiptNo(entries, year, month, SHARED_RECEIPT_DIRECTION), {shouldValidate: true});
        }
    };

    const dateField = register('date');
    const receiptField = register('receiptNo');

    const submit = async (values: EaLeistungstauschFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);

        const incomeCents = amountCentsOrNull(values.incomeAmountEuro);
        const expenseCents = values.sameAmounts
            ? incomeCents
            : amountCentsOrNull(values.expenseAmountEuro);
        if (incomeCents === null || expenseCents === null) {
            setIsSaving(false);
            return;
        }

        const payload: EaLeistungstauschPayload = {
            year,
            month: Number(values.date.slice(5, 7)),
            day: Number(dayFromDate(values.date)),
            description: values.description.trim(),
            receipt_no: values.receiptNo.trim(),
            income: {
                type: values.incomeType,
                amount_cents: incomeCents,
                business_share: Number(values.incomeBusinessShare),
            },
            expense: {
                type: values.expenseType,
                amount_cents: expenseCents,
                business_share: Number(values.expenseBusinessShare),
            },
        };

        // #298: der Beleg wird genau einmal hochgeladen, bevor eine der beiden
        // Buchungen entsteht. Ein Fehler lässt das Formular stehen und legt
        // keine der beiden Seiten an.
        // SB-09: gelingt der Upload und scheitert danach das Speichern, bleibt
        // die Dokument-ID stehen — der Retry lädt dieselbe Datei nicht erneut
        // hoch und die Meldung sagt, dass der Beleg bereits gespeichert ist.
        let receiptDocumentId = uploadedReceiptDocumentId;
        if (receiptSelection !== null && receiptDocumentId === null) {
            try {
                const uploadedMonth = Number(values.date.slice(5, 7));
                const uploaded = await uploadEaDocument({
                    file: receiptSelection.file,
                    year,
                    month: Number.isInteger(uploadedMonth) && uploadedMonth >= 1 && uploadedMonth <= 12
                        ? uploadedMonth
                        : initialMonth,
                    receipt_no: values.receiptNo.trim(),
                    expected_amount_cents: incomeCents,
                    expected_date: values.date,
                    draft_kind: null,
                });
                receiptDocumentId = uploaded.document.id;
                setUploadedReceiptDocumentId(receiptDocumentId);
            } catch {
                setSaveError(t`Der Beleg konnte nicht hochgeladen werden. Der Leistungstausch wurde nicht gespeichert.`);
                setIsSaving(false);
                return;
            }
        }

        try {
            await createEaLeistungstausch(payload);
            onCreated();
            close();
        } catch (cause) {
            const serverText = readServerError(
                cause,
                t`Der Leistungstausch konnte nicht gespeichert werden. Prüfen Sie die Pflichtfelder und die Betriebsanteile in 5-%-Schritten.`,
            );
            setSaveError(receiptDocumentId !== null
                ? `${serverText} ${t`Der Beleg wurde bereits gespeichert und wird beim erneuten Speichern wiederverwendet.`}`
                : serverText);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-leistungstausch-dialog-title"
                 data-testid="ea-leistungstausch-dialog"
                 className="max-h-dvh w-full max-w-3xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId="ea-leistungstausch-dialog-title"
                    title={<Trans>Neuer Leistungstausch</Trans>}
                    intro={<Trans>Erhaltene und erbrachte Leistung in einem Schritt: Ein Speichern erzeugt eine Einnahme und eine Ausgabe mit gemeinsamer Belegnummer.</Trans>}
                    onClose={requestClose}
                />

                {/* SB-07: ein echtes Formular — Enter in einem Textfeld speichert
                    wie in den Schwester-Dialogen. */}
                <form onSubmit={handleSubmit((values) => void submit(values))} noValidate>
                {/* Error texts sit outside the <label> so the accessible name of
                    each field stays the short label, even while invalid. */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Monat</Trans></span>
                            {/* #235: chronological order is factual — months stay in calendar order. */}
                            <select className="select select-bordered min-h-11 md:min-h-0" {...register('month')}
                                aria-invalid={errors.month ? true : undefined}
                                aria-describedby={errors.month ? 'ea-leistungstausch-month-error' : undefined}
                                onChange={(event) => changeMonth(event.target.value)} required>
                                {MONTHS.map((name, index) => (
                                    <option key={name} value={String(index + 1)}>{name}</option>
                                ))}
                            </select>
                        </label>
                        {errors.month && <span id="ea-leistungstausch-month-error" className="block text-error-strong text-xs mt-1">{errors.month.message}</span>}
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Datum</Trans></span>
                            <input type="date" className="input input-bordered min-h-11 md:min-h-0" max={localTodayIsoDate()} {...dateField}
                                aria-invalid={errors.date ? true : undefined}
                                aria-describedby={errors.date ? 'ea-leistungstausch-date-error' : undefined}
                                onChange={(event) => {
                                    void dateField.onChange(event);
                                    changeDate(event.target.value);
                                }} required/>
                        </label>
                        {errors.date && <span id="ea-leistungstausch-date-error" className="block text-error-strong text-xs mt-1">{errors.date.message}</span>}
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Belegnummer</Trans></span>
                            <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...receiptField}
                                aria-invalid={errors.receiptNo ? true : undefined}
                                aria-describedby={errors.receiptNo ? 'ea-leistungstausch-receipt-error' : undefined}
                                onChange={(event) => {
                                    void receiptField.onChange(event);
                                    setReceiptEdited(true);
                                }} required/>
                        </label>
                        {errors.receiptNo && <span id="ea-leistungstausch-receipt-error" className="block text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Beschreibung</Trans></span>
                            <input type="text" className="input input-bordered min-h-11 md:min-h-0" {...register('description')}
                                aria-invalid={errors.description ? true : undefined}
                                aria-describedby={errors.description ? 'ea-leistungstausch-description-error' : undefined} required/>
                        </label>
                        {errors.description && <span id="ea-leistungstausch-description-error" className="block text-error-strong text-xs mt-1">{errors.description.message}</span>}
                    </div>
                </div>

                <label className="label cursor-pointer justify-start gap-3 mt-4 min-h-11">
                    <input type="checkbox" className="checkbox checkbox-sm" {...register('sameAmounts')}/>
                    <span className="label-text"><Trans>Beträge gleich</Trans></span>
                </label>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mt-4">
                    <fieldset className="rounded-box border border-base-300 p-4">
                        <legend className="px-2 text-sm font-semibold"><Trans>Einnahme (erhaltene Leistung)</Trans></legend>
                        <div className="grid grid-cols-1 gap-3">
                            <div>
                                <label className="form-control">
                                    <span className="label-text"><Trans>Kategorie Einnahme</Trans></span>
                                    <select className="select select-bordered min-h-11 md:min-h-0" {...register('incomeType')}
                                        aria-invalid={errors.incomeType ? true : undefined}
                                        aria-describedby={errors.incomeType ? 'ea-leistungstausch-income-type-error' : undefined} required>
                                        <option value="">—</option>
                                        {sortedIncomeKinds.map((kind) => (
                                            <option key={kind.type} value={kind.type}>{kind.type}</option>
                                        ))}
                                    </select>
                                </label>
                                {/* SB-10: leere Liste von „nichts gewählt“ unterscheiden. */}
                                {incomeKinds.length === 0 && (
                                    <span className="block text-xs opacity-70 mt-1">
                                        {reference === undefined
                                            ? <Trans>Kategorien werden geladen …</Trans>
                                            : <Trans>Keine Einnahme-Kategorie verfügbar.</Trans>}
                                    </span>
                                )}
                                {errors.incomeType && <span id="ea-leistungstausch-income-type-error" className="block text-error-strong text-xs mt-1">{errors.incomeType.message}</span>}
                            </div>
                            {sameAmounts && (
                                <div>
                                    <label className="form-control">
                                        <span className="label-text"><Trans>Betrag (€)</Trans></span>
                                        <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                                            aria-invalid={errors.incomeAmountEuro ? true : undefined}
                                            aria-describedby={errors.incomeAmountEuro ? 'ea-leistungstausch-income-amount-error' : undefined}
                                            {...register('incomeAmountEuro')} required/>
                                    </label>
                                    <span className="block text-xs opacity-70 mt-1">
                                        <Trans>Der Betrag gilt für Einnahme und Ausgabe.</Trans>
                                    </span>
                                    {errors.incomeAmountEuro && <span id="ea-leistungstausch-income-amount-error" className="block text-error-strong text-xs mt-1">{errors.incomeAmountEuro.message}</span>}
                                </div>
                            )}
                            {!sameAmounts && (
                                <div>
                                    <label className="form-control">
                                        <span className="label-text"><Trans>Betrag Einnahme (€)</Trans></span>
                                        <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                                            aria-invalid={errors.incomeAmountEuro ? true : undefined}
                                            aria-describedby={errors.incomeAmountEuro ? 'ea-leistungstausch-income-amount-error' : undefined}
                                            {...register('incomeAmountEuro')} required/>
                                    </label>
                                    {errors.incomeAmountEuro && <span id="ea-leistungstausch-income-amount-error" className="block text-error-strong text-xs mt-1">{errors.incomeAmountEuro.message}</span>}
                                </div>
                            )}
                            <div>
                                <label className="form-control">
                                    <span className="label-text"><Trans>Betriebsanteil Einnahme (%)</Trans></span>
                                    <input type="number" min={0} max={100} step={5} className="input input-bordered min-h-11 md:min-h-0"
                                        aria-invalid={errors.incomeBusinessShare ? true : undefined}
                                        aria-describedby={errors.incomeBusinessShare ? 'ea-leistungstausch-income-share-error' : undefined}
                                        {...register('incomeBusinessShare')} required/>
                                </label>
                                {errors.incomeBusinessShare && <span id="ea-leistungstausch-income-share-error" className="block text-error-strong text-xs mt-1">{errors.incomeBusinessShare.message}</span>}
                            </div>
                        </div>
                    </fieldset>

                    <fieldset className="rounded-box border border-base-300 p-4">
                        <legend className="px-2 text-sm font-semibold"><Trans>Ausgabe (erbrachte Leistung)</Trans></legend>
                        <div className="grid grid-cols-1 gap-3">
                            <div>
                                <label className="form-control">
                                    <span className="label-text"><Trans>Kategorie Ausgabe</Trans></span>
                                    <select className="select select-bordered min-h-11 md:min-h-0" {...register('expenseType')}
                                        aria-invalid={errors.expenseType ? true : undefined}
                                        aria-describedby={errors.expenseType ? 'ea-leistungstausch-expense-type-error' : undefined} required>
                                        <option value="">—</option>
                                        {sortedExpenseKinds.map((kind) => (
                                            <option key={kind.type} value={kind.type}>{kind.type}</option>
                                        ))}
                                    </select>
                                </label>
                                {expenseKinds.length === 0 && (
                                    <span className="block text-xs opacity-70 mt-1">
                                        {reference === undefined
                                            ? <Trans>Kategorien werden geladen …</Trans>
                                            : <Trans>Keine Ausgabe-Kategorie verfügbar.</Trans>}
                                    </span>
                                )}
                                {errors.expenseType && <span id="ea-leistungstausch-expense-type-error" className="block text-error-strong text-xs mt-1">{errors.expenseType.message}</span>}
                            </div>
                            {!sameAmounts && (
                                <div>
                                    <label className="form-control">
                                        <span className="label-text"><Trans>Betrag Ausgabe (€)</Trans></span>
                                        <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                                            aria-invalid={errors.expenseAmountEuro ? true : undefined}
                                            aria-describedby={errors.expenseAmountEuro ? 'ea-leistungstausch-expense-amount-error' : undefined}
                                            {...register('expenseAmountEuro')} required/>
                                    </label>
                                    {errors.expenseAmountEuro && <span id="ea-leistungstausch-expense-amount-error" className="block text-error-strong text-xs mt-1">{errors.expenseAmountEuro.message}</span>}
                                </div>
                            )}
                            <div>
                                <label className="form-control">
                                    <span className="label-text"><Trans>Betriebsanteil Ausgabe (%)</Trans></span>
                                    <input type="number" min={0} max={100} step={5} className="input input-bordered min-h-11 md:min-h-0"
                                        aria-invalid={errors.expenseBusinessShare ? true : undefined}
                                        aria-describedby={errors.expenseBusinessShare ? 'ea-leistungstausch-expense-share-error' : undefined}
                                        {...register('expenseBusinessShare')} required/>
                                </label>
                                {errors.expenseBusinessShare && <span id="ea-leistungstausch-expense-share-error" className="block text-error-strong text-xs mt-1">{errors.expenseBusinessShare.message}</span>}
                            </div>
                        </div>
                    </fieldset>
                </div>

                <div className="rounded-box border border-base-300 bg-base-200/50 p-3 mt-4 text-sm">
                    <p className="font-semibold"><Trans>Gemeinsame Stammdaten</Trans></p>
                    <p className="opacity-70">
                        <Trans>Beide Buchungen tragen dieselbe Belegnummer und Beschreibung. Die Kennzahlen und Kategorien kommen aus den gewählten Katalogarten.</Trans>
                    </p>
                </div>

                <section className="rounded-box border border-base-300 p-3 mt-4 text-sm"
                         data-testid="ea-leistungstausch-receipt-section">
                    <p className="font-semibold"><Trans>Beleg</Trans></p>
                    <p className="opacity-70">
                        <Trans>Ein optionaler Beleg gilt für beide Buchungen. Er wird erst mit „Leistungstausch speichern" unter der gemeinsamen Belegnummer hochgeladen.</Trans>
                    </p>
                    <EaReceiptPicker
                        file={receiptSelection?.file ?? null}
                        previewUrl={receiptSelection?.previewUrl ?? ''}
                        inputId={receiptInputId}
                        dropTestId="ea-leistungstausch-receipt-dropzone"
                        onSelect={chooseReceiptFile}
                        previewTestId="ea-leistungstausch-receipt-preview"
                        hint={<Trans>PDF, PNG oder JPEG — die Vorschau erscheint vor dem Speichern.</Trans>}
                        className="mt-2"
                    />
                </section>

                {!isValid && (
                    <p className="text-sm opacity-70 mt-4">
                        <Trans>Datum, beide Kategorien, Beschreibung und Belegnummer angeben sowie Beträge und Betriebsanteile in 5-%-Schritten.</Trans>
                    </p>
                )}
                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-outline min-h-11" onClick={requestClose}><Trans>Abbrechen</Trans></button>
                    <button type="submit" className="btn btn-primary min-h-11"
                        disabled={!isValid || isSaving}>
                        <Trans>Leistungstausch speichern</Trans>
                    </button>
                </div>
                </form>
            </div>
        </div>
    );
}
