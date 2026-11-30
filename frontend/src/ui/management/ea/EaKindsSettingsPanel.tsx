import { useState, type ChangeEvent } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import {
    useFieldArray,
    useForm,
    useWatch,
    type FieldErrors,
    type UseFormRegister,
    type UseFormSetValue,
} from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
    saveEaKinds,
    useEaKinds,
    useEaReference,
    type EaKind,
    type EaKindLists,
    type EaReference,
} from '../../../logic/useEa';
import { usePermissions } from '../../../logic/usePermissions';
import EaValidityHint from './EaValidityHint';

interface KindRowValues {
    type: string;
    /** Der Rohwert aus der Liste; Labels alter Zeilen bleiben erhalten. */
    e1a: string;
    /** Leer bedeutet "kein Standard-Anteil" (`null`) aus Altbeständen. */
    share: string;
    /** Vorgabe-Nutzungsdauer in Jahren; nur für AfA-Kennzahlen sichtbar und optional. */
    life: string;
}

interface KindsFormValues {
    expense: KindRowValues[];
    income: KindRowValues[];
}

/** D-110/111: the KZ catalogue is served by `GET /ea/reference`. */
interface KzOption {
    value: string;
    label: string;
}

const kzEntrySchema = z.union([
    z.string(),
    z.object({code: z.string(), label: z.string().optional()}),
    z.object({kz: z.string(), bezeichnung: z.string().optional()}),
]);

const kzCatalogueSchema = z.object({
    expense_codes: z.array(kzEntrySchema).optional(),
    income_codes: z.array(kzEntrySchema).optional(),
    e1b_codes: z.array(kzEntrySchema).optional(),
    labels: z.record(z.string(), z.string()).optional(),
});

type KzEntry = z.infer<typeof kzEntrySchema>;

interface KzCatalogue {
    expense_codes?: KzEntry[];
    income_codes?: KzEntry[];
    e1b_codes?: KzEntry[];
    labels?: Record<string, string>;
}

/**
 * The catalogue is served by the API and may arrive as vectors, as labelled
 * entries, or as a code→label map. Unknown shapes degrade to an empty select.
 */
const readKzCatalogue = (reference: EaReference | undefined): KzCatalogue | null => {
    const raw = (reference as unknown as {kz_catalogue?: unknown} | undefined)?.kz_catalogue;
    const labelMap = z.record(z.string(), z.string()).safeParse(raw);
    if (labelMap.success) {
        return {
            expense_codes: Object.keys(labelMap.data),
            income_codes: Object.keys(labelMap.data),
            labels: labelMap.data,
        };
    }
    const flat = z.array(kzEntrySchema).safeParse(raw);
    if (flat.success) {
        return {expense_codes: flat.data, income_codes: flat.data, e1b_codes: []};
    }
    const vectors = kzCatalogueSchema.safeParse(raw);
    return vectors.success ? vectors.data : null;
};

const kzCodeOf = (value: string): string => value.match(/^\d+/)?.[0] ?? value;

const toKzOption = (entry: KzEntry, labels: Record<string, string> | undefined): KzOption => {
    if (typeof entry === 'string') {
        const label = labels?.[entry];
        return {value: entry, label: label === undefined ? entry : `${entry} - ${label}`};
    }
    const code = 'code' in entry ? entry.code : entry.kz;
    const label = 'code' in entry ? entry.label : entry.bezeichnung;
    const knownLabel = label ?? labels?.[code];
    return {value: code, label: knownLabel === undefined ? code : `${code} - ${knownLabel}`};
};

/** E1B codes (including the shared 9135) are selectable for expenses as well. */
const kzOptionsFor = (catalogue: KzCatalogue | null, direction: 'expense' | 'income'): KzOption[] => {
    if (catalogue === null) return [];
    const entries = direction === 'expense'
        ? [...(catalogue.expense_codes ?? []), ...(catalogue.e1b_codes ?? [])]
        : (catalogue.income_codes ?? []);
    const byCode = new Map<string, KzOption>();
    for (const entry of entries) {
        const option = toKzOption(entry, catalogue.labels);
        const code = kzCodeOf(option.value);
        const existing = byCode.get(code);
        if (existing === undefined || (existing.label === existing.value && option.label !== option.value)) {
            byCode.set(code, option);
        }
    }
    return [...byCode.values()];
};

