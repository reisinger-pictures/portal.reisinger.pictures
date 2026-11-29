import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatEuro } from '../../../logic/formatCurrency';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { createEaInvoiceCorrection, EUR_MONTHS, type EaEntry } from '../../../logic/useEa';

interface Props {
    entry: EaEntry;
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

/** Euro-Text (deutsches Komma erlaubt) → ganze Cent; null ist ein Feldfehler. */
const refundCentsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    const euro = Number(value.replace(',', '.'));
    if (!Number.isFinite(euro) || euro <= 0) return null;
    const cents = Math.round(euro * 100);
    return Number.isSafeInteger(cents) && cents >= 1 ? cents : null;
};

// Schema-Factory im Component-Body: ein `t`-Makro auf Modulebene würde vor
// i18n.activate() ausgewertet werden und abstürzen (siehe main.tsx).
const createCorrectionSchema = () => z.object({
    refundEuro: z.string().refine((value) => refundCentsOrNull(value) !== null,
        t`Bitte einen gültigen Rückzahlungsbetrag über null angeben`),
    reason: z.string().trim().min(1, t`Bitte einen Grund für die Korrektur angeben`),
});

type CorrectionFormValues = z.infer<ReturnType<typeof createCorrectionSchema>>;

const INITIAL: CorrectionFormValues = {
    refundEuro: '',
    reason: '',
};

export default function EaCorrectionDialog({entry, onClose, onCreated}: Props) {
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const {register, handleSubmit, formState: {errors, isValid}} = useForm<CorrectionFormValues>({
        resolver: zodResolver(createCorrectionSchema()),
        defaultValues: INITIAL,
        mode: 'onTouched',
    });

    const invoiceNumber = entry.receipt_no?.trim() ?? '';
    const canCorrect = invoiceNumber !== '';
    const entryDay = entryDayOf(entry);
    const monthName = EUR_MONTHS[entry.month - 1] ?? String(entry.month);
    // Ohne Buchungstag im Datensatz wird die Korrektur am heutigen Tag gebucht;
    // der Monat der Ursprungsbuchung bleibt in jedem Fall erhalten.
    const correctionDay = entryDay ?? new Date().getDate();
    const bookingDate = entryDay === null
        ? `${monthName} ${entry.year}`
        : `${pad(entryDay)}.${pad(entry.month)}.${entry.year}`;

    const submit = async (values: CorrectionFormValues) => {
        if (isSaving || !canCorrect) return;

        const refundCents = refundCentsOrNull(values.refundEuro);
        if (refundCents === null) return;

        setIsSaving(true);
        setError(null);

        try {
            await createEaInvoiceCorrection({
                invoice_number: invoiceNumber,
                refund_cents: refundCents,
                reason: values.reason.trim(),
                year: entry.year,
                month: entry.month,
                day: correctionDay,
            });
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
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id="ea-correction-dialog-title" className="text-xl font-semibold">
                            <Trans>Rechnungskorrektur</Trans>
                        </h2>
                        <p className="text-sm opacity-70">
                            <Trans>Die Korrektur hängt an der gewählten Buchung: Rechnungsnummer, Ursprungsbetrag und Datum sind vorbelegt. Erfasst werden nur Rückzahlungsbetrag und Grund.</Trans>
                        </p>
                    </div>
                    <button type="button" className="btn btn-circle btn-ghost btn-sm" onClick={onClose}
                        aria-label={t`Schließen`}>
                        <span aria-hidden="true">✕</span>
                    </button>
                </div>

                <dl className="mt-4 grid grid-cols-1 gap-2 rounded-box bg-base-200 p-3 text-sm sm:grid-cols-2">
                    <div>
                        <dt className="opacity-70"><Trans>Rechnungsnummer</Trans></dt>
                        <dd className="font-semibold">
                            {canCorrect ? invoiceNumber : <Trans>Nicht hinterlegt</Trans>}
                        </dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Ursprungsbetrag</Trans></dt>
                        <dd className="font-semibold">{formatEuro(entry.amount_cents / 100)}</dd>
                    </div>
                    <div>
                        <dt className="opacity-70"><Trans>Buchungsdatum</Trans></dt>
                        <dd className="font-semibold">{bookingDate}</dd>
                    </div>
                </dl>

                {!canCorrect && (
                    <div className="alert alert-warning mt-4" role="status">
                        <span>
                            <Trans>Für diese Buchung ist keine Rechnungsnummer hinterlegt. Eine Korrektur ist nicht möglich, weil die Ursprungsbuchung nicht eindeutig zugeordnet werden kann. Ergänzen Sie zuerst die Belegnummer der Buchung.</Trans>
                        </span>
                    </div>
                )}

                <form onSubmit={handleSubmit(submit)} className="grid grid-cols-1 gap-4 mt-4" noValidate>
                    <label className="form-control">
                        <span className="label-text"><Trans>Rückzahlung (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered" placeholder={t`70,00`}
                            {...register('refundEuro')} required/>
                        {errors.refundEuro && <span className="text-error-strong text-xs mt-1">{errors.refundEuro.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Grund der Korrektur</Trans></span>
                        <input type="text" className="input input-bordered" {...register('reason')} required/>
                        {errors.reason && <span className="text-error-strong text-xs mt-1">{errors.reason.message}</span>}
                    </label>

                    {error && (
                        <div className="alert alert-error text-sm" role="alert"><span>{error}</span></div>
                    )}

                    <div className="flex justify-end gap-2">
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
