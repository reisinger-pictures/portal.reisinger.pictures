import {useEffect, useState, type ChangeEvent} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {zodResolver} from '@hookform/resolvers/zod';
import {useForm, useWatch} from 'react-hook-form';
import {z} from 'zod';
import {formatEuro} from '../../../logic/formatCurrency';
import {
    createEaWarehouse,
    useEaEntries,
    useEaReference,
    useEaWarehouse,
    type EaEntry,
    type EaKind,
    type EaWarehouseEntry,
} from '../../../logic/useEa';

const cents = (value: number): string => formatEuro(value / 100);
const centsOf = (value: string): number => Math.round(Number(value.replace(',', '.')) * 100);

interface Props {
    year: number;
    month: number;
}

interface FormValues {
    day: string;
    description: string;
    supplier: string;
    receiptNo: string;
    expenseKind: string;
    amountEuro: string;
}

const isWeReceipt = (receiptNo: string): boolean => /^WE/i.test(receiptNo.trim());

const linkedEntryOf = (aEntries: EaEntry[], month: number, receiptNo: string): EaEntry | undefined => {
    const receipt = receiptNo.trim();
    if (receipt === '' || isWeReceipt(receipt)) return undefined;

    return aEntries.find((entry) => entry.direction === 'expense'
        && entry.month === month
        && entry.receipt_no?.trim() === receipt);
};

// Factory: the `t` macros must be evaluated at render time, after i18n.activate().
const createWarehouseSchema = (
    aEntries: EaEntry[],
    month: number,
    kindMessages: {we: string; missing: string},
) => z.object({
    day: z.string().refine((value) => {
        const day = Number(value);
        return value.trim() !== '' && Number.isInteger(day) && day >= 1 && day <= 31;
    }, t`Bitte einen Tag zwischen 1 und 31 angeben.`),
    amountEuro: z.string().refine((value) => {
        const amount = centsOf(value);
        return Number.isFinite(amount) && amount > 0;
    }, t`Bitte einen positiven Betrag angeben.`),
    description: z.string().trim().min(1, t`Bitte eine Warenbezeichnung angeben.`),
    supplier: z.string().trim().min(1, t`Bitte einen Lieferanten angeben.`),
    receiptNo: z.string().trim().min(1, t`Bitte eine Belegnummer angeben.`),
    expenseKind: z.string(),
}).superRefine((values, context) => {
    const receipt = values.receiptNo.trim();
    if (receipt === '') return; // Die Belegnummer hat bereits eigenen Fehler.

    const we = isWeReceipt(receipt);
    const needsKind = we || linkedEntryOf(aEntries, month, receipt) === undefined;
    if (needsKind && values.expenseKind.trim() === '') {
        context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['expenseKind'],
            message: we ? kindMessages.we : kindMessages.missing,
        });
    }
});

const defaults = (entries: EaWarehouseEntry[]): FormValues => {
    const reversed = [...entries].reverse();
    return {
        day: '',
        description: '',
        supplier: reversed.find((entry) => entry.supplier !== null && entry.supplier !== '')?.supplier ?? '',
        receiptNo: '',
        expenseKind: reversed.find((entry) => entry.expense_kind !== null && entry.expense_kind !== '')?.expense_kind ?? '',
        amountEuro: '',
    };
};

interface FormProps {
    year: number;
    month: number;
    entries: EaWarehouseEntry[];
    aEntries: EaEntry[];
    expenseKinds: EaKind[];
    onSaved: () => void;
}

