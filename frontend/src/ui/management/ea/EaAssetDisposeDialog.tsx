import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatEuro } from '../../../logic/formatCurrency';
import { formatGermanEuroInput, parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import { isCalendarIsoDate } from '../../../logic/eaInputGuards';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { useGuardedClose } from '../../components/ModalConfirmContext';
import { disposeEaAsset, type EaAsset, type EaAssetDisposalResult } from '../../../logic/useEa';
import EaDialogHeader from './EaDialogHeader';

/** Local calendar date as `YYYY-MM-DD`; a Stichtag must not be in the future. */
const todayIso = (): string => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
};

/** Ein leerer Erlös ist 0 ct; die Eingabe bleibt deutscher Euro-Text. */
const proceedsCents = (value: string): number => {
    const cents = parseGermanEuroCents(value);
    return cents === null ? 0 : Math.max(0, cents);
};

const createSchema = (purchaseDate: string) => {
    const today = todayIso();

    return z.object({
        disposedOn: z.string()
            .refine(isCalendarIsoDate, t`Bitte ein gültiges Ausscheidungsdatum wählen`)
            .refine((value) => !isCalendarIsoDate(value) || value <= today,
                t`Das Ausscheidungsdatum darf nicht in der Zukunft liegen`)
            // #444: mirror the backend bounds (purchase_date, bookable from
            // 2026) — the API stays the authority and answers 422 beyond them.
            .refine((value) => !isCalendarIsoDate(value) || value >= purchaseDate,
                t`Das Ausscheidungsdatum darf nicht vor dem Anschaffungsdatum liegen.`)
            .refine((value) => !isCalendarIsoDate(value) || value.slice(0, 4) >= '2026',
                t`Das Ausscheidungsdatum muss in einem Buchungsjahr ab 2026 liegen.`),
        proceedsEuro: z.string().refine((value) => value.trim() === '' || parseGermanEuroCents(value) !== null,
            t`Bitte einen gültigen Erlös in Euro angeben`),
        reason: z.string().max(2000, t`Die Begründung darf höchstens 2000 Zeichen lang sein`),
    });
};

type DisposeFormValues = z.infer<ReturnType<typeof createSchema>>;

export interface EaAssetDisposeDialogProps {
    asset: EaAsset;
    istNutzungseinlage: boolean;
    onClose: () => void;
    onDisposed: (result: EaAssetDisposalResult) => void;
    onError: (message: string) => void;
}

/**
 * #348: geführte Ausscheidung im bestehenden Anlagenverzeichnis bzw. in den
 * Nutzungseinlagen. Der Stichtag wird serverseitig validiert; die AfA-Kürzung
 * und die Buchungen erfolgen ausschließlich im Backend. Ein Fehler (z. B. 409)
 * erscheint im Dialog — es gibt keinen Erfolgs-Toast, solange nichts gespeichert
 * wurde.
 */
