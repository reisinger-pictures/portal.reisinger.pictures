import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
    createEaEntry,
    EUR_MONTHS as MONTHS,
    type EaEntry,
    type EaReference,
} from '../../../logic/useEa';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { suggestReceiptNo } from './receiptSuggestion';

interface Props {
    year: number;
    /** Selected month in the cockpit; the dialog must not silently start in January. */
    month?: number;
    /** #79: fixed by the calling button, no direction select inside the dialog. */
    direction: 'income' | 'expense';
    /** #79: existing entries of the year, used for the receipt-number suggestion. */
    entries?: EaEntry[];
    reference?: EaReference;
    onClose: () => void;
    onCreated: () => void;
}

/** Mirrors the previous `Math.round(Number(value.replace(',', '.')) * 100)` plus its guards. */
const amountCentsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    const amount = Number(value.replace(',', '.'));
    if (!Number.isFinite(amount)) return null;
    const cents = Math.round(amount * 100);
    return Number.isFinite(cents) && cents >= 0 ? cents : null;
};

const isBusinessShare = (value: string): boolean => {
    if (value.trim() === '') return false;
    const share = Number(value);
    return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
};

/** #80: `YYYY-MM-DD` on a real calendar day — `2026-02-31` is rejected. */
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
const createEaEntrySchema = () => z.object({
    month: z.string().refine((value) => {
        const month = Number(value);
        return value.trim() !== '' && Number.isInteger(month) && month >= 1 && month <= 12;
    }, t`Monat zwischen 1 und 12 wählen`),
    // #80: the exact booking day, validated as an ISO date.
    date: z.string().refine(isIsoDate, t`Bitte ein gültiges Datum (JJJJ-MM-TT) angeben`),
    kindType: z.string().min(1, t`Bitte eine Art auswählen`),
    amountEuro: z.string().refine((value) => amountCentsOrNull(value) !== null,
        t`Bitte einen gültigen Betrag angeben`),
    businessShare: z.string().refine(isBusinessShare,
        t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // #79: required and prefilled with a suggestion, but editable.
    receiptNo: z.string().trim().min(1, t`Bitte eine Belegnummer angeben`),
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
const kzFromE1a = (e1a: string | null | undefined): string | null => {
    const match = e1a?.match(/^\d+/);
    return match ? match[0] : null;
};

export default function EaEntryDialog({year, month: selectedMonth, direction, entries, reference, onClose, onCreated}: Props) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const eaEntrySchema = createEaEntrySchema();
    const list = entries ?? [];
    const initialMonth = selectedMonth !== undefined && selectedMonth >= 1 && selectedMonth <= 12
        ? selectedMonth
        : DEFAULT_MONTH;
    const {register, control, setValue, getValues, handleSubmit, formState: {errors, isValid}} = useForm<EaEntryFormValues>({
        resolver: zodResolver(eaEntrySchema),
        defaultValues: {
            month: String(initialMonth),
            date: dateForMonth(year, initialMonth, '01'),
            kindType: '',
            amountEuro: '',
            businessShare: '100',
            receiptNo: suggestReceiptNo(list, year, initialMonth),
            paymentMethod: '',
            projectId: '',
            vatKind: '',
        },
        // `onTouched` keeps isValid live for the disabled submit button without
        // firing validation on the very first keystroke.
        mode: 'onTouched',
    });

    const kinds = direction === 'income'
        ? (reference?.income_kinds ?? [])
        : (reference?.expense_kinds ?? []);

    // #80: live Privatanteil, derived from the business share during rendering.
    const businessShareValue = useWatch({control, name: 'businessShare'}) ?? '';
    const businessShareNumber = Number(businessShareValue);
    const privateShare = businessShareValue.trim() !== ''
        && Number.isFinite(businessShareNumber)
        && businessShareNumber >= 0
        && businessShareNumber <= 100
        ? 100 - businessShareNumber
        : null;

    // EUE-033/048: die Art aus dem Referenzartefakt bestimmt den Betriebsanteil
    // (z. B. 0 % für private Posten). Der Wert bleibt überschreibbar.
    const selectKind = (type: string) => {
        const kind = kinds.find((candidate) => candidate.type === type);
        const share = kind?.share_percent;

        setValue('kindType', type, {shouldValidate: true});
        if (share !== null && share !== undefined) {
            setValue('businessShare', String(share), {shouldValidate: true});
        }
    };

    // #79/#80: the date is the single source of truth for the booking day and
    // month. The month select writes a valid date in the new month (the day is
    // clamped to the month's length), and a date edit moves the select along —
    // no effect, the handler owns the write.
    const changeMonth = (value: string) => {
        const month = Number(value);
        setValue('month', value, {shouldValidate: true});
        if (!Number.isInteger(month) || month < 1 || month > 12) return;
        const day = Math.min(Number(dayFromDate(getValues('date'))), daysInMonth(year, month));
        setValue('date', dateForMonth(year, month, String(day).padStart(2, '0')), {shouldValidate: true});
        setValue('receiptNo', suggestReceiptNo(list, year, month), {shouldValidate: true});
    };

    const changeDate = (value: string) => {
        if (!isIsoDate(value)) return;
        setValue('month', String(Number(value.slice(5, 7))), {shouldValidate: true});
    };

    const dateField = register('date');

    const submit = async (values: EaEntryFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);

        const amountCents = Math.round(Number(values.amountEuro.replace(',', '.')) * 100);
        const share = Number(values.businessShare);
        const kind = kinds.find((candidate) => candidate.type === values.kindType);

        try {
            await createEaEntry({
                year,
                // #80: the date field is the single source of truth for month
                // and day; the visible month select mirrors it.
                month: Number(values.date.slice(5, 7)),
                // #80: only the day is taken from the date field.
                day: Number(dayFromDate(values.date)),
                // #79: fixed by the caller, not selectable in the dialog.
                direction,
                kind_type: values.kindType,
                // EUE-033/048: bei 0 % ist die Buchung privat und erhält keine KZ.
                e1a_code: share === 0 ? null : kzFromE1a(kind?.e1a),
                business_share: share,
                amount_cents: amountCents,
                receipt_no: values.receiptNo,
                payment_method: values.paymentMethod === '' ? null : values.paymentMethod,
                ea_project_id: values.projectId === '' ? null : Number(values.projectId),
                vat_kind: values.vatKind === '' ? null : values.vatKind,
            });
            onCreated();
            onClose();
        } catch {
            setSaveError(t`Die Buchung konnte nicht gespeichert werden. Prüfen Sie die Pflichtfelder und den Betriebsanteil in 5-%-Schritten.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-entry-dialog-title"
                 className="w-full max-w-2xl rounded-box bg-base-100 p-6 shadow-xl">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id="ea-entry-dialog-title" className="text-xl font-semibold">
                            {direction === 'income' ? <Trans>Neue Einnahme</Trans> : <Trans>Neue Ausgabe</Trans>}
                        </h2>
                        <p className="text-sm opacity-70">
                            {direction === 'income'
                                ? <Trans>Erfassen Sie eine Einnahme mit Betriebsanteil und Belegnummer.</Trans>
                                : <Trans>Erfassen Sie eine Ausgabe mit Betriebsanteil und Belegnummer.</Trans>}
                        </p>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={onClose} aria-label={t`Schließen`}>
                        <Trans>Schließen</Trans>
                    </button>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-5">
                    <label className="form-control">
                        <span className="label-text"><Trans>Monat</Trans></span>
                        <select className="select select-bordered" {...register('month')}
                            onChange={(event) => changeMonth(event.target.value)} required>
                            {MONTHS.map((name, index) => (
                                <option key={name} value={String(index + 1)}>{name}</option>
                            ))}
                        </select>
                        {errors.month && <span className="text-error text-xs mt-1">{errors.month.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Datum</Trans></span>
                        <input type="date" className="input input-bordered" {...dateField}
                            onChange={(event) => {
                                void dateField.onChange(event);
                                changeDate(event.target.value);
                            }} required/>
                        {errors.date && <span className="text-error text-xs mt-1">{errors.date.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Art</Trans></span>
                        <select className="select select-bordered" {...register('kindType')}
                            onChange={(event) => selectKind(event.target.value)} required>
                            <option value="">—</option>
                            {kinds.map((kind) => (
                                <option key={kind.type} value={kind.type}>{kind.type}</option>
                            ))}
                        </select>
                        {errors.kindType && <span className="text-error text-xs mt-1">{errors.kindType.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betrag (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered"
                            {...register('amountEuro')} required/>
                        {errors.amountEuro && <span className="text-error text-xs mt-1">{errors.amountEuro.message}</span>}
                    </label>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                            <input type="number" min={0} max={100} step={5} className="input input-bordered"
                                {...register('businessShare')} required/>
                        </label>
                        {privateShare !== null && (
                            <span className="text-sm opacity-70 mt-1">
                                <Trans>Privatanteil: {privateShare} %</Trans>
                            </span>
                        )}
                        {errors.businessShare && <span className="text-error text-xs mt-1">{errors.businessShare.message}</span>}
                    </div>
                    <label className="form-control">
                        <span className="label-text"><Trans>Belegnummer</Trans></span>
                        <input type="text" className="input input-bordered" {...register('receiptNo')} required/>
                        {errors.receiptNo && <span className="text-error text-xs mt-1">{errors.receiptNo.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Zahlungsart</Trans></span>
                        <select className="select select-bordered" {...register('paymentMethod')}>
                            <option value="">—</option>
                            {(reference?.payment_methods ?? []).map((method) => (
                                <option key={method.kind} value={method.kind}>{method.kind}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Projekt</Trans></span>
                        <select className="select select-bordered" {...register('projectId')}>
                            <option value="">—</option>
                            {(reference?.ea_projects ?? []).map((project) => (
                                <option key={project.id} value={project.id}>{project.name}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>USt-Behandlung</Trans></span>
                        <select className="select select-bordered" {...register('vatKind')}>
                            <option value="">—</option>
                            {(reference?.vat_kinds ?? []).map((kind) => (
                                <option key={kind} value={kind}>{kind}</option>
                            ))}
                        </select>
                    </label>
                </div>

                <div className="rounded-box border border-base-300 bg-base-200/50 p-3 mt-4 text-sm">
                    <p className="font-semibold"><Trans>Betriebsanteil</Trans></p>
                    <p className="opacity-70">
                        <Trans>Geben Sie den betrieblichen Anteil in 5-%-Schritten von 0 % bis 100 % an. Der Privatanteil ergibt sich aus 100 % abzüglich des Betriebsanteils.</Trans>
                    </p>
                </div>

                {!isValid && (
                    <p className="text-sm opacity-70 mt-4">
                        <Trans>Datum, Art und Belegnummer angeben sowie Betrag und Betriebsanteil in 5-%-Schritten.</Trans>
                    </p>
                )}
                {saveError && (
                    <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
                )}

                <div className="flex justify-end gap-2 mt-6">
                    <button type="button" className="btn btn-outline" onClick={onClose}><Trans>Abbrechen</Trans></button>
                    <button type="button" className="btn btn-primary" onClick={handleSubmit(submit)} disabled={!isValid || isSaving}>
                        <Trans>Buchung speichern</Trans>
                    </button>
                </div>
            </div>
        </div>
    );
}
