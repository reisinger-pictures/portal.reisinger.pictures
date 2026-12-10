import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {useId, useState} from 'react';
import {Product} from '../../../api';
import {formatEuro, formatPercent} from '../../../logic/formatCurrency';
import {formatGermanEuroInput, parseGermanEuroCents} from '../../../logic/eaPaymentBalancesApi';
import {useUI} from '../../components/UIContext';

export interface BatchUpdate {
    id: string;
    description: string;
    price: number;
}

interface BatchData {
    description: string;
    /**
     * PR-03: the raw typed text, not a parsed number. Parsing on every
     * keystroke (`parseFloat(...) || 0`) silently turned an emptied or
     * invalid field into the stored price 0; the text is validated only
     * when saving, and an invalid value keeps the batch open with a
     * per-row error instead of being sent.
     */
    price: string;
}

/** PR-03: per-row outcome of a batch save, so partial failures stay visible. */
export interface BatchSaveOutcome {
    failures: {id: string; error: string}[];
}

/**
 * The `price` column carries two units depending on the product type: cents for
 * items and fixed discounts, hundredths of a percent for percentage discounts.
 * The type therefore selects the formatter — a fixed discount is an amount,
 * a percentage discount is not. `formatPercent` reads the stored hundredths
 * itself; `formatEuro` works in euros and therefore gets the explicit division.
 */
// PR-09: per-row accessible names. Each helper turns the row value into a
// plain variable, which is what the Lingui no-expression-in-message rule
// requires; a module-scope *function* is safe because `t` runs when called.
const descriptionLabel = (product: Product): string => {
    const name = product.name;
    return t`Beschreibung für ${name}`;
};

const priceLabel = (product: Product): string => {
    const name = product.name;
    return t`Wert für ${name}`;
};

const editLabel = (product: Product): string => {
    const name = product.name;
    return t`Bearbeiten: ${name}`;
};

const deleteLabel = (product: Product): string => {
    const name = product.name;
    return t`Löschen: ${name}`;
};

function formatProductValue(price: number, type: Product['type']): string {
    return type === 'discount_percent'
        ? formatPercent(price)
        : formatEuro(price / 100);
}

interface ProductBatchTableProps {
    title: string;
    products: Product[];
    onEdit: (p: Product) => void;
    onDelete: (id: string) => void;
    onBatchSave: (updates: BatchUpdate[]) => Promise<BatchSaveOutcome>;
}