export default function EaAssetDisposeDialog({
    asset, istNutzungseinlage, onClose, onDisposed, onError,
}: EaAssetDisposeDialogProps) {
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const purchaseDate = asset.purchase_date.slice(0, 10);
    const today = todayIso();
    const schema = createSchema(purchaseDate);
    const {register, control, handleSubmit, formState: {errors, isDirty}} = useForm<DisposeFormValues>({
        resolver: zodResolver(schema),
        defaultValues: {
            disposedOn: todayIso(),
            proceedsEuro: formatGermanEuroInput(0),
            reason: '',
        },
        mode: 'onTouched',
    });
    // #394/M9: same guarded close as the edit dialog — Escape/✕ ask before
    // discarding a changed disposal form; the footer has no second close.
    const requestClose = useGuardedClose(onClose, isDirty);
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: requestClose});
    const proceedsInput = useWatch({control, name: 'proceedsEuro'});
    const disposedOnInput = useWatch({control, name: 'disposedOn'}) ?? '';
    const proceedsPreview = formatEuro(proceedsCents(proceedsInput ?? '') / 100);
    // #444: a date outside [purchase_date, today] or before the first
    // bookable year disables the confirmation instead of offering a 422.
    const dateOutOfBounds = isCalendarIsoDate(disposedOnInput)
        && (disposedOnInput < purchaseDate || disposedOnInput.slice(0, 4) < '2026' || disposedOnInput > today);

    const assetName = asset.name;
    const submit = async (values: DisposeFormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);
        try {
            const result = await disposeEaAsset(asset.id, {
                disposed_on: values.disposedOn,
                // #370: a Nutzungseinlage leaves purely privately — no proceeds.
                disposal_proceeds_cents: istNutzungseinlage ? 0 : proceedsCents(values.proceedsEuro),
                reason: values.reason.trim() === '' ? null : values.reason.trim(),
            });
            onDisposed(result);
            onClose();
        } catch (error) {
            const message = error instanceof Error && error.message !== ''
                ? error.message
                : t`Das Anlagegut konnte nicht ausgeschieden werden. Bitte erneut versuchen.`;
            setSaveError(message);
            onError(message);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="ea-dispose-title"
                 className="max-h-dvh w-full max-w-xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl"
                 data-testid="ea-asset-dispose-dialog">
                <EaDialogHeader
                    titleId="ea-dispose-title"
                    title={istNutzungseinlage
                        ? <Trans>Nutzungseinlage ausscheiden</Trans>
                        : <Trans>Anlagegut ausscheiden</Trans>}
                    intro={istNutzungseinlage
                        ? <Trans>{assetName} · Stichtag und Begründung</Trans>
                        : <Trans>{assetName} · Stichtag und Erlös</Trans>}
                    onClose={requestClose}
                />

                {!istNutzungseinlage && (
                    <p className="text-sm mt-4">
                        <Trans>Bis 30.06. wird die Jahres-AfA des Ausscheidungsjahres halbiert, ab 01.07. bleibt sie voll. Danach entsteht keine AfA mehr; das Jahr bleibt als letztes Nutzungsjahr im Verzeichnis sichtbar.</Trans>
                    </p>
                )}
                <p className="text-sm opacity-70 mt-1" data-testid="ea-dispose-booking-hint">
                    {istNutzungseinlage
                        ? <Trans>Für eine Nutzungseinlage wird keine Buchung erzeugt; das Gut scheidet nur aus.</Trans>
                        : <Trans>Bei Betriebsvermögen bucht das Portal den Erlös auf 9060 „Verkauf Anlagegüter" und den Restbuchwert auf 9210 „Restbuchwert verkaufter Anlagegüter".</Trans>}
                </p>

                <div className="grid grid-cols-1 gap-4 mt-4">
                    <label className="form-control">
                        <span className="label-text"><Trans>Ausscheidungsdatum (Stichtag)</Trans></span>
                        <input type="date" className="input input-bordered" {...register('disposedOn')} required
                               min={purchaseDate} max={today}
                               aria-invalid={errors.disposedOn ? true : undefined}
                               aria-describedby={errors.disposedOn
                                   ? 'ea-asset-dispose-date-error ea-dispose-date-hint'
                                   : 'ea-dispose-date-hint'}
                               data-testid="ea-dispose-date" />
                        {errors.disposedOn && (
                            <span id="ea-asset-dispose-date-error" className="text-error-strong text-xs mt-1">{errors.disposedOn.message}</span>
                        )}
                    </label>
                    {/* A11y: der Hinweis steht außerhalb des Labels; das
                        Datum referenziert ihn per aria-describedby weiter. */}
                    <span id="ea-dispose-date-hint" className="text-xs opacity-70 mt-1" data-testid="ea-dispose-date-hint">
                        <Trans>Frühestens das Anschaffungsdatum, spätestens heute; nur Buchungsjahre ab 2026.</Trans>
                    </span>
                    {!istNutzungseinlage && (
                        <label className="form-control">
                            <span className="label-text"><Trans>Verkaufserlös</Trans></span>
                            <input type="text" inputMode="decimal" className="input input-bordered"
                                   aria-invalid={errors.proceedsEuro ? true : undefined}
                                   aria-describedby={errors.proceedsEuro ? 'ea-asset-dispose-proceeds-error' : undefined}
                                   {...register('proceedsEuro')} data-testid="ea-dispose-proceeds" />
                            {errors.proceedsEuro && (
                                <span id="ea-asset-dispose-proceeds-error" className="text-error-strong text-xs mt-1">{errors.proceedsEuro.message}</span>
                            )}
                            <span className="text-xs opacity-70 mt-1">
                                <Trans>Deutscher Euro-Betrag; leer bedeutet 0 €.</Trans>
                            </span>
                        </label>
                    )}
                    <label className="form-control">
                        <span className="label-text"><Trans>Begründung</Trans></span>
                        <textarea className="textarea textarea-bordered" rows={3} {...register('reason')}
                                  aria-invalid={errors.reason ? true : undefined}
                                  aria-describedby={errors.reason ? 'ea-asset-dispose-reason-error' : undefined}
                                  maxLength={2000} data-testid="ea-dispose-reason" />
                        {errors.reason && (
                            <span id="ea-asset-dispose-reason-error" className="text-error-strong text-xs mt-1">{errors.reason.message}</span>
                        )}
                    </label>
                </div>

                {saveError && (
                    <div className="alert alert-error mt-4" role="alert" data-testid="ea-dispose-error">
                        <span>{saveError}</span>
                    </div>
                )}

                <div className="form-actions mt-6">
                    <button type="button" className="btn btn-primary" onClick={handleSubmit(submit)}
                            disabled={isSaving || dateOutOfBounds} data-testid="ea-dispose-confirm">
                        <Trans>Ausscheiden bestätigen</Trans>
                    </button>
                </div>
                {!istNutzungseinlage && (
                    <p className="text-xs opacity-70 mt-2" data-testid="ea-dispose-preview">
                        <Trans>Erlös laut Eingabe: {proceedsPreview} · endgültiges Löschen bleibt eine separate Aktion.</Trans>
                    </p>
                )}
            </div>
        </div>
    );
}