function EaWarehouseForm({year, month, entries, aEntries, expenseKinds, onSaved}: FormProps) {
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const initial = defaults(entries);
    const {
        control,
        register,
        handleSubmit,
        getValues,
        setValue,
        trigger,
        reset,
        formState: {errors, isValid},
    } = useForm<FormValues>({
        resolver: zodResolver(createWarehouseSchema(aEntries, month, {
            we: t`Bei WE-Belegen ist die Ausgaben-Art erforderlich.`,
            missing: t`Ohne passende A-Buchung ist die Ausgaben-Art erforderlich.`,
        })),
        defaultValues: initial,
        // `onChange` hält `isValid` live, damit der Speichern-Button erst nach
        // der letzten gültigen Eingabe freigeschaltet wird (#116).
        mode: 'onChange',
    });

    const receiptNo = useWatch({control, name: 'receiptNo'});
    const we = isWeReceipt(receiptNo);
    const hasLinkedEntry = linkedEntryOf(aEntries, month, receiptNo) !== undefined;
    const kindRequired = we || !hasLinkedEntry;

    // Vorbelegung aus dem Kontext: die verknüpfte A-Buchung gewinnt, solange
    // die Art noch nicht bewusst überschrieben wurde. Sonst gilt die zuletzt
    // verwendete WEB-Art aus `defaults`.
    const receiptField = register('receiptNo', {
        onChange: (event: ChangeEvent<HTMLInputElement>) => {
            const linked = linkedEntryOf(aEntries, month, event.target.value);
            if (linked === undefined) return;

            const current = getValues('expenseKind');
            if (current !== '' && current !== initial.expenseKind) return;
            if (!expenseKinds.some((kind) => kind.type === linked.kind_type)) return;

            setValue('expenseKind', linked.kind_type, {shouldDirty: true});
        },
    });

    // Die Art-Bedingung hängt vom Beleg ab. react-hook-form filtert onChange
    // auf das geänderte Feld; die Validierung der Art läuft deshalb nach dem
    // Rendern mit dem jetzt gültigen Resolver (wie in EaAssetCreateDialog).
    useEffect(() => {
        if (receiptNo.trim() === '') return;
        void trigger('expenseKind');
    }, [aEntries, kindRequired, receiptNo, trigger]);

    const submit = async (values: FormValues) => {
        if (isSaving) return;
        setIsSaving(true);
        setSaveError(null);

        const amountCents = centsOf(values.amountEuro);
        try {
            await createEaWarehouse({
                year,
                month,
                day: Number(values.day),
                description: values.description.trim(),
                supplier: values.supplier.trim(),
                expense_kind: values.expenseKind.trim() === '' ? null : values.expenseKind.trim(),
                amount_cents: amountCents,
                receipt_no: values.receiptNo.trim(),
            });
            // Die gerade gespeicherte Art und der Lieferant sind jetzt die
            // Vorbelegung für den nächsten schnellen Wareneingang.
            reset({
                ...initial,
                supplier: values.supplier.trim(),
                expenseKind: values.expenseKind.trim(),
            });
            onSaved();
        } catch {
            setSaveError(t`Der Wareneingang konnte nicht gespeichert werden. Prüfen Sie Pflichtfelder, Belegnummer und Ausgaben-Art und versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <>
            <h3 className="font-semibold"><Trans>Neuer Wareneingang</Trans></h3>
            <p className="text-sm opacity-70">
                <Trans>Bei WE-Belegen oder ohne passende A-Buchung in diesem Monat ist die Ausgaben-Art erforderlich; sie bestimmt den Betriebsanteil. Die Kennzahl bleibt 9100.</Trans>
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                <label className="form-control">
                    <span className="label-text"><Trans>Tag</Trans></span>
                    <input type="number" min={1} max={31} step={1} className="input input-bordered"
                        {...register('day')} required/>
                    {errors.day && <span className="text-error-strong text-xs mt-1" role="alert">{errors.day.message}</span>}
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>Betrag (€)</Trans></span>
                    <input type="text" inputMode="decimal" className="input input-bordered"
                        {...register('amountEuro')} required/>
                    {errors.amountEuro && <span className="text-error-strong text-xs mt-1" role="alert">{errors.amountEuro.message}</span>}
                </label>
                <label className="form-control md:col-span-2">
                    <span className="label-text"><Trans>Beschreibung</Trans></span>
                    <input type="text" className="input input-bordered"
                        {...register('description')} required/>
                    {errors.description && <span className="text-error-strong text-xs mt-1" role="alert">{errors.description.message}</span>}
                </label>
                <label className="form-control md:col-span-2">
                    <span className="label-text"><Trans>Lieferant</Trans></span>
                    <input type="text" className="input input-bordered"
                        {...register('supplier')} required/>
                    {errors.supplier && <span className="text-error-strong text-xs mt-1" role="alert">{errors.supplier.message}</span>}
                </label>
                <label className="form-control md:col-span-2">
                    <span className="label-text"><Trans>Belegnummer</Trans></span>
                    <input type="text" className="input input-bordered" {...receiptField} required/>
                    {errors.receiptNo && <span className="text-error-strong text-xs mt-1" role="alert">{errors.receiptNo.message}</span>}
                </label>
                <label className="form-control md:col-span-2">
                    <span className="label-text"><Trans>Ausgaben-Art</Trans></span>
                    <select className={errors.expenseKind ? 'select select-bordered select-error' : 'select select-bordered'}
                        {...register('expenseKind')} required={kindRequired}
                        aria-invalid={errors.expenseKind !== undefined}>
                        <option value="">—</option>
                        {expenseKinds.map((kind) => (
                            <option key={kind.type} value={kind.type}>{kind.type}</option>
                        ))}
                    </select>
                    {errors.expenseKind && <span className="text-error-strong text-xs mt-1" role="alert">{errors.expenseKind.message}</span>}
                </label>
            </div>

            {saveError && (
                <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
            )}

            <div className="mt-4">
                <button type="button" className="btn btn-primary btn-sm"
                    onClick={() => void handleSubmit(submit)()} disabled={!isValid || isSaving}>
                    <Trans>Wareneingang speichern</Trans>
                </button>
                {!isValid && (
                    <p className="text-sm opacity-70 mt-2">
                        <Trans>Tag, Beschreibung, Lieferant, Belegnummer und Betrag angeben; bei WE-Belegen und ohne passende A-Buchung ist die Ausgaben-Art erforderlich.</Trans>
                    </p>
                )}
            </div>
        </>
    );
}

export default function EaWarehousePanel({year, month}: Props) {
    const warehouse = useEaWarehouse(year, month);
    const reference = useEaReference();
    const entries = useEaEntries(year);

    if (warehouse.isLoading) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Wareneingang wird geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (warehouse.error || !warehouse.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Wareneingang nicht verfügbar</Trans></h2>
                    <p>
                        <Trans>Der Wareneingang konnte nicht geladen werden. Prüfen Sie Ihre Verbindung und laden Sie die Liste erneut.</Trans>
                    </p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void warehouse.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const rows = warehouse.data.entries;
    const warehouseTotal = cents(warehouse.data.total_cents);

    return (
        <div className="card bg-base-100 border border-base-300 shadow-sm">
            <div className="card-body p-6">
                <h2 className="card-title text-primary"><Trans>Wareneingang</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Erfassen Sie Wareneinkäufe mit Belegnummer. Der Betrag wird im selben Monat beim Abgleich berücksichtigt.</Trans>
                </p>

                {rows.length === 0 ? (
                    <p className="opacity-70 mt-4">
                        <Trans>Noch keine Wareneingänge erfasst. Legen Sie unten den ersten Eintrag an.</Trans>
                    </p>
                ) : (
                    <div className="overflow-x-auto mt-4">
                        <table className="table table-sm">
                            <thead>
                                <tr>
                                    <th><Trans>Tag</Trans></th>
                                    <th><Trans>Beschreibung</Trans></th>
                                    <th><Trans>Lieferant</Trans></th>
                                    <th><Trans>Ausgaben-Art</Trans></th>
                                    <th><Trans>Beleg</Trans></th>
                                    <th className="text-right"><Trans>Betrag</Trans></th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((entry) => (
                                    <tr key={entry.id}>
                                        <td>{entry.day ?? '—'}</td>
                                        <td>{entry.description}</td>
                                        <td>{entry.supplier ?? '—'}</td>
                                        <td>{entry.expense_kind ?? '—'}</td>
                                        {/* #173: Belegnummern sind ein Token und brechen nicht um. */}
                                        <td className="whitespace-nowrap" data-testid="ea-warehouse-receipt">{entry.receipt_no ?? '—'}</td>
                                        <td className="text-right">{cents(entry.amount_cents)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                        <p className="text-sm mt-2">
                            <Trans>Summe Wareneingang: {warehouseTotal}</Trans>
                        </p>
                    </div>
                )}

                <div className="divider my-4"/>

                <EaWarehouseForm
                    year={year}
                    month={month}
                    entries={rows}
                    aEntries={entries.data?.entries ?? []}
                    expenseKinds={reference.data?.expense_kinds ?? []}
                    onSaved={() => void warehouse.mutate()}
                />
            </div>
        </div>
    );
}
