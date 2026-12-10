import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { apiDownload } from '../../../api';
import { firstServerValidationError } from '../../../logic/eaInputGuards';
import { createEaInterneAusgabe, eaInterneAusgabePdfUrl, prepareEaClosing } from '../../../logic/useEa';
import { monthPdfFailure } from '../../../logic/eaMonthlySignatureUpload';
import { saveDownloadedFile } from '../../../logic/saveDownloadedFile';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import EaDialogHeader from './EaDialogHeader';

interface Props {
    year: number;
    month: number;
    onClose: () => void;
    onCreated: () => void;
}

/** Built inside the component: a module-scope `t` runs before i18n.activate(). */
const createSchema = () => z.object({
    day: z.string().refine((value) => {
        const day = Number(value);
        return value.trim() !== '' && Number.isInteger(day) && day >= 1 && day <= 31;
    }, t`Tag zwischen 1 und 31 angeben`),
    description: z.string().trim().min(1, t`Bitte eine Beschreibung angeben`),
    amountEuro: z.string().refine((value) => {
        if (value.trim() === '') return false;
        const amount = Number(value.replace(',', '.'));
        return Number.isFinite(amount) && amount > 0 && Math.round(amount * 100) >= 1;
    }, t`Bitte einen gültigen Betrag angeben`),
    businessShare: z.string().refine((value) => {
        const share = Number(value);
        return value.trim() !== '' && Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
    }, t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    // #172: optional eigene Nummer; die Systemnummer vergibt der Server.
    ownReceiptNo: z.string().trim().max(64, t`Eigene Belegnummer darf höchstens 64 Zeichen lang sein`),
});

type FormValues = z.infer<ReturnType<typeof createSchema>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the server's German reason from `ApiError.info`, never from raw JSON.
 * #404: zuerst die Feldmeldung aus `errors.*` (z. B. das Zukunftsdatum).
 */
const readServerError = (cause: unknown, fallback: string): string => {
    const fieldError = firstServerValidationError(cause);
    if (fieldError !== null) return fieldError;
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && typeof info.message === 'string' && info.message.length > 0) return info.message;
    return fallback;
};

