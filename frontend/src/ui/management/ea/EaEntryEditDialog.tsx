import { useId, useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useFocusTrap } from '../../../logic/useFocusTrap';
import { revalidateEa, updateEaEntry, useEaReference, type EaEntry, type EaEntryPayload } from '../../../logic/useEa';

interface Props {
    entry: EaEntry;
    onClose: () => void;
}

/**
 * Euro-Text (deutsches Komma erlaubt) → ganze Cent; null ist ein Feldfehler.
 * Negative Cent sind Korrekturen (#105/#117) und bleiben gültig.
 */
const amountCentsOrNull = (value: string): number | null => {
    if (value.trim() === '') return null;
    const amount = Number(value.replace(',', '.'));
    if (!Number.isFinite(amount)) return null;
    const centsValue = Math.round(amount * 100);
    return Number.isSafeInteger(centsValue) ? centsValue : null;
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

const pad = (value: number): string => String(value).padStart(2, '0');

/** The entry's stored day as a valid date in its own month; a missing day is the 1st. */
const entryDate = (entry: EaEntry): string => {
    const day = typeof entry.day === 'number' && entry.day >= 1 && entry.day <= 31 ? entry.day : 1;
    return `${entry.year}-${pad(entry.month)}-${pad(day)}`;
};

const euroText = (centsValue: number): string => (centsValue / 100).toFixed(2).replace('.', ',');

// Factory called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createEditSchema = () => z.object({
    date: z.string().refine(isIsoDate, t`Bitte ein gültiges Datum (JJJJ-MM-TT) angeben`),
    // D-107: die Kategorie ist der Pflicht-Name der Art aus dem Katalog.
    kindType: z.string().trim().min(1, t`Bitte eine Kategorie auswählen`),
    // EUE-036: the journal checks flag a missing category/description, so a
    // correction must be able to fill both — and may not save them empty.
    // The 190-character cap mirrors `EaEntryDialog` and the server rule.
    category: z.string().trim().min(1, t`Bitte eine Kategorie angeben`)
        .max(190, t`Kategorie darf höchstens 190 Zeichen lang sein`),
    description: z.string().trim().min(1, t`Bitte eine Beschreibung angeben`)
        .max(190, t`Beschreibung darf höchstens 190 Zeichen lang sein`),
    amountEuro: z.string().refine((value) => amountCentsOrNull(value) !== null,
        t`Bitte einen gültigen Betrag angeben`),
    businessShare: z.string().refine(isBusinessShare,
        t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    receiptNo: z.string().trim().min(1, t`Bitte eine Belegnummer angeben`),
    // #172: optional own reference; 64 characters mirror the server rule.
    ownReceiptNo: z.string().trim().max(64, t`Eigene Belegnummer darf höchstens 64 Zeichen lang sein`),
    paymentMethod: z.string(),
    projectId: z.string(),
    vatKind: z.string(),
    note: z.string(),
});

type EditFormValues = z.infer<ReturnType<typeof createEditSchema>>;

// The reference table stores labels such as "9190 - Provisionen", but
// `e1a_code` only accepts up to 8 characters. Keep the leading KZ digits,
// mirroring EaEntryDialog and EaAssetController.
/**
 * EUE-034: `9100 - Waren` → `9100`, aber `E1B 9460 - Mieteinnahmen` → `E1B 9460`.
 * Das E1B-Präfix ist fachlich relevant (E1Statement::codeFor gruppiert danach);
 * führende Ziffern allein würden Mieteinnahmen fälschlich als 9040/E1A buchen.
 */
const kzFromE1a = (e1a: string | null | undefined): string | null => {
    const value = e1a?.trim() ?? '';
    const e1b = /^E1B\s*(\d+)/i.exec(value);
    if (e1b) return `E1B ${e1b[1]}`;
    const e1aPrefix = /^E1A\s*(\d+)/i.exec(value);
    if (e1aPrefix) return e1aPrefix[1];
    const match = /^\d+/.exec(value);
    return match ? match[0] : null;
};

/** D-107: `9100 - Waren` → `Waren`; `E1B 9460 – Mieteinnahmen` → `Mieteinnahmen`. */
const catalogName = (e1a: string | null | undefined): string =>
    (e1a ?? '').replace(/^\s*(?:E1A|E1B)?\s*\d+\s*[-–—:.]?\s*/i, '').trim();

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads the server's German reason from `ApiError.info`, never from raw JSON. */
const readServerError = (cause: unknown, fallback: string): string => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.length > 0) return info.error;
    if (isRecord(info) && typeof info.message === 'string' && info.message.length > 0) return info.message;
    return fallback;
};

/**
 * #93 / D-95: editing is a context dialog on the existing record, not a generic
 * booking mask. The direction is fixed by the entry that opened it; only the
 * fields the server validates can change.
 */
