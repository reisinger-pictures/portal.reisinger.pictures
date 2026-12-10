import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { isCalendarIsoDate, isFutureIsoDate, localTodayIsoDate } from '../../../logic/eaInputGuards';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { createEaInvoiceCorrection, EUR_MONTHS, type EaEntry } from '../../../logic/useEa';
import { useUI } from '../../components/UIContext';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    entry: EaEntry;
    /**
     * RE-05: already-booked entries of the year. When the caller passes them,
     * the dialog derives the already-refunded total (and caps the input at
     * the remainder); without them the cap is the original amount and the
     * server remains the authority on the sum of all partial refunds.
     */
    entries?: EaEntry[];
    onClose: () => void;
    onCreated: () => void;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * `day` ist als optionales Feld im TypeScript-Interface von `EaEntry`
 * deklariert (`day?: number | null`). Die Prüfung bleibt strukturell, damit ein
 * fehlendes Feld nie als `undefined` in den Korrektur-Payload rutscht.
 */
const entryDayOf = (entry: EaEntry): number | null => {
    if (!('day' in entry)) return null;
    const value = entry.day;
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 31
        ? value
        : null;
};

/** RE-04: Rückzahlungsbetrag als deutsche Euro-Eingabe → ganze Cent. */
const refundCentsOrNull = (value: string): number | null => {
    const cents = parseGermanEuroCents(value);
    return cents !== null && cents > 0 ? cents : null;
};

/** Ganze Cent als deutsche Anzeige mit Tausenderpunkten (`1.200,00 €`). */
const euroText = (cents: number): string => {
    const formatted = formatGermanEuroInput(cents);
    return formatted === '' ? '—' : `${formatted} €`;
};

// Schema-Factory im Component-Body: ein `t`-Makro auf Modulebene würde vor
// i18n.activate() ausgewertet werden und abstürzen (siehe main.tsx).
const createCorrectionSchema = (maxRefundCents: number) => {
    const maxText = euroText(maxRefundCents);
    return z.object({
        // RE-03: Zielzeitraum ist der Rückzahlungszeitraum, nicht der Monat
        // der Ursprungsbuchung. Default heute, nie in der Zukunft (#404).
        refundDate: z.string()
            .refine(isCalendarIsoDate, t`Bitte ein gültiges Rückzahlungsdatum angeben (JJJJ-MM-TT)`)
            .refine((value) => !isFutureIsoDate(value), t`Das Rückzahlungsdatum darf nicht in der Zukunft liegen.`),
        refundEuro: z.string()
            .refine((value) => refundCentsOrNull(value) !== null,
                t`Bitte einen gültigen Rückzahlungsbetrag über null angeben, z. B. 1.234,56.`)
            // RE-05: die Summe aller Teilrückzahlungen darf die Rechnung
            // nicht übersteigen — die Eingabe wird am Restbetrag gekappt.
            .refine((value) => {
                const cents = refundCentsOrNull(value);
                return cents !== null && cents <= maxRefundCents;
            }, t`Der Betrag überschreitet den noch möglichen Rückzahlungsbetrag von ${maxText}.`),
        reason: z.string().trim().min(1, t`Bitte einen Grund für die Korrektur angeben`),
    });
};

type CorrectionFormValues = z.infer<ReturnType<typeof createCorrectionSchema>>;

