import { useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {InvoiceItem, Product} from '../../../../api';
import AutocompleteInput from '../../../components/AutocompleteInput';
import {calculateEditorItemTotal, fixedPointToMajorUnits} from '../../../../logic/contractPricing';
import {formatGermanEuroInput, parseGermanEuroCents} from '../../../../logic/eaPaymentBalancesApi';
import {formatEuro} from '../../../../logic/formatCurrency';

interface InvoiceItemsTableProps {
    items: InvoiceItem[];
    /** Manual invoices use hundredths; contract snapshots keep whole units. */
    quantityMode?: 'manual' | 'contract';
    onItemChange: (index: number, field: string, value: string | number) => void;
    onAddItem: () => void;
    onRemoveItem: (index: number) => void;
    onMoveItemUp: (index: number) => void;
    onMoveItemDown: (index: number) => void;
}

/**
 * RE-15: the editor model keeps the price in major units (euros), but the
 * input is German euro text. The text is parsed to whole cents first
 * (`1.234,56` → 123456 cents → 1234.56 major units for the wire serializer,
 * which converts back to whole cents); invalid or negative text shows a
 * German error and is never propagated as a bogus number. The raw draft is
 * kept while typing and formatted canonically on blur.
 */
function GermanPriceInput({
    value,
    onCommit,
    ariaLabel,
    errorId,
    testId,
}: {
    value: number;
    onCommit: (majorUnits: number) => void;
    ariaLabel: string;
    errorId: string;
    testId: string;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const shown = draft ?? (Number.isFinite(value) ? formatGermanEuroInput(Math.round(value * 100)) : '');
    const cents = shown.trim() === '' ? null : parseGermanEuroCents(shown);
    const invalid = shown.trim() !== '' && (cents === null || cents < 0);

    return (
        <>
            <div className="join w-full">
                <input
                    required
                    type="text"
                    inputMode="decimal"
                    aria-label={ariaLabel}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? errorId : undefined}
                    data-testid={testId}
                    value={shown}
                    onChange={(event) => {
                        const raw = event.target.value;
                        setDraft(raw);
                        const parsed = raw.trim() === '' ? 0 : parseGermanEuroCents(raw);
                        if (parsed !== null && parsed >= 0) onCommit(parsed / 100);
                    }}
                    onBlur={() => {
                        if (!invalid) setDraft(null);
                    }}
                    className="input input-sm input-bordered join-item w-full font-mono text-right"
                />
                <span className="join-badge">€</span>
            </div>
            {invalid && (
                <span id={errorId} className="text-sm text-error-strong" role="alert">
                    <Trans>Bitte einen Betrag in Euro angeben, z. B. 1.234,56.</Trans>
                </span>
            )}
        </>
    );
}

export default function InvoiceItemsTable({
    items,
    quantityMode = 'manual',
    onItemChange,
    onAddItem,
    onRemoveItem,
    onMoveItemUp,
    onMoveItemDown
}: InvoiceItemsTableProps) {
    return (
        <div className="bg-base-100 p-6 rounded-box border border-base-300 shadow-sm">
            <div className="flex justify-between items-center border-b border-base-300 pb-2 mb-4">
                <h2 className="font-bold text-xl text-primary"><Trans>Leistungen / Positionen</Trans></h2>
                <button type="button" onClick={onAddItem} className="btn btn-sm btn-outline btn-primary">
                    + <Trans>Leistung hinzufügen</Trans>
                </button>
            </div>

            <div className="space-y-4">
                {items.map((item, idx) => {
                    const position = idx + 1;
                    const description = item.description;
                    const moveUpLabel = t`Position ${position} nach oben verschieben`;
                    const moveDownLabel = t`Position ${position} nach unten verschieben`;
                    const deleteLabel = description.trim() !== ''
                        ? t`Position ${position} „${description}“ löschen`
                        : t`Position ${position} löschen`;
                    const priceLabel = t`Preis pro Stück für Position ${position}`;
                    return (
                    <div key={idx} className="flex flex-col xl:flex-row flex-wrap gap-3 items-start xl:items-end p-3 bg-base-200 rounded-box border border-base-300">
                        <div className="flex flex-col gap-1 self-center shrink-0 mr-2">
                            <button
                                type="button"
                                onClick={() => onMoveItemUp(idx)}
                                disabled={idx === 0}
                                aria-label={moveUpLabel}
                                className="btn btn-xs btn-ghost btn-square min-h-11 min-w-11 md:min-h-0 md:min-w-0"
                            >
                                <span className="iconify mdi--arrow-up text-lg opacity-50"></span>
                            </button>
                            <button
                                type="button"
                                onClick={() => onMoveItemDown(idx)}
                                disabled={idx === items.length - 1}
                                aria-label={moveDownLabel}
                                className="btn btn-xs btn-ghost btn-square min-h-11 min-w-11 md:min-h-0 md:min-w-0"
                            >
                                <span className="iconify mdi--arrow-down text-lg opacity-50"></span>
                            </button>
                        </div>

                        <div className="form-control flex-3 min-w-50 w-full">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold"><Trans>Titel / Name</Trans></span>
                            </label>
                            <AutocompleteInput<Product>
                                value={item.description}
                                onChange={(val) => onItemChange(idx, 'description', val)}
                                endpoint="/api/management/products?type=item&q="
                                mapResponse={(data) => data.map(p => ({
                                    id: p.id,
                                    title: p.name,
                                    subtitle: formatEuro(p.price / 100),
                                    raw: p
                                }))}
                                onSelect={(p) => {
                                    onItemChange(idx, 'description', p.name);
                                    onItemChange(idx, 'notes', p.description || '');
                                    onItemChange(idx, 'price', p.price / 100);
                                }}
                                placeholder={t`z.B. Fotoshooting`}
                                className="input input-sm input-bordered w-full"
                            />
                        </div>

                        <div className="form-control flex-2 min-w-30 w-full">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold whitespace-normal"><Trans>Zusatz (kleingedruckt)</Trans></span>
                            </label>
                            <input
                                type="text"
                                value={item.notes}
                                onChange={(e) => onItemChange(idx, 'notes', e.target.value)}
                                className="input input-sm input-bordered w-full"
                                placeholder={t`Optional`}
                            />
                        </div>

                        <div className="flex flex-row gap-2 w-full xl:w-auto shrink-0">
                            <div className="form-control w-20 flex-1 xl:flex-none">
                                <label className="label py-1">
                                    <span className="label-text text-sm font-bold"><Trans>Menge</Trans></span>
                                </label>
                                <input
                                    required
                                    type="number"
                                    step={quantityMode === 'contract' ? '1' : '0.25'}
                                    min={quantityMode === 'contract' ? '1' : '0.25'}
                                    value={item.qty}
                                    onChange={(e) => onItemChange(idx, 'qty', parseFloat(e.target.value) || 0)}
                                    className="input input-sm input-bordered w-full font-mono text-center"
                                />
                            </div>
                            <div className="form-control w-28 flex-1 xl:flex-none">
                                <label className="label py-1">
                                    <span className="label-text text-sm font-bold"><Trans>Preis / Stück</Trans></span>
                                </label>
                                <GermanPriceInput
                                    value={item.price}
                                    onCommit={(majorUnits) => onItemChange(idx, 'price', majorUnits)}
                                    ariaLabel={priceLabel}
                                    errorId={`invoice-item-price-${idx}-error`}
                                    testId={`invoice-item-price-${idx}`}
                                />
                            </div>
                        </div>

                        <div className="form-control w-full md:w-28 shrink-0">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold"><Trans>Gesamt</Trans></span>
                            </label>
                            <div className="text-right font-mono font-bold mt-1 text-base-content">
                                {formatEuro(fixedPointToMajorUnits(calculateEditorItemTotal(item, quantityMode)))}
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={() => onRemoveItem(idx)}
                            aria-label={deleteLabel}
                            className="btn btn-sm btn-ghost text-error shrink-0 mt-7 xl:mt-0 ml-auto min-h-11 md:min-h-0"
                        >
                            <span className="iconify mdi--trash-can text-lg"></span>
                        </button>
                    </div>
                    );
                })}
            </div>
        </div>
    );
}