export default function ProductBatchTable({title, products, onEdit, onDelete, onBatchSave}: ProductBatchTableProps) {
    const {confirm} = useUI();
    const [isBatchMode, setIsBatchMode] = useState(false);
    const [batchData, setBatchData] = useState<Record<string, BatchData>>({});
    const [batchInitial, setBatchInitial] = useState<Record<string, BatchData>>({});
    const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
    const [batchError, setBatchError] = useState<string | null>(null);
    const [isSaving, setIsSaving] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const searchInputId = `batch-search-${useId().replaceAll(':', '')}`;

    const handleStartBatchMode = () => {
        const initial: Record<string, BatchData> = {};
        products.forEach(p => {
            // PR-04: German text prefill (formatGermanEuroInput over the stored
            // hundredths) instead of a float division fed into a number input.
            initial[p.id] = {description: p.description || '', price: formatGermanEuroInput(p.price)};
        });
        setBatchData(initial);
        setBatchInitial(initial);
        setRowErrors({});
        setBatchError(null);
        setIsBatchMode(true);
    };

    const updateField = (id: string, field: 'description' | 'price', value: string) => {
        setBatchData(prev => ({
            ...prev,
            [id]: {
                ...prev[id],
                [field]: value
            }
        }));
        // Editing a row clears its previous error so the message never
        // describes a value that is no longer in the field.
        setRowErrors(prev => {
            if (prev[id] === undefined) return prev;
            const next = {...prev};
            delete next[id];
            return next;
        });
    };

    // PR-03/PR-04: an emptied/invalid/negative price is a visible per-row
    // error, never a silent 0. The German text parses digit-wise into whole
    // hundredths (cents or percent-hundredths) — no float `* 100`.
    const parseBatchPrice = (raw: string): number | null => {
        const parsed = parseGermanEuroCents(raw);
        return parsed !== null && parsed >= 0 ? parsed : null;
    };

    const handleSave = async () => {
        const invalid: Record<string, string> = {};
        const updates: BatchUpdate[] = [];
        for (const [id, data] of Object.entries(batchData)) {
            const price = parseBatchPrice(data.price);
            const product = products.find(p => p.id === id);
            if (price === null) {
                invalid[id] = t`Bitte geben Sie einen gültigen Wert ein (mindestens 0).`;
            } else if (product?.type === 'discount_percent' && price > 10000) {
                invalid[id] = t`Prozent darf maximal 100 sein.`;
            } else {
                updates.push({id, description: data.description, price});
            }
        }
        if (Object.keys(invalid).length > 0) {
            setRowErrors(prev => ({...prev, ...invalid}));
            return;
        }

        setRowErrors({});
        setBatchError(null);
        setIsSaving(true);
        try {
            const outcome = await onBatchSave(updates);
            const failures = outcome?.failures ?? [];
            if (failures.length > 0) {
                // PR-03: stay in batch mode with every edit intact; only the
                // failed rows carry their error. Already-saved rows are
                // skipped by the parent on a re-save (unchanged vs. server).
                setRowErrors(Object.fromEntries(failures.map(failure => [failure.id, failure.error])));
                return;
            }
            setRowErrors({});
            setIsBatchMode(false);
        } catch {
            setBatchError(t`Die Änderungen konnten nicht gespeichert werden. Bitte versuchen Sie es erneut.`);
        } finally {
            setIsSaving(false);
        }
    };

    // PR-03: discarding batch edits asks first, like the coupon drawer.
    const handleCancelBatch = async () => {
        const isDirty = Object.entries(batchData).some(([id, data]) => {
            const initial = batchInitial[id];
            return initial === undefined || initial.description !== data.description || initial.price !== data.price;
        });
        if (isDirty && !(await confirm({
            title: t`Ungespeicherte Änderungen`,
            message: t`Möchtest du die eingegebenen Änderungen wirklich verwerfen?`,
            confirmText: t`Verwerfen`,
            confirmColor: 'warning',
        }))) {
            return;
        }
        setRowErrors({});
        setBatchError(null);
        setIsBatchMode(false);
    };

    const filteredProducts = products.filter(p =>
        p.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
        (p.description || '').toLowerCase().includes(searchTerm.toLowerCase())
    );

    return (
        <div className="bg-base-100 border border-base-300 rounded-box p-4 md:p-6 shadow-sm mb-6 last:mb-0">
            <h2 className="text-xl font-bold text-primary mb-3">{title} <span
                className="opacity-50 text-sm font-normal">({products.length})</span></h2>

            <div className="flex flex-col sm:flex-row items-center gap-2 mb-4">
                <div className="relative flex-1 w-full">
                    <span
                        className="iconify mdi--magnify absolute left-3 top-1/2 -translate-y-1/2 text-base-content/50"></span>
                    <label htmlFor={searchInputId} className="sr-only"><Trans>In {title} suchen</Trans></label>
                    <input
                        id={searchInputId}
                        type="text"
                        placeholder={`In ${title} suchen...`}
                        className="input input-sm input-bordered w-full pl-9 min-h-11"
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                    />
                </div>
                {products.length > 0 && (
                    <div className="shrink-0 w-full sm:w-auto">
                        {isBatchMode ? (
                            <div className="flex gap-2 w-full">
                                <button className="btn btn-sm btn-ghost flex-1 sm:flex-none min-h-11"
                                        onClick={() => void handleCancelBatch()} disabled={isSaving}><Trans>Abbrechen</Trans>
                                </button>
                                <button className="btn btn-sm btn-primary flex-1 sm:flex-none min-h-11" onClick={handleSave}
                                        disabled={isSaving}>
                                    {isSaving ? <span className="loading loading-spinner"></span> : <Trans>Speichern</Trans>}
                                </button>
                            </div>
                        ) : (
                            <button className="btn btn-sm btn-outline btn-primary w-full min-h-11"
                                    onClick={handleStartBatchMode}>
                                <span className="iconify mdi--table-edit mr-1 text-lg"></span> <Trans>Massenbearbeitung</Trans>
                            </button>
                        )}
                    </div>
                )}
            </div>

            {batchError && (
                <p className="text-error text-sm mb-4" role="alert">{batchError}</p>
            )}

            {/* DESKTOP VIEW (Table) */}
            <div className="hidden md:block overflow-x-auto">
                <table className="table table-zebra w-full">
                    <thead>
                    <tr>
                        <th className="w-7/20"><Trans>Name</Trans></th>
                        <th className="w-9/20"><Trans>Beschreibung</Trans></th>
                        <th className="text-right w-28"><Trans>Wert</Trans></th>
                        {!isBatchMode && <th className="text-right w-24"><Trans>Aktionen</Trans></th>}
                    </tr>
                    </thead>
                    <tbody>
                    {filteredProducts.map(p => (
                        <tr key={p.id}>
                            <td>
                                <div className="font-bold text-base-content">{p.name}</div>
                                <div className="mt-1.5">
                                    {p.type === 'item' && <span className="badge badge-info badge-xs"><Trans>Leistung</Trans></span>}
                                    {p.type === 'discount_fixed' &&
                                        <span className="badge badge-warning badge-xs"><Trans>Rabatt (€)</Trans></span>}
                                    {p.type === 'discount_percent' &&
                                        <span className="badge badge-warning badge-xs"><Trans>Rabatt (%)</Trans></span>}
                                </div>
                            </td>
                            <td>
                                {isBatchMode ? (
                                    <input
                                        type="text"
                                        aria-label={descriptionLabel(p)}
                                        className="input input-sm input-bordered w-full min-h-11"
                                        value={batchData[p.id]?.description ?? ''}
                                        onChange={e => updateField(p.id, 'description', e.target.value)}
                                        placeholder={t`Optional – leer lassen`}
                                    />
                                ) : (
                                    <div className="text-sm opacity-70 leading-relaxed">{p.description || '-'}</div>
                                )}
                            </td>
                            <td className="text-right align-middle">
                                {isBatchMode ? (
                                    <>
                                        <label
                                            className="input input-sm input-bordered flex items-center gap-2 w-28 ml-auto min-h-11">
                                            <input
                                                type="text"
                                                inputMode="decimal"
                                                aria-label={priceLabel(p)}
                                                aria-describedby={rowErrors[p.id] !== undefined ? `batch-price-error-desktop-${p.id}` : undefined}
                                                className="grow text-right font-mono min-w-0"
                                                value={batchData[p.id]?.price ?? ''}
                                                aria-invalid={rowErrors[p.id] !== undefined}
                                                onChange={e => updateField(p.id, 'price', e.target.value)}
                                            />
                                            <span
                                                className="opacity-60 font-bold shrink-0">{p.type === 'discount_percent' ? '%' : '€'}</span>
                                        </label>
                                        {rowErrors[p.id] && (
                                            <span id={`batch-price-error-desktop-${p.id}`} className="text-error text-xs block mt-1 text-left" role="alert">{rowErrors[p.id]}</span>
                                        )}
                                    </>
                                ) : (
                                    <div className="font-mono font-bold text-primary whitespace-nowrap">
                                        {formatProductValue(p.price, p.type)}
                                    </div>
                                )}
                            </td>
                            {!isBatchMode && (
                                <td className="text-right align-middle">
                                    <div className="flex justify-end gap-1">
                                        <button className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11" aria-label={editLabel(p)} title={t`Bearbeiten`}
                                                onClick={() => onEdit(p)}>
                                            <span className="iconify mdi--pencil text-base"></span>
                                        </button>
                                        <button className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-error"
                                                aria-label={deleteLabel(p)}
                                                onClick={() => onDelete(p.id)} title={t`Löschen`}>
                                            <span className="iconify mdi--trash-can text-base"></span>
                                        </button>
                                    </div>
                                </td>
                            )}
                        </tr>
                    ))}
                    {filteredProducts.length === 0 && (
                        <tr>
                            <td colSpan={isBatchMode ? 3 : 4} className="text-center py-8 opacity-50">                                        <Trans>Keine Einträge
                                gefunden.</Trans>
                            </td>
                        </tr>
                    )}
                    </tbody>
                </table>
            </div>

            {/* MOBILE VIEW (Cards) */}
            <div className="md:hidden flex flex-col gap-4">
                {filteredProducts.map(p => (
                    <div key={p.id}
                         className="bg-base-200/50 border border-base-300 rounded-box p-4 relative flex flex-col gap-4 shadow-sm">
                        {!isBatchMode && (
                            <div className="absolute top-3 right-3 flex gap-1">
                                <button className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11"
                                        aria-label={editLabel(p)}
                                        onClick={() => onEdit(p)}>
                                    <span className="iconify mdi--pencil text-lg"></span>
                                </button>
                                <button className="btn btn-ghost btn-sm btn-square min-h-11 min-w-11 text-error"
                                        aria-label={deleteLabel(p)}
                                        onClick={() => onDelete(p.id)}>
                                    <span className="iconify mdi--trash-can text-lg"></span>
                                </button>
                            </div>
                        )}
                        <div className={!isBatchMode ? "pr-16" : ""}>
                            <div className="font-bold text-base leading-tight mb-2 text-base-content">{p.name}</div>
                            <div className="flex flex-wrap gap-1">
                                {p.type === 'item' && <span className="badge badge-info badge-xs"><Trans>Leistung</Trans></span>}
                                {p.type === 'discount_fixed' &&
                                    <span className="badge badge-warning badge-xs"><Trans>Rabatt (€)</Trans></span>}
                                {p.type === 'discount_percent' &&
                                    <span className="badge badge-warning badge-xs"><Trans>Rabatt (%)</Trans></span>}
                            </div>
                        </div>

                        <div className="flex flex-col gap-1">
                            <span className="text-sm font-bold opacity-70"><Trans>Beschreibung</Trans></span>
                            {isBatchMode ? (
                                <input
                                    type="text"
                                    aria-label={descriptionLabel(p)}
                                    className="input input-sm input-bordered w-full min-h-11"
                                    value={batchData[p.id]?.description ?? ''}
                                    onChange={e => updateField(p.id, 'description', e.target.value)}
                                    placeholder={t`Optional – leer lassen`}
                                />
                            ) : (
                                <div className="text-sm opacity-80 leading-relaxed">{p.description ||
                                    <span className="italic opacity-40"><Trans>Keine Beschreibung</Trans></span>}</div>
                            )}
                        </div>

                        <div className="flex flex-col gap-1">
                            <span className="text-sm font-bold opacity-70"><Trans>Wert</Trans></span>
                            {isBatchMode ? (
                                <>
                                    <label className="input input-sm input-bordered flex items-center gap-2 w-full min-h-11">
                                        <input
                                            type="text"
                                            inputMode="decimal"
                                            aria-label={priceLabel(p)}
                                            aria-describedby={rowErrors[p.id] !== undefined ? `batch-price-error-mobile-${p.id}` : undefined}
                                            className="grow text-right font-mono min-w-0"
                                            value={batchData[p.id]?.price ?? ''}
                                            aria-invalid={rowErrors[p.id] !== undefined}
                                            onChange={e => updateField(p.id, 'price', e.target.value)}
                                        />
                                        <span
                                            className="opacity-60 font-bold shrink-0">{p.type === 'discount_percent' ? '%' : '€'}</span>
                                    </label>
                                    {rowErrors[p.id] && (
                                        <span id={`batch-price-error-mobile-${p.id}`} className="text-error text-xs block mt-1" role="alert">{rowErrors[p.id]}</span>
                                    )}
                                </>
                            ) : (
                                <div className="font-mono font-bold text-primary text-lg">
                                    {formatProductValue(p.price, p.type)}
                                </div>
                            )}
                        </div>
                    </div>
                ))}
                {filteredProducts.length === 0 && (
                    <div
                        className="text-center py-8 opacity-50 border border-dashed border-base-300 rounded-box text-sm"><Trans>Keine
                        Einträge gefunden.</Trans></div>
                )}
            </div>

            {/* Speichern/Abbrechen am Listen-Ende (Nur im Batch Modus) */}
            {isBatchMode && products.length > 0 && (
                <div className="form-actions mt-4 pt-4 border-t border-base-300">
                    <button className="btn btn-sm btn-ghost min-h-11" onClick={() => void handleCancelBatch()}
                            disabled={isSaving}><Trans>Abbrechen</Trans>
                    </button>
                    <button className="btn btn-sm btn-primary min-h-11" onClick={handleSave} disabled={isSaving}>
                        {isSaving ? <span className="loading loading-spinner"></span> : <Trans>Speichern</Trans>}
                    </button>
                </div>
            )}
        </div>
    );
}
