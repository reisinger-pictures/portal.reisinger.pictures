import {useState} from 'react';
import {t} from '@lingui/core/macro';
import {Trans} from '@lingui/react/macro';
import {zodResolver} from '@hookform/resolvers/zod';
import {useForm} from 'react-hook-form';
import {z} from 'zod';
import { firstServerValidationError } from '../../../logic/eaInputGuards';
import { parseGermanEuroCents } from '../../../logic/eaPaymentBalancesApi';
import {formatEuro} from '../../../logic/formatCurrency';
import { sortGerman } from '../../../logic/sortGerman';
import {
    createEaWarehouse,
    useEaReference,
    useEaWarehouse,
    type EaKind,
    type EaWarehouseEntry,
} from '../../../logic/useEa';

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

const cents = (value: number): string => formatEuro(value / 100);
/** SB-05: deutscher Euro-Text über den gemeinsamen Parser — ganze Cent, nie Float. */
const centsOf = (value: string): number => parseGermanEuroCents(value) ?? -1;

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

// Factory: the `t` macros must be evaluated at render time, after i18n.activate().
// D-121: jede Wareneingangszeile braucht eine Ausgaben-Art; die frühere
// Ausnahme für die reine Dokumentation einer A-Buchung ist entfallen.
const createWarehouseSchema = () => z.object({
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
    expenseKind: z.string().trim().min(1, t`Bitte eine Ausgaben-Art angeben.`),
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
    expenseKinds: EaKind[];
    /** SB-10: unterscheidet „Katalog lädt“ von „Katalog ist leer“. */
    expenseKindsLoaded: boolean;
    onSaved: () => void;
}

function EaWarehouseForm({year, month, entries, expenseKinds, expenseKindsLoaded, onSaved}: FormProps) {
    // #235: sorted render copy; the reference list itself is never mutated.
    const sortedExpenseKinds = sortGerman(expenseKinds, (kind) => kind.type);
    // #404: im laufenden Monat endet der Tag heute (wie in der internen Ausgabe).
    const now = new Date();
    const dayMax = now.getFullYear() === year && now.getMonth() + 1 === month ? now.getDate() : 31;
    const [isSaving, setIsSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    // SB-16: sichtbare Erfolgsrückmeldung — verschwindet beim nächsten Tippen.
    const [savedNotice, setSavedNotice] = useState(false);
    const initial = defaults(entries);
    const {
        register,
        handleSubmit,
        reset,
        formState: {errors, isValid},
    } = useForm<FormValues>({
        resolver: zodResolver(createWarehouseSchema()),
        defaultValues: initial,
        // `onChange` hält `isValid` live, damit der Speichern-Button erst nach
        // der letzten gültigen Eingabe freigeschaltet wird (#116).
        mode: 'onChange',
    });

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
                expense_kind: values.expenseKind.trim(),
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
            setSavedNotice(true);
            onSaved();
        } catch (cause) {
            setSaveError(readServerError(
                cause,
                t`Der Wareneingang konnte nicht gespeichert werden. Prüfen Sie Pflichtfelder, Belegnummer und Ausgaben-Art und versuchen Sie es erneut.`,
            ));
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <form onSubmit={handleSubmit((values) => void submit(values))} noValidate
              onChange={() => setSavedNotice(false)}>
            <h3 className="font-semibold"><Trans>Neuer Wareneingang</Trans></h3>
            <p className="text-sm opacity-70">
                <Trans>Jede Zeile braucht eine Ausgaben-Art; sie bestimmt den Betriebsanteil. Die Kennzahl bleibt 9100.</Trans>
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-2">
                <label className="form-control">
                    <span className="label-text"><Trans>Tag</Trans></span>
                    <input type="number" min={1} max={dayMax} step={1} className="input input-bordered min-h-11 md:min-h-0"
                        aria-invalid={errors.day ? true : undefined}
                        aria-describedby={errors.day ? 'ea-warehouse-day-error' : undefined}
                        {...register('day')} required/>
                    {errors.day && <span id="ea-warehouse-day-error" className="text-error-strong text-xs mt-1">{errors.day.message}</span>}
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>Betrag (€)</Trans></span>
                    <input type="text" inputMode="decimal" className="input input-bordered min-h-11 md:min-h-0"
                        aria-invalid={errors.amountEuro ? true : undefined}
                        aria-describedby={errors.amountEuro ? 'ea-warehouse-amount-error' : undefined}
                        {...register('amountEuro')} required/>
                    {errors.amountEuro && <span id="ea-warehouse-amount-error" className="text-error-strong text-xs mt-1">{errors.amountEuro.message}</span>}
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>Beschreibung</Trans></span>
                    <input type="text" className="input input-bordered min-h-11 md:min-h-0"
                        aria-invalid={errors.description ? true : undefined}
                        aria-describedby={errors.description ? 'ea-warehouse-description-error' : undefined}
                        {...register('description')} required/>
                    {errors.description && <span id="ea-warehouse-description-error" className="text-error-strong text-xs mt-1">{errors.description.message}</span>}
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>Lieferant</Trans></span>
                    <input type="text" className="input input-bordered min-h-11 md:min-h-0"
                        aria-invalid={errors.supplier ? true : undefined}
                        aria-describedby={errors.supplier ? 'ea-warehouse-supplier-error' : undefined}
                        {...register('supplier')} required/>
                    {errors.supplier && <span id="ea-warehouse-supplier-error" className="text-error-strong text-xs mt-1">{errors.supplier.message}</span>}
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>Belegnummer</Trans></span>
                    <input type="text" className="input input-bordered min-h-11 md:min-h-0"
                        aria-invalid={errors.receiptNo ? true : undefined}
                        aria-describedby={errors.receiptNo ? 'ea-warehouse-receipt-error' : undefined}
                        {...register('receiptNo')} required/>
                    {errors.receiptNo && <span id="ea-warehouse-receipt-error" className="text-error-strong text-xs mt-1">{errors.receiptNo.message}</span>}
                </label>
                <label className="form-control">
                    <span className="label-text"><Trans>Ausgaben-Art</Trans></span>
                    <select className={errors.expenseKind ? 'select select-bordered select-error min-h-11 md:min-h-0' : 'select select-bordered min-h-11 md:min-h-0'}
                        {...register('expenseKind')} required
                        aria-invalid={errors.expenseKind !== undefined}
                        aria-describedby={errors.expenseKind ? 'ea-warehouse-kind-error' : undefined}>
                        <option value="">—</option>
                        {sortedExpenseKinds.map((kind) => (
                            <option key={kind.type} value={kind.type}>{kind.type}</option>
                        ))}
                    </select>
                    {/* SB-10: leerer Katalog von „nichts gewählt“ unterscheiden. */}
                    {expenseKinds.length === 0 && (
                        <span className="text-xs opacity-70 mt-1">
                            {expenseKindsLoaded
                                ? <Trans>Keine Ausgaben-Art verfügbar.</Trans>
                                : <Trans>Kategorien werden geladen …</Trans>}
                        </span>
                    )}
                    {errors.expenseKind && <span id="ea-warehouse-kind-error" className="text-error-strong text-xs mt-1">{errors.expenseKind.message}</span>}
                </label>
            </div>

            {saveError && (
                <div className="alert alert-error mt-4" role="alert"><span>{saveError}</span></div>
            )}
            {savedNotice && (
                <p className="alert alert-success mt-4" role="status" data-testid="ea-warehouse-saved">
                    <Trans>Wareneingang gespeichert.</Trans>
                </p>
            )}

            <div className="form-actions mt-4">
                <button type="submit" className="btn btn-primary btn-sm min-h-11"
                    disabled={!isValid || isSaving}>
                    <Trans>Wareneingang speichern</Trans>
                </button>
                {!isValid && (
                    <p className="text-sm opacity-70 mt-2">
                        <Trans>Tag, Beschreibung, Lieferant, Belegnummer, Betrag und Ausgaben-Art angeben.</Trans>
                    </p>
                )}
            </div>
        </form>
    );
}

export default function EaWarehousePanel({year, month}: Props) {
    const warehouse = useEaWarehouse(year, month);
    const reference = useEaReference();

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
                        <button type="button" className="btn btn-primary btn-sm min-h-11" onClick={() => void warehouse.mutate()}>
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
                    <>
                        {/* SB-17: Karten statt der breiten Tabelle auf schmalen Viewports. */}
                        <div className="md:hidden mt-4 space-y-3" data-testid="ea-warehouse-cards">
                            {rows.map((entry) => (
                                <article key={entry.id} className="card card-compact bg-base-200 border border-base-300">
                                    <div className="card-body gap-2">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <span className="font-semibold">{entry.description}</span>
                                            <span className="font-semibold">{cents(entry.amount_cents)}</span>
                                        </div>
                                        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                                            <dt className="opacity-60"><Trans>Tag</Trans></dt>
                                            <dd className="text-right">{entry.day ?? '—'}</dd>
                                            <dt className="opacity-60"><Trans>Lieferant</Trans></dt>
                                            <dd className="text-right">{entry.supplier ?? '—'}</dd>
                                            <dt className="opacity-60"><Trans>Ausgaben-Art</Trans></dt>
                                            <dd className="text-right">{entry.expense_kind ?? '—'}</dd>
                                            <dt className="opacity-60"><Trans>Betriebsanteil</Trans></dt>
                                            <dd className="text-right">{entry.business_share === null ? '—' : `${entry.business_share} %`}</dd>
                                            <dt className="opacity-60"><Trans>Beleg</Trans></dt>
                                            <dd className="text-right break-all">{entry.receipt_no ?? '—'}</dd>
                                        </dl>
                                    </div>
                                </article>
                            ))}
                        </div>
                        <div className="hidden md:block overflow-x-auto mt-4" data-testid="ea-warehouse-desktop-list">
                            <table className="table table-sm">
                                <thead>
                                    <tr>
                                        <th><Trans>Tag</Trans></th>
                                        <th><Trans>Beschreibung</Trans></th>
                                        <th><Trans>Lieferant</Trans></th>
                                        <th><Trans>Ausgaben-Art</Trans></th>
                                        {/* SB-18: die Artenwahl bestimmt den Betriebsanteil — die Wirkung gehört in die Zeile. */}
                                        <th className="text-right"><Trans>Betriebsanteil</Trans></th>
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
                                            <td className="text-right">{entry.business_share === null ? '—' : `${entry.business_share} %`}</td>
                                            {/* #173: Belegnummern sind ein Token und brechen nicht um. */}
                                            <td className="whitespace-nowrap" data-testid="ea-warehouse-receipt">{entry.receipt_no ?? '—'}</td>
                                            <td className="text-right">{cents(entry.amount_cents)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                        <p className="text-sm mt-2">
                            <Trans>Summe Wareneingang: {warehouseTotal}</Trans>
                        </p>
                    </>
                )}

                <div className="divider my-4"/>

                {/* SB-19: der Key hängt das Formular beim Monatswechsel neu ein,
                    damit der neue Monat nicht mit Eingaben des alten vorbelegt wird. */}
                <EaWarehouseForm
                    key={`${year}-${month}`}
                    year={year}
                    month={month}
                    entries={rows}
                    expenseKinds={reference.data?.expense_kinds ?? []}
                    expenseKindsLoaded={reference.data !== undefined}
                    onSaved={() => void warehouse.mutate()}
                />
            </div>
        </div>
    );
}