export default function EaCorrectionDialog({entry, entries, onClose, onCreated}: Props) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const {showToast} = useUI();
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const invoiceNumber = entry.receipt_no?.trim() ?? '';
    const canCorrect = invoiceNumber !== '';

    // RE-05: bereits gebuchte Teilrückzahlungen dieser Rechnung (negative
    // `Rechnungskorrektur`-Buchungen mit der stabilen externen ID). Ohne
    // übergebene Einträge ist nur der Ursprungsbetrag bekannt — dann kappt
    // die Eingabe am Ursprungsbetrag und der Server prüft die Summe aller
    // Teilrückzahlungen (Hinweis im Formular sagt genau das).
    const alreadyRefundedCents = entries === undefined || invoiceNumber === ''
        ? null
        : entries
            .filter((candidate) => candidate.category === 'Rechnungskorrektur'
                && candidate.receipt_no?.trim() === invoiceNumber
                && (candidate.external_id ?? '').startsWith(`invoice-correction:${invoiceNumber}:`))
            .reduce((sum, candidate) => sum + (candidate.amount_cents < 0 ? -candidate.amount_cents : 0), 0);
    const remainingCents = alreadyRefundedCents === null
        ? entry.amount_cents
        : Math.max(0, entry.amount_cents - alreadyRefundedCents);

    const {register, control, handleSubmit, formState: {errors, isValid}} = useForm<CorrectionFormValues>({
        resolver: zodResolver(createCorrectionSchema(remainingCents)),
        defaultValues: {
            // RE-03: heute — der Rückzahlungszeitraum, nicht das Ursprungsdatum.
            refundDate: localTodayIsoDate(),
            refundEuro: '',
            reason: '',
        },
        mode: 'onTouched',
    });

    const entryDay = entryDayOf(entry);
    const monthName = EUR_MONTHS[entry.month - 1] ?? String(entry.month);
    // Nur das Ursprungsdatum wird lesend gezeigt; ohne Buchungstag wird
    // keine Tageszahl erfunden (RE-03).
    const bookingDate = entryDay === null
        ? `${monthName} ${entry.year}`
        : `${pad(entryDay)}.${pad(entry.month)}.${entry.year}`;

    // RE-03: der Zielzeitraum folgt dem Rückzahlungsdatum und wird explizit
    // angezeigt, damit die Buchung nicht still im Ursprungsmonat landet.
    const refundDateValue = useWatch({control, name: 'refundDate'}) ?? '';
    const refundPeriod = isCalendarIsoDate(refundDateValue)
        ? {
            monthName: EUR_MONTHS[Number(refundDateValue.slice(5, 7)) - 1] ?? refundDateValue.slice(5, 7),
            year: refundDateValue.slice(0, 4),
        }
        : null;
    const periodMonthName = refundPeriod?.monthName ?? '';
    const periodYear = refundPeriod?.year ?? '';

    const submit = async (values: CorrectionFormValues) => {
        if (isSaving || !canCorrect) return;

        const refundCents = refundCentsOrNull(values.refundEuro);
        if (refundCents === null || !isCalendarIsoDate(values.refundDate)) return;

        setIsSaving(true);
        setError(null);

        try {
            // RE-03: Jahr/Monat/Tag stammen aus dem Rückzahlungsdatum. Der
            // Server nimmt den Zielzeitraum unabhängig vom Rechnungsdatum an
            // (Vertrag: `year`/`month` bezeichnen den Rückzahlungszeitraum)
            // — keine Serveränderung nötig.
            const refundYear = Number(values.refundDate.slice(0, 4));
            const refundMonth = Number(values.refundDate.slice(5, 7));
            const refundDay = Number(values.refundDate.slice(8, 10));
            await createEaInvoiceCorrection({
                invoice_number: invoiceNumber,
                refund_cents: refundCents,
                reason: values.reason.trim(),
                year: refundYear,
                month: refundMonth,
                day: refundDay,
            });
            // RE-06: Erfolg sichtbar bestätigen (Betrag + Zeitraum), statt
            // den Dialog kommentarlos zu schließen.
            const refundText = euroText(refundCents);
            const toastMonthName = EUR_MONTHS[refundMonth - 1] ?? String(refundMonth);
            showToast('success', t`Rückzahlung über ${refundText} gebucht (${toastMonthName} ${refundYear}).`);
            onCreated();
            onClose();
        } catch (cause) {
            setError(cause instanceof Error && cause.message.trim() !== ''
                ? cause.message
                : t`Die Rechnungskorrektur konnte nicht gebucht werden. Bitte erneut versuchen.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-correction-dialog-title"
                 data-testid="ea-correction-dialog"
                 className="max-h-dvh w-full max-w-lg overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <EaDialogHeader
                    titleId="ea-correction-dialog-title"
                    title={<Trans>Rechnungskorrektur</Trans>}
                    intro={<Trans>Die Korrektur hängt an der gewählten Buchung: Rechnungsnummer, Ursprungsbetrag und Ursprungsdatum sind vorbelegt. Erfasst werden Rückzahlungsdatum, Rückzahlungsbetrag und Grund.</Trans>}
                    onClose={onClose}
                />

                <dl className="mt-4 grid grid-cols-1 gap-2 rounded-box bg-base-200 p-3 text-sm sm:grid-cols-2">
                    <div>
                        <dt className="opacity-70"><Trans>Rechnungsnummer</Trans></dt>
                        <dd className="font-semibold">
                            {canCorrect ? invoiceNumber : <Trans>Wird erst mit der Abschlussvorbereitung vergeben</Trans>}
                        </dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Ursprungsbetrag</Trans></dt>
                        <dd className="font-semibold">{euroText(entry.amount_cents)}</dd>
                    </div>
                    {alreadyRefundedCents !== null && (
                        <div>
                            <dt className="opacity-70"><Trans>Bereits korrigiert</Trans></dt>
                            <dd className="font-semibold">{euroText(alreadyRefundedCents)}</dd>
                        </div>
                    )}
                    <div>
                        <dt className="opacity-70"><Trans>Noch möglich</Trans></dt>
                        <dd className="font-semibold">{euroText(remainingCents)}</dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Ursprungsdatum</Trans></dt>
                        <dd className="font-semibold">{bookingDate}</dd>
                    </div>
                </dl>

                {!canCorrect && (
                    <div className="alert alert-warning mt-4" role="status">
                        <span>
                            <Trans>Für diese Buchung ist noch keine Rechnungsnummer vergeben — sie wird erst mit der Abschlussvorbereitung vergeben. Eine Korrektur ist erst möglich, wenn die Ursprungsbuchung eine Nummer trägt.</Trans>
                        </span>
                    </div>
                )}

                <form onSubmit={handleSubmit(submit)} className="grid grid-cols-1 gap-4 mt-4" noValidate>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Rückzahlungsdatum</Trans></span>
                            <input type="date" className="input input-bordered" max={localTodayIsoDate()}
                                {...register('refundDate')} required/>
                        </label>
                        <span className="block text-xs opacity-70 mt-1" data-testid="ea-correction-period" aria-live="polite">
                            {refundPeriod !== null
                                ? <Trans>Gebucht in {periodMonthName} {periodYear}</Trans>
                                : <Trans>Bitte ein gültiges Rückzahlungsdatum angeben</Trans>}
                        </span>
                        {errors.refundDate && <span className="text-error-strong text-xs mt-1">{errors.refundDate.message}</span>}
                    </div>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Rückzahlung (€)</Trans></span>
                            <input type="text" inputMode="decimal" className="input input-bordered" placeholder={t`1.234,56`}
                                {...register('refundEuro')} required/>
                        </label>
                        {alreadyRefundedCents === null && (
                            <span className="block text-xs opacity-70 mt-1">
                                <Trans>Bereits gebuchte Teilrückzahlungen werden vom Server gegen die Rechnungssumme geprüft — er lehnt Überziehungen ab.</Trans>
                            </span>
                        )}
                        {errors.refundEuro && <span className="text-error-strong text-xs mt-1">{errors.refundEuro.message}</span>}
                    </div>
                    <label className="form-control">
                        <span className="label-text"><Trans>Grund der Korrektur</Trans></span>
                        <input type="text" className="input input-bordered" {...register('reason')} required/>
                        {errors.reason && <span className="text-error-strong text-xs mt-1">{errors.reason.message}</span>}
                    </label>

                    {error && (
                        <div className="alert alert-error text-sm" role="alert"><span>{error}</span></div>
                    )}

                    <div className="form-actions">
                        <button type="button" className="btn btn-outline" onClick={onClose}><Trans>Abbrechen</Trans></button>
                        <button type="submit" className="btn btn-primary" disabled={!isValid || !canCorrect || isSaving}>
                            <Trans>Rechnungskorrektur buchen</Trans>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