export default function EaInterneAusgabeDialog({year, month, onClose, onCreated}: Props) {
    const schema = createSchema();
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [created, setCreated] = useState<{description: string; amountCents: number} | null>(null);
    const [isPreparingPdf, setIsPreparingPdf] = useState(false);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const {register, handleSubmit, control, formState: {errors, isValid}} = useForm<FormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            day: String(new Date().getDate()),
            description: '',
            amountEuro: '',
            businessShare: '100',
            ownReceiptNo: '',
        },
        // #175: `onChange` hält `isValid` live, damit der Speichern-Knopf schon
        // vor dem ersten Speicherversuch gesperrt bleibt und die Meldung am
        // Feld erscheint, statt den Nutzer erst mit dem Server-422 zu bremsen.
        mode: 'onChange',
    });
    const shareValue = useWatch({control, name: 'businessShare'}) ?? '';
    const privateShare = 100 - Number(shareValue);
    // #404: im laufenden Monat endet der Tag heute; in vergangenen Monaten
    // bleibt 31, künftige Monate weist der Server mit der deutschen Meldung ab.
    const now = new Date();
    const dayMax = now.getFullYear() === year && now.getMonth() + 1 === month ? now.getDate() : 31;

    const submit = async (values: FormValues) => {
        // #393-MEDIUM2: nach dem Erfolg ist diese Ausgabe gebucht — ein
        // zweites Absenden (auch per Enter) wäre eine stille Doppelbuchung.
        if (isSaving || created !== null) return;
        setIsSaving(true);
        setError(null);
        try {
            const amountCents = Math.round(Number(values.amountEuro.replace(',', '.')) * 100);
            await createEaInterneAusgabe({
                year,
                month,
                day: Number(values.day),
                description: values.description.trim(),
                amount_cents: amountCents,
                business_share: Number(values.businessShare),
                // Leer heißt "keine eigene Nummer": das Feld wird dann gar nicht
                // gesendet, statt einen leeren Wert zu schreiben.
                ...(values.ownReceiptNo.trim() === '' ? {} : {own_receipt_no: values.ownReceiptNo.trim()}),
            });
            setCreated({description: values.description.trim(), amountCents});
            onCreated();
        } catch (cause) {
            setError(readServerError(
                cause,
                t`Die interne Ausgabe konnte nicht erstellt werden. Bitte prüfen Sie Ihre Eingaben und versuchen Sie es erneut.`,
            ));
        } finally {
            setIsSaving(false);
        }
    };

    // #384/SB-01: die IA-Nummer steht erst nach der Abschlussvorbereitung in
    // der PDF — Vorbereitung und Download laufen nur aus diesem Klick, nie
    // beim Rendern (wie im Signaturdialog) und nie über ein sichtbares
    // `href` (Mittelklick/Kontextmenü würden die Vorbereitung umgehen).
    // Schlägt die Vorbereitung fehl, bleibt der Download aus und die
    // deutsche Meldung erscheint an der Alert-Stelle.
    const downloadPdf = async () => {
        if (isPreparingPdf || created === null) return;
        const entry = created;
        setIsPreparingPdf(true);
        setError(null);
        try {
            await prepareEaClosing(year, month);
            const {blob, filename} = await apiDownload(
                eaInterneAusgabePdfUrl(year, month, entry.description, entry.amountCents),
            );
            saveDownloadedFile(blob, filename, `Eigenbeleg-${year}-${String(month).padStart(2, '0')}.pdf`);
        } catch (cause) {
            setError(monthPdfFailure(
                cause,
                t`Das PDF der internen Ausgabe konnte nicht heruntergeladen werden.`,
            ).message);
        } finally {
            setIsPreparingPdf(false);
        }
    };

    return (
        <div className="modal modal-open" role="presentation">
            <div className="modal-box max-w-2xl" role="dialog" aria-modal="true"
                 aria-label={t`Interne Ausgabe erstellen`} ref={dialogRef}
                 data-testid="ea-month-interne-ausgabe-dialog">
                <EaDialogHeader
                    title={<Trans>Interne Ausgabe erstellen</Trans>}
                    titleClassName="card-title text-primary"
                    intro={<Trans>Mit einer internen Ausgabe dokumentieren Sie eine Ausgabe, für die keine externe Rechnung vorliegt. Die interne Ausgabe gilt als Beleg und zählt für den Monatsabschluss.</Trans>}
                    onClose={onClose}
                />
                <form onSubmit={handleSubmit((values) => void submit(values))} className="mt-4" noValidate>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 items-end">
                        {/*
                          * #175: die Meldung steht außerhalb des `<label>`, damit
                          * der zugängliche Name des Feldes auch im Fehlerfall nur
                          * das kurze Label bleibt (wie in den anderen Dialogen).
                          */}
                        <div>
                            <label className="form-control">
                                <span className="label-text"><Trans>Tag</Trans></span>
                                <input type="number" className="input input-bordered input-sm" min={1} max={dayMax}
                                       {...register('day')} required/>
                            </label>
                            {errors.day && <span className="text-error-strong text-xs mt-1">{errors.day.message}</span>}
                        </div>
                        <div>
                            <label className="form-control">
                                <span className="label-text"><Trans>Betrag (€)</Trans></span>
                                <input type="text" inputMode="decimal" className="input input-bordered input-sm"
                                       {...register('amountEuro')} required/>
                            </label>
                            {errors.amountEuro && <span className="text-error-strong text-xs mt-1">{errors.amountEuro.message}</span>}
                        </div>
                        <div className="md:col-span-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Beschreibung</Trans></span>
                                <input type="text" className="input input-bordered input-sm"
                                       {...register('description')} required/>
                            </label>
                            {errors.description && <span className="text-error-strong text-xs mt-1">{errors.description.message}</span>}
                        </div>
                        <div className="md:col-span-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Eigene Belegnummer</Trans></span>
                                <input type="text" className="input input-bordered input-sm" maxLength={64}
                                       aria-label={t`Eigene Belegnummer`}
                                       {...register('ownReceiptNo')}/>
                                <span className="text-xs opacity-70 mt-1">
                                    <Trans>Optional: Ihre eigene Referenz. Die Belegnummer vergibt das System.</Trans>
                                </span>
                            </label>
                            {errors.ownReceiptNo && <span className="text-error-strong text-xs mt-1">{errors.ownReceiptNo.message}</span>}
                        </div>
                        <div className="md:col-span-2">
                            <label className="form-control">
                                <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                                <input type="number" className="input input-bordered input-sm" min={0} max={100} step={5}
                                       {...register('businessShare')} required/>
                            </label>
                            {errors.businessShare && <span className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                        </div>
                        <p className="md:col-span-2 text-xs opacity-70">
                            <Trans>Privatanteil: {privateShare} %</Trans>
                        </p>
                    </div>
                    <div className="form-actions mt-6">
                        {created && (
                            <button type="button" className="btn btn-ghost btn-sm min-h-11"
                                    disabled={isPreparingPdf}
                                    aria-busy={isPreparingPdf}
                                    onClick={() => void downloadPdf()}>
                                <Trans>PDF der internen Ausgabe herunterladen</Trans>
                            </button>
                        )}
                        <button type="submit" className="btn btn-primary btn-sm"
                            disabled={!isValid || isSaving || created !== null} data-testid="ea-month-interne-ausgabe-save">
                            <Trans>Interne Ausgabe speichern</Trans>
                        </button>
                    </div>
                    {error && <p className="alert alert-error mt-3" role="alert">{error}</p>}
                </form>
            </div>
        </div>
    );
}