export default function EaEntryEditDialog({entry, onClose}: Props) {
    const titleId = useId();
    const dialogRef = useFocusTrap<HTMLDivElement>(true, {onEscape: onClose});
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // D-108: KZ 9100 bleibt speicherbar, verlangt aber eine ausdrückliche Bestätigung.
    const [webConfirmed, setWebConfirmed] = useState(false);
    const {data: reference} = useEaReference();
    const editSchema = createEditSchema();

    const kinds = entry.direction === 'income'
        ? (reference?.income_kinds ?? [])
        : (reference?.expense_kinds ?? []);
    // The stored kind may be a free-text legacy row; keep it selectable so the
    // dialog never silently rewrites a value it cannot offer from the catalog.
    const kindOptions = kinds.some((kind) => kind.type === entry.kind_type)
        ? kinds
        : [{type: entry.kind_type, e1a: entry.e1a_code, share_percent: null}, ...kinds];

    const projectId = reference?.ea_projects?.find((project) => project.name === entry.project)?.id;

    const {register, control, setValue, handleSubmit, formState: {errors, isValid}} = useForm<EditFormValues>({
        resolver: zodResolver(editSchema),
        defaultValues: {
            date: entryDate(entry),
            // D-107: der Katalogname wird vorbelegt; die gespeicherte Kategorie
            // bleibt als Namens-Snapshot erhalten und wird nie still umgeschrieben.
            kindType: entry.kind_type,
            category: entry.category ?? '',
            description: entry.description ?? '',
            amountEuro: euroText(entry.amount_cents),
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

    // D-107: eine Kategorie ist der Katalogname. Die Kennzahl und die
    // Bezeichnung werden lesend aus derselben Katalogzeile abgeleitet.
    const kindTypeValue = useWatch({control, name: 'kindType'}) ?? '';
    const categoryValue = useWatch({control, name: 'category'}) ?? '';
    const selectedKind = kindOptions.find((candidate) => candidate.type === kindTypeValue);
    const selectedCode = kzFromE1a(selectedKind?.e1a);
    const selectedName = catalogName(selectedKind?.e1a);
    const codeText = selectedCode ?? t`ohne KZ`;
    const needsWebConfirmation = selectedCode === '9100';
    const categoryMismatch = kindTypeValue.trim() !== '' && categoryValue.trim() !== kindTypeValue.trim();

    // D-107/D-110: die Auswahl setzt Art und Kategorie auf denselben
    // Katalognamen und übernimmt den Vorgabewert (null → 100 %), überschreibbar.
    const selectCategory = (type: string) => {
        const kind = kindOptions.find((candidate) => candidate.type === type);
        setValue('kindType', type, {shouldValidate: true});
        setValue('category', type, {shouldValidate: true});
        setValue('businessShare', String(kind?.share_percent ?? 100), {shouldValidate: true});
        setWebConfirmed(false);
    };

    // Altdaten: die abweichende gespeicherte Kategorie bleibt erhalten, bis der
    // Nutzer sie ausdrücklich aus der Art übernimmt — kein stilles Umschreiben.
    const takeOverCategory = () => {
        setValue('category', kindTypeValue, {shouldValidate: true, shouldDirty: true});
    };

    const submit = async (values: EditFormValues) => {
        if (isSaving) return;
        const amountCents = amountCentsOrNull(values.amountEuro);
        if (amountCents === null) return;

        const share = Number(values.businessShare);
        const kind = kindOptions.find((candidate) => candidate.type === values.kindType);
        // D-108: kein harter Stopp, aber nur nach expliziter Bestätigung.
        if (kzFromE1a(kind?.e1a) === '9100' && !webConfirmed) return;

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
            receipt_no: values.receiptNo,
            own_receipt_no: values.ownReceiptNo.trim() === '' ? null : values.ownReceiptNo.trim(),
            payment_method: values.paymentMethod === '' ? null : values.paymentMethod,
            ea_project_id: values.projectId === '' ? null : Number(values.projectId),
            vat_kind: values.vatKind === '' ? null : values.vatKind,
            note: values.note.trim() === '' ? null : values.note.trim(),
        };

        setIsSaving(true);
        setSaveError(null);

        try {
            await updateEaEntry(entry.id, payload);
            // The written entry feeds the journal, the summary and the month
            // view; a failed refetch must not turn a successful save into an error.
            await revalidateEa().catch(() => undefined);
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

    const directionLabel = entry.direction === 'income' ? t`Einnahme` : t`Ausgabe`;

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId}
                 data-testid="ea-entry-edit-dialog"
                 className="max-h-dvh w-full max-w-2xl overflow-y-auto rounded-box bg-base-100 p-6 shadow-xl">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <h2 id={titleId} className="text-xl font-semibold">
                            {entry.direction === 'income' ? <Trans>Einnahme bearbeiten</Trans> : <Trans>Ausgabe bearbeiten</Trans>}
                        </h2>
                        <p className="text-sm opacity-70">
                            <Trans>Die Richtung ist durch die Buchung festgelegt: {directionLabel}. Ändern Sie nur die Werte, die tatsächlich falsch erfasst wurden.</Trans>
                        </p>
                    </div>
                    {/* #157: eine beschriftete Verwerfen-Aktion (Fußzeile) genügt;
                        die Ecke bleibt als reines Icon mit Namen für Screenreader. */}
                    <button type="button" className="btn btn-circle btn-ghost btn-sm" onClick={onClose}
                        aria-label={t`Schließen`}>
                        <span aria-hidden="true">✕</span>
                    </button>
                </div>

                {/*
                 * `noValidate`: zod decides, and every rejection is rendered inline
                 * below its field. The `required` attributes stay: they drive the
                 * label star (see index.css).
                 */}
                <form onSubmit={handleSubmit(submit)} noValidate className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-5">
                    <label className="form-control">
                        <span className="label-text"><Trans>Datum</Trans></span>
                        <input type="date" className="input input-bordered" {...register('date')} required/>
                        {errors.date && <span className="text-error-strong text-xs mt-1">{errors.date.message}</span>}
                    </label>
                    <div>
                        <label className="form-control">
                            <span className="label-text"><Trans>Kategorie</Trans></span>
                            <select className="select select-bordered" {...register('kindType')}
                                onChange={(event) => selectCategory(event.target.value)} required>
                                <option value="">—</option>
                                {kindOptions.map((kind) => (
                                    <option key={kind.type} value={kind.type}>{kind.type}</option>
                                ))}
                            </select>
                            {errors.kindType && <span className="text-error-strong text-xs mt-1">{errors.kindType.message}</span>}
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
                            <button type="button" className="btn btn-ghost btn-xs" onClick={takeOverCategory}>
                                <Trans>Kategorie aus der Art übernehmen</Trans>
                            </button>
                        </div>
                    )}
                    <label className="form-control">
                        <span className="label-text"><Trans>Beschreibung</Trans></span>
                        <input type="text" className="input input-bordered" {...register('description')} required/>
                        {errors.description && <span className="text-error-strong text-xs mt-1">{errors.description.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betrag (€)</Trans></span>
                        <input type="text" inputMode="decimal" className="input input-bordered"
                            {...register('amountEuro')} required/>
                        {errors.amountEuro && <span className="text-error-strong text-xs mt-1">{errors.amountEuro.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                        <input type="number" min={0} max={100} step={5} className="input input-bordered"
                            {...register('businessShare')} required/>
                        {errors.businessShare && <span className="text-error-strong text-xs mt-1">{errors.businessShare.message}</span>}
                    </label>
                    <label className="form-control">
                        <span className="label-text"><Trans>Belegnummer</Trans></span>
                        <input type="text" className="input input-bordered" {...register('receiptNo')} required/>
                        {errors.receiptNo && <span className="text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                    </label>
                    {/* #172: die eigene Nummer steht neben der Belegnummer und
                        ersetzt sie nicht; leer bedeutet "nicht gesetzt". */}
                    <label className="form-control">
                        <span className="label-text"><Trans>Eigene Belegnummer</Trans></span>
                        <input type="text" className="input input-bordered" maxLength={64}
                            aria-label={t`Eigene Belegnummer`}
                            {...register('ownReceiptNo')}/>
                        <span className="text-xs opacity-70 mt-1">
                            <Trans>Optional: Ihre eigene Referenz neben der Belegnummer.</Trans>
                        </span>
                        {errors.ownReceiptNo && <span className="text-error-strong text-xs mt-1">{errors.ownReceiptNo.message}</span>}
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
                            {(reference?.vat_kinds ?? []).map((vatKind) => (
                                <option key={vatKind} value={vatKind}>{vatKind}</option>
                            ))}
                        </select>
                    </label>
                    <label className="form-control md:col-span-2">
                        <span className="label-text"><Trans>Notiz</Trans></span>
                        <textarea className="textarea textarea-bordered" rows={2} {...register('note')}/>
                    </label>

                    <p className="text-sm opacity-70 md:col-span-2">
                        <Trans>Mit dem Datum ändern sich Monat und Buchungstag der Buchung.</Trans>
                    </p>

                    {needsWebConfirmation && (
                        <div className="alert alert-warning alert-soft text-sm md:col-span-2" role="status"
                             data-testid="ea-web-confirmation">
                            <span><Trans>Wareneingang fehlt noch — trotzdem speichern?</Trans></span>
                            {webConfirmed ? (
                                <span className="text-xs">
                                    <Trans>Bestätigt. Der offene Posten bleibt in der Prüfung sichtbar.</Trans>
                                </span>
                            ) : (
                                <button type="button" className="btn btn-warning btn-xs"
                                    onClick={() => setWebConfirmed(true)}>
                                    <Trans>Trotzdem speichern bestätigen</Trans>
                                </button>
                            )}
                        </div>
                    )}

                    {saveError && (
                        <div className="alert alert-error text-sm md:col-span-2" role="alert"><span>{saveError}</span></div>
                    )}

                    <div className="flex justify-end gap-2 md:col-span-2">
                        <button type="button" className="btn btn-outline" onClick={onClose} disabled={isSaving}>
                            <Trans>Abbrechen</Trans>
                        </button>
                        <button type="submit" className="btn btn-primary"
                            disabled={!isValid || isSaving || (needsWebConfirmation && !webConfirmed)}>
                            <Trans>Buchung speichern</Trans>
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