/** D-110: an old category name may still carry the share in its label. */
const LEGACY_SHARE_SUFFIX = /(?:^|\s)\d{1,3}\s*%/u;

const hasLegacyShareSuffix = (name: string): boolean => LEGACY_SHARE_SUFFIX.test(name);

const shareIsValid = (value: string): boolean => {
    if (value.trim() === '') return true;
    const share = Number(value);
    return Number.isInteger(share) && share >= 0 && share <= 100 && share % 5 === 0;
};

/**
 * Nur Ausgaben-Arten mit einer dieser AfA-Kennzahlen tragen eine
 * Vorgabe-Nutzungsdauer. Das `E1B `-Präfix gehört nicht zum Code, 9135 ist
 * als geteilte Kennzahl in beiden Richtungen wählbar.
 */
const AFA_KZ_CODES = new Set(['9130', '9134', '9135', '9500']);

const lifeIsValid = (value: string): boolean => {
    if (value.trim() === '') return true;
    const years = Number(value);
    return Number.isInteger(years) && years >= 2 && years <= 99;
};

/** `E1B 9135` und `9130 - Andere Anlagegüter` führen beide auf ihren reinen Code. */
const afaCodeOf = (value: string): string =>
    (value.trim().replace(/^E1B\s*/iu, '').match(/^\d+/)?.[0] ?? '');

const isAfaKz = (value: string): boolean => AFA_KZ_CODES.has(afaCodeOf(value));

// Factory, called inside the component: a `t` macro at module scope would be
// evaluated before i18n.activate() (see main.tsx).
const createKindsSchema = () => {
    const row = z.object({
        type: z.string().trim().min(1, t`Bitte eine Art angeben`),
        e1a: z.string(),
        share: z.string().refine(shareIsValid,
            t`Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben`),
        life: z.string().refine(lifeIsValid,
            t`Nutzungsdauer zwischen 2 und 99 Jahren angeben oder leer lassen`),
    });

    return z.object({
        expense: z.array(row),
        income: z.array(row),
    });
};

const EMPTY_ROW: KindRowValues = {type: '', e1a: '', share: '100', life: ''};

const toFormRows = (kinds: EaKind[]): KindRowValues[] => kinds.map((kind) => ({
    type: kind.type,
    e1a: kind.e1a ?? '',
    share: kind.share_percent === null ? '' : String(kind.share_percent),
    life: kind.default_life_years === null || kind.default_life_years === undefined
        ? ''
        : String(kind.default_life_years),
}));

const toFormValues = (lists: EaKindLists): KindsFormValues => ({
    expense: toFormRows(lists.expense),
    income: toFormRows(lists.income),
});

