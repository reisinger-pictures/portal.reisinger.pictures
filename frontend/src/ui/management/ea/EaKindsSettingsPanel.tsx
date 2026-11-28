import { useState } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
    useFieldArray,
    useForm,
    useWatch,
    type FieldErrors,
    type UseFormRegister,
} from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
    saveEaKinds,
    useEaKinds,
    type EaKind,
    type EaKindLists,
} from '../../../logic/useEa';

interface KindRowValues {
    type: string;
    /** Leerzeichen-bedeutete leere Kennzahl entspricht `null`. */
    e1a: string;
    /** Leer bedeutet "kein Standard-Anteil" (`null`). */
    share: string;
}

interface KindsFormValues {
    expense: KindRowValues[];
    income: KindRowValues[];
}

const shareIsValid = (value: string): boolean => {
    if (value.trim() === '') return true;
    const share = Number(value);
    return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
};

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createKindsSchema = () => {
    const row = z.object({
        type: z.string().trim().min(1, t`Bitte eine Art angeben`),
        e1a: z.string(),
        share: z.string().refine(shareIsValid,
            t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
    });

    return z.object({
        expense: z.array(row),
        income: z.array(row),
    });
};

const EMPTY_ROW: KindRowValues = {type: '', e1a: '', share: '100'};

const toFormRows = (kinds: EaKind[]): KindRowValues[] => kinds.map((kind) => ({
    type: kind.type,
    e1a: kind.e1a ?? '',
    share: kind.share_percent === null ? '' : String(kind.share_percent),
}));

const toFormValues = (lists: EaKindLists): KindsFormValues => ({
    expense: toFormRows(lists.expense),
    income: toFormRows(lists.income),
});

const toPayload = (rows: KindRowValues[]): EaKind[] => rows.map((row) => ({
    type: row.type.trim(),
    e1a: row.e1a.trim() === '' ? null : row.e1a.trim(),
    share_percent: row.share.trim() === '' ? null : Number(row.share),
}));

/** #81: client-side guard — a type may exist only once per direction. */
const hasDuplicateTypes = (rows: ReadonlyArray<{type?: string}>): boolean => {
    const seen = new Set<string>();
    for (const row of rows) {
        const key = (row.type ?? '').trim().toLowerCase();
        if (key === '') continue;
        if (seen.has(key)) return true;
        seen.add(key);
    }
    return false;
};

interface KindListSectionProps {
    legend: string;
    direction: 'expense' | 'income';
    rows: ReadonlyArray<{id: string}>;
    register: UseFormRegister<KindsFormValues>;
    errors: FieldErrors<KindsFormValues>;
    onAdd: () => void;
    onRemove: (index: number) => void;
}

function KindListSection({legend, direction, rows, register, errors, onAdd, onRemove}: KindListSectionProps) {
    const label = direction === 'expense' ? t`Ausgaben` : t`Einnahmen`;
    const rowErrors = direction === 'expense' ? errors.expense : errors.income;

    return (
        <fieldset className="rounded-box border border-base-300 bg-base-100 p-4">
            <legend className="px-2 font-semibold">{legend}</legend>
            <p className="text-sm opacity-70 mb-3">
                <Trans>Art, E1a-Kennzahl und Standard-Betriebsanteil je Zeile. Leere Kennzahl oder Anteil bleiben ungesetzt.</Trans>
            </p>
            <div className="space-y-3">
                {rows.map((row, index) => {
                    const position = index + 1;
                    return (
                    <div key={row.id} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-start">
                        <label className="form-control">
                            <span className="label-text"><Trans>Art</Trans></span>
                            <input
                                type="text"
                                className="input input-bordered input-sm"
                                aria-label={t`Art ${position} (${label})`}
                                {...register(`${direction}.${index}.type`)}
                                required
                            />
                            {rowErrors?.[index]?.type?.message && (
                                <span className="text-error text-xs mt-1">{rowErrors[index].type?.message}</span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>E1a-Kennzahl</Trans></span>
                            <input
                                type="text"
                                className="input input-bordered input-sm"
                                aria-label={t`E1a-Kennzahl ${position} (${label})`}
                                {...register(`${direction}.${index}.e1a`)}
                            />
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Betriebsanteil (%)</Trans></span>
                            <input
                                type="number"
                                min={0}
                                max={100}
                                step={5}
                                className="input input-bordered input-sm"
                                aria-label={t`Betriebsanteil ${position} (${label})`}
                                {...register(`${direction}.${index}.share`)}
                            />
                            {rowErrors?.[index]?.share?.message && (
                                <span className="text-error text-xs mt-1">{rowErrors[index].share?.message}</span>
                            )}
                        </label>
                        <div className="flex md:justify-end md:pt-6">
                            <button
                                type="button"
                                className="btn btn-ghost btn-sm text-error"
                                onClick={() => onRemove(index)}
                                aria-label={t`Art ${position} (${label}) entfernen`}
                            >
                                <span className="iconify mdi--delete" aria-hidden="true"/> <Trans>Entfernen</Trans>
                            </button>
                        </div>
                    </div>
                    );
                })}
                {rows.length === 0 && (
                    <p className="text-sm opacity-70"><Trans>Noch keine Arten in dieser Richtung.</Trans></p>
                )}
            </div>
            <button type="button" className="btn btn-outline btn-sm mt-3" onClick={onAdd}>
                <span className="iconify mdi--plus" aria-hidden="true"/>
                {direction === 'expense'
                    ? <Trans>Ausgaben-Art hinzufügen</Trans>
                    : <Trans>Einnahmen-Art hinzufügen</Trans>}
            </button>
        </fieldset>
    );
}

interface KindsFormProps {
    initial: EaKindLists;
    onSaved: (success: boolean) => void;
}

function EaKindsForm({initial, onSaved}: KindsFormProps) {
    const [isSaving, setIsSaving] = useState(false);
    const {register, control, handleSubmit, formState: {errors, isValid}} = useForm<KindsFormValues>({
        resolver: zodResolver(createKindsSchema()),
        defaultValues: toFormValues(initial),
        // `onChange` statt `onTouched`: eine frisch angelegte Zeile darf nicht
        // sofort einen Fehler zeigen, und eine korrigierte Zeile muss ihren
        // Fehler beim Tippen verlieren. Sonst verschwindet die Fehlermeldung
        // erst beim Verlassen des Feldes, verschiebt den Speichern-Knopf um
        // eine Zeile und schluckt den Klick des Nutzers (E2E: ea-booking-kinds).
        mode: 'onChange',
    });
    const expense = useFieldArray({control, name: 'expense'});
    const income = useFieldArray({control, name: 'income'});

    const expenseValues = useWatch({control, name: 'expense'}) ?? [];
    const incomeValues = useWatch({control, name: 'income'}) ?? [];
    const hasDuplicates = hasDuplicateTypes(expenseValues) || hasDuplicateTypes(incomeValues);

    const submit = async (values: KindsFormValues) => {
        if (isSaving || hasDuplicateTypes(values.expense) || hasDuplicateTypes(values.income)) return;
        setIsSaving(true);
        try {
            await saveEaKinds({
                expense: toPayload(values.expense),
                income: toPayload(values.income),
            });
            onSaved(true);
        } catch {
            onSaved(false);
        } finally {
            setIsSaving(false);
        }
    };

    return (
        <form
            noValidate
            onSubmit={handleSubmit(submit)}
            data-testid="ea-kinds-settings-panel"
            className="rounded-box border border-base-300 bg-base-100 p-6 space-y-4"
        >
            <div>
                <h2 className="text-xl font-semibold"><Trans>Arten der Buchhaltung</Trans></h2>
                <p className="text-sm opacity-70">
                    <Trans>Die Art-Listen gelten je Brand für Einnahmen und Ausgaben. Doppelte Arten sind nicht erlaubt.</Trans>
                </p>
            </div>

            <KindListSection
                legend={t`Ausgaben-Arten`}
                direction="expense"
                rows={expense.fields}
                register={register}
                errors={errors}
                onAdd={() => expense.append({...EMPTY_ROW})}
                onRemove={expense.remove}
            />
            <KindListSection
                legend={t`Einnahmen-Arten`}
                direction="income"
                rows={income.fields}
                register={register}
                errors={errors}
                onAdd={() => income.append({...EMPTY_ROW})}
                onRemove={income.remove}
            />

            {hasDuplicates && (
                <p className="alert alert-error" role="alert">
                    <Trans>Doppelte Arten sind nicht erlaubt. Bitte fassen Sie die Einträge je Richtung zusammen.</Trans>
                </p>
            )}

            <button type="submit" className="btn btn-primary btn-sm" disabled={!isValid || hasDuplicates || isSaving}>
                <Trans>Arten speichern</Trans>
            </button>
        </form>
    );
}

export default function EaKindsSettingsPanel({onKindsSaved}: {onKindsSaved?: () => void} = {}) {
    const kinds = useEaKinds();
    const [message, setMessage] = useState<{kind: 'success' | 'error'; text: string} | null>(null);

    if (kinds.isLoading && !kinds.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="status">
                <div className="card-body p-6">
                    <span className="loading loading-spinner loading-md" aria-hidden="true"/>
                    <p className="mt-2"><Trans>Arten werden geladen …</Trans></p>
                </div>
            </div>
        );
    }

    if (kinds.error || !kinds.data) {
        return (
            <div className="card bg-base-100 border border-base-300 shadow-sm" role="alert">
                <div className="card-body p-6">
                    <h2 className="card-title text-primary"><Trans>Arten nicht verfügbar</Trans></h2>
                    <p><Trans>Die Art-Listen konnten nicht geladen werden.</Trans></p>
                    <div>
                        <button type="button" className="btn btn-primary btn-sm" onClick={() => void kinds.mutate()}>
                            <Trans>Erneut laden</Trans>
                        </button>
                    </div>
                </div>
            </div>
        );
    }

    const onSaved = (success: boolean) => {
        setMessage(success
            ? {kind: 'success', text: t`Die Arten wurden gespeichert.`}
            : {kind: 'error', text: t`Die Arten konnten nicht gespeichert werden. Bitte erneut versuchen.`});
        if (success) {
            void kinds.mutate();
            // Die Buchungsdialoge lesen die Arten aus `GET reference`; ohne
            // dieses Neuladen zeigt der nächste Dialog die alte Liste, bis die
            // Seite komplett neu geladen wird (#81).
            onKindsSaved?.();
        }
    };

    return (
        <div className="space-y-3">
            <EaKindsForm key={JSON.stringify(kinds.data)} initial={kinds.data} onSaved={onSaved}/>
            {message?.kind === 'success' && (
                <p className="alert alert-success" role="status">{message.text}</p>
            )}
            {message?.kind === 'error' && (
                <p className="alert alert-error" role="alert">{message.text}</p>
            )}
        </div>
    );
}