/** A row that was not touched keeps its stored KZ string, including old labels. */
const toPayload = (rows: KindRowValues[]): EaKind[] => rows.map((row) => ({
    type: row.type.trim(),
    e1a: row.e1a.trim() === '' ? null : row.e1a.trim(),
    share_percent: row.share.trim() === '' ? null : Number(row.share),
    default_life_years: row.life.trim() === '' ? null : Number(row.life),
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
    values: ReadonlyArray<Partial<KindRowValues> | undefined>;
    kzOptions: KzOption[];
    register: UseFormRegister<KindsFormValues>;
    setValue: UseFormSetValue<KindsFormValues>;
    errors: FieldErrors<KindsFormValues>;
    /** #168: Schreiben ist super_admin-exklusiv; sonst ist die Liste nur lesbar. */
    disabled?: boolean;
    onAdd: () => void;
    onRemove: (index: number) => void;
}

function KindListSection({
    legend, direction, rows, values, kzOptions, register, setValue, errors, disabled = false, onAdd, onRemove,
}: KindListSectionProps) {
    const label = direction === 'expense' ? t`Ausgaben` : t`Einnahmen`;
    const rowErrors = direction === 'expense' ? errors.expense : errors.income;

    return (
        <fieldset className="rounded-box border border-base-300 bg-base-100 p-4">
            <legend className="px-2 font-semibold">{legend}</legend>
            <p className="text-sm opacity-70 mb-3">
                <Trans>Name, E1A/E1B-Kennzahl und Vorgabe-Betriebsanteil je Kategorie; bei einer AfA-Kennzahl zusätzlich die Vorgabe-Nutzungsdauer in Jahren. Leere Kennzahl, Anteil oder Nutzungsdauer bleiben ungesetzt.</Trans>
            </p>
            <div className="space-y-3">
                {rows.map((row, index) => {
                    const position = index + 1;
                    const currentType = values[index]?.type ?? '';
                    const currentKz = values[index]?.e1a ?? '';
                    const hasCurrentKz = currentKz.trim() !== '';
                    const showsLife = direction === 'expense' && isAfaKz(currentKz);
                    const selectOptions = hasCurrentKz && !kzOptions.some((option) => option.value === currentKz)
                        ? [...kzOptions, {value: currentKz, label: currentKz}]
                        : kzOptions;
                    return (
                    <div key={row.id} className="grid grid-cols-1 md:grid-cols-5 gap-3 items-start">
                        <label className="form-control">
                            <span className="label-text"><Trans>Name</Trans></span>
                            <input
                                type="text"
                                className="input input-bordered input-sm"
                                aria-label={t`Art ${position} (${label})`}
                                {...register(`${direction}.${index}.type`)}
                                disabled={disabled}
                                required
                            />
                            {hasLegacyShareSuffix(currentType) && (
                                <span className="text-xs opacity-70" role="note">
                                    <Trans>Anteil bitte im eigenen Feld pflegen</Trans>
                                </span>
                            )}
                            {rowErrors?.[index]?.type?.message && (
                                <span className="text-error-strong text-xs mt-1">{rowErrors[index].type?.message}</span>
                            )}
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>E1A/E1B-Kennzahl</Trans></span>
                            <select
                                className="select select-bordered select-sm"
                                aria-label={t`E1a-Kennzahl ${position} (${label})`}
                                disabled={disabled}
                                {...register(`${direction}.${index}.e1a`, {
                                    // Eine Vorgabe-Nutzungsdauer gilt nur für AfA-
                                    // Kennzahlen; beim Wechsel weg davon wird sie
                                    // geleert, damit kein unsichtbarer Wert stehen bleibt.
                                    onChange: (event: ChangeEvent<HTMLSelectElement>) => {
                                        if (!isAfaKz(event.target.value)) {
                                            setValue(`${direction}.${index}.life`, '', {shouldValidate: true});
                                        }
                                    },
                                })}
                            >
                                <option value="">{t`Keine Kennzahl`}</option>
                                {selectOptions.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        </label>
                        <label className="form-control">
                            <span className="label-text"><Trans>Vorgabe-Betriebsanteil (%)</Trans></span>
                            <input
                                type="number"
                                min={0}
                                max={100}
                                step={5}
                                className="input input-bordered input-sm"
                                aria-label={t`Betriebsanteil ${position} (${label})`}
                                {...register(`${direction}.${index}.share`)}
                                disabled={disabled}
                                required
                            />
                            {rowErrors?.[index]?.share?.message && (
                                <span className="text-error-strong text-xs mt-1">{rowErrors[index].share?.message}</span>
                            )}
                        </label>
                        {showsLife && (
                            <label className="form-control">
                                <span className="label-text"><Trans>Vorgabe-Nutzungsdauer (Jahre)</Trans></span>
                                <input
                                    type="number"
                                    min={2}
                                    max={99}
                                    className="input input-bordered input-sm"
                                    aria-label={t`Nutzungsdauer ${position} (${label})`}
                                    {...register(`${direction}.${index}.life`)}
                                    disabled={disabled}
                                />
                                {rowErrors?.[index]?.life?.message && (
                                    <span className="text-error-strong text-xs mt-1">{rowErrors[index].life?.message}</span>
                                )}
                            </label>
                        )}
                        <div className="flex md:justify-end md:pt-6">
                            <button
                                type="button"
                                className="btn btn-ghost btn-sm text-error-strong"
                                onClick={() => onRemove(index)}
                                disabled={disabled}
                                aria-label={t`Art ${position} (${label}) entfernen`}
                            >
                                <span className="iconify mdi--delete" aria-hidden="true"/> <Trans>Kategorie entfernen</Trans>
                            </button>
                        </div>
                    </div>
                    );
                })}
                {rows.length === 0 && (
                    <p className="text-sm opacity-70"><Trans>Noch keine Arten in dieser Richtung.</Trans></p>
                )}
            </div>
            <button
                type="button"
                className="btn btn-outline btn-sm mt-3"
                onClick={onAdd}
                disabled={disabled}
                aria-label={direction === 'expense' ? t`Ausgaben-Art hinzufügen` : t`Einnahmen-Art hinzufügen`}
            >
                <span className="iconify mdi--plus" aria-hidden="true"/> <Trans>Kategorie hinzufügen</Trans>
            </button>
        </fieldset>
    );
}

interface KindsFormProps {
    initial: EaKindLists;
    kzOptions: {expense: KzOption[]; income: KzOption[]};
    canEdit: boolean;
    lastPinnedYear: number;
    onSaved: (success: boolean) => void;
}

function EaKindsForm({initial, kzOptions, canEdit, lastPinnedYear, onSaved}: KindsFormProps) {
    const [isSaving, setIsSaving] = useState(false);
    const {register, control, handleSubmit, setValue, formState: {errors, isValid}} = useForm<KindsFormValues>({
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
        if (!canEdit) return;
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

            {canEdit && <EaValidityHint lastPinnedYear={lastPinnedYear} testId="ea-kinds-validity"/>}

            <KindListSection
                legend={t`Ausgaben-Arten`}
                direction="expense"
                rows={expense.fields}
                values={expenseValues}
                kzOptions={kzOptions.expense}
                register={register}
                setValue={setValue}
                errors={errors}
                disabled={!canEdit}
                onAdd={() => expense.append({...EMPTY_ROW})}
                onRemove={expense.remove}
            />
            <KindListSection
                legend={t`Einnahmen-Arten`}
                direction="income"
                rows={income.fields}
                values={incomeValues}
                kzOptions={kzOptions.income}
                register={register}
                setValue={setValue}
                errors={errors}
                disabled={!canEdit}
                onAdd={() => income.append({...EMPTY_ROW})}
                onRemove={income.remove}
            />

            <p className="text-sm opacity-70">
                <Trans>Entfernte Kategorien bleiben in bestehenden Buchungen als Namens-Snapshot erhalten.</Trans>
            </p>

            {!canEdit && (
                <p className="alert alert-info text-sm" role="note" data-testid="ea-kinds-readonly">
                    <Trans>Nur Super-Admins können die Arten ändern. Die gespeicherten Arten gelten weiterhin für alle Buchungen.</Trans>
                </p>
            )}

            {hasDuplicates && (
                <p className="alert alert-error" role="alert">
                    <Trans>Doppelte Arten sind nicht erlaubt. Bitte fassen Sie die Einträge je Richtung zusammen.</Trans>
                </p>
            )}

            <button type="submit" className="btn btn-primary btn-sm"
                disabled={!canEdit || !isValid || hasDuplicates || isSaving}>
                <Trans>Arten speichern</Trans>
            </button>
        </form>
    );
}

export default function EaKindsSettingsPanel({onKindsSaved, lastPinnedYear}: {
    onKindsSaved?: () => void;
    lastPinnedYear: number;
}) {
    // #168: `PUT /ea/kinds` ist super_admin-exklusiv. Vorher rendete das
    // Formular für jede EA-Rolle bedienbar und der Server antwortete mit einer
    // generischen 403 — im Cockpit sah das aus wie "nichts passiert".
    const {isSuperAdmin} = usePermissions();
    const kinds = useEaKinds();
    const reference = useEaReference();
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

    const catalogue = readKzCatalogue(reference.data);
    const kzOptions = {
        expense: kzOptionsFor(catalogue, 'expense'),
        income: kzOptionsFor(catalogue, 'income'),
    };

    return (
        <div className="space-y-3">
            <EaKindsForm key={JSON.stringify(kinds.data)} initial={kinds.data} kzOptions={kzOptions}
                canEdit={isSuperAdmin} lastPinnedYear={lastPinnedYear} onSaved={onSaved}/>
            {message?.kind === 'success' && (
                <p className="alert alert-success" role="status">{message.text}</p>
            )}
            {message?.kind === 'error' && (
                <p className="alert alert-error" role="alert">{message.text}</p>
            )}
        </div>
    );
}
