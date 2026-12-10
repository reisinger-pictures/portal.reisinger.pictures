import { useState } from 'react';
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {InvoiceDiscount, Product} from '../../../../api';
import AutocompleteInput from '../../../components/AutocompleteInput';
import {calculateEditorDiscountAmounts} from '../../../../logic/contractPricing';
import {formatGermanEuroInput, parseGermanEuroCents} from '../../../../logic/eaPaymentBalancesApi';
import {formatEuro, formatPercent} from '../../../../logic/formatCurrency';

interface InvoiceDiscountsSectionProps {
    discounts: InvoiceDiscount[];
    subtotal: number;
    onDiscountChange: (index: number, field: string, value: string | number) => void;
    onAddDiscount: () => void;
    onRemoveDiscount: (index: number) => void;
    onMoveDiscountUp?: (index: number) => void;
    onMoveDiscountDown?: (index: number) => void;
}

function getOrderedDiscountAmounts(subtotal: number, discounts: InvoiceDiscount[]): number[] | null {
    try {
        return calculateEditorDiscountAmounts(subtotal, discounts);
    } catch {
        return null;
    }
}

function formatDiscountAmount(amount: number | undefined): string {
    // '—' stays distinct from formatEuro's '--- €' placeholder: here it means
    // "this discount line has no computable amount yet" (the shared pricing
    // input is still invalid), not "the amount is broken".
    return typeof amount === 'number' && Number.isFinite(amount)
        ? formatEuro(amount)
        : '—';
}

/**
 * Product `price` is stored in hundredths of the row's own unit — cents for a
 * fixed discount, hundredths of a percent for a percentage one — so the type
 * decides the formatter. `formatPercent` reads the stored hundredths itself;
 * `formatEuro` works in euros and therefore gets the explicit division.
 */
function formatProductValue(price: number, type: Product['type']): string {
    return type === 'discount_percent'
        ? formatPercent(price)
        : formatEuro(price / 100);
}

/**
 * RE-15: the editor model keeps the value in major units (euros for a fixed
 * discount, percent points for a percentage one), but the input is German
 * decimal text. The text is parsed to whole hundredths first
 * (`1.234,56` → 123456 → 1234.56 major units for the wire serializer, which
 * converts back to whole cents/hundredths); invalid or negative text shows
 * the given German error and is never propagated. The raw draft is kept
 * while typing and formatted canonically on blur.
 */
function GermanValueInput({
    value,
    unit,
    onCommit,
    ariaLabel,
    errorId,
    testId,
}: {
    value: number;
    unit: '€' | '%';
    onCommit: (majorUnits: number) => void;
    ariaLabel: string;
    errorId: string;
    testId: string;
}) {
    const [draft, setDraft] = useState<string | null>(null);
    const shown = draft ?? (Number.isFinite(value) ? formatGermanEuroInput(Math.round(value * 100)) : '');
    const hundredths = shown.trim() === '' ? null : parseGermanEuroCents(shown);
    const invalid = shown.trim() !== '' && (hundredths === null || hundredths < 0);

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
                    className="input input-sm input-bordered join-item w-full font-mono text-right bg-base-100"
                />
                <span className="join-badge">{unit}</span>
            </div>
            {invalid && (
                <span id={errorId} className="text-sm text-error-strong" role="alert">
                    {unit === '%'
                        ? <Trans>Bitte einen Prozentsatz in deutscher Schreibweise angeben, z. B. 12,50.</Trans>
                        : <Trans>Bitte einen Betrag in Euro angeben, z. B. 1.234,56.</Trans>}
                </span>
            )}
        </>
    );
}

export default function InvoiceDiscountsSection({
    discounts,
    subtotal,
    onDiscountChange,
    onAddDiscount,
    onRemoveDiscount,
    onMoveDiscountUp,
    onMoveDiscountDown
}: InvoiceDiscountsSectionProps) {
    const orderedDiscountAmounts = getOrderedDiscountAmounts(subtotal, discounts);

    return (
        <div className="mt-6 border-t border-base-300 pt-6">
            <div className="flex justify-between items-center border-b border-base-300 pb-2 mb-4">
                <h2 className="font-bold text-xl text-primary"><Trans>Rabatte & Abzüge</Trans></h2>
                <button
                    type="button"
                    onClick={onAddDiscount}
                    className="btn btn-sm btn-outline btn-primary"
                >
                    + <Trans>Rabatt hinzufügen</Trans>
                </button>
            </div>

            <div className="space-y-4">
                {discounts.map((discount, idx) => {
                    const position = idx + 1;
                    const description = discount.description;
                    const moveUpLabel = t`Rabatt ${position} nach oben verschieben`;
                    const moveDownLabel = t`Rabatt ${position} nach unten verschieben`;
                    const deleteLabel = description.trim() !== ''
                        ? t`Rabatt ${position} „${description}“ löschen`
                        : t`Rabatt ${position} löschen`;
                    const valueLabel = t`Wert für Rabatt ${position}`;
                    return (
                    <div
                        key={idx}
                        className="flex flex-col xl:flex-row flex-wrap gap-3 items-start p-3 bg-base-200 rounded-box border border-base-300"
                    >
                        <div className="flex flex-col gap-1 self-center shrink-0 mr-2">
                            <button
                                type="button"
                                onClick={() => onMoveDiscountUp?.(idx)}
                                disabled={idx === 0 || !onMoveDiscountUp}
                                aria-label={moveUpLabel}
                                className="btn btn-xs btn-ghost btn-square min-h-11 min-w-11 md:min-h-0 md:min-w-0"
                            >
                                <span className="iconify mdi--arrow-up text-lg opacity-50"></span>
                            </button>
                            <button
                                type="button"
                                onClick={() => onMoveDiscountDown?.(idx)}
                                disabled={idx === discounts.length - 1 || !onMoveDiscountDown}
                                aria-label={moveDownLabel}
                                className="btn btn-xs btn-ghost btn-square min-h-11 min-w-11 md:min-h-0 md:min-w-0"
                            >
                                <span className="iconify mdi--arrow-down text-lg opacity-50"></span>
                            </button>
                        </div>
                        <div className="form-control w-full xl:w-1/4 shrink-0">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold"><Trans>Art</Trans></span>
                            </label>
                            <select
                                value={discount.type}
                                onChange={(e) => onDiscountChange(idx, 'type', e.target.value)}
                                className="select select-sm select-bordered w-full bg-base-100"
                            >
                                <option value="discount_fixed"><Trans>Fixer Betrag (€)</Trans></option>
                                <option value="discount_percent"><Trans>Prozentual (%)</Trans></option>
                            </select>
                        </div>

                        <div className="form-control flex-3 min-w-50 w-full">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold"><Trans>Titel / Beschreibung</Trans></span>
                            </label>
                            <AutocompleteInput<Product>
                                value={discount.description}
                                onChange={(val) => onDiscountChange(idx, 'description', val)}
                                endpoint="/api/management/products?type=discount_fixed,discount_percent&q="
                                mapResponse={(data) => data.map(p => ({
                                    id: p.id,
                                    title: p.name,
                                    subtitle: formatProductValue(p.price, p.type),
                                    raw: p
                                }))}
                                onSelect={(p) => {
                                    onDiscountChange(idx, 'type', p.type || 'discount_fixed');
                                    onDiscountChange(idx, 'description', p.name);
                                    onDiscountChange(idx, 'notes', p.description || '');
                                    onDiscountChange(idx, 'price', p.price / 100);
                                }}
                                placeholder={t`z.B. Stammkundenrabatt`}
                                className="input input-sm input-bordered w-full bg-base-100"
                            />
                        </div>

                        <div className="form-control w-full xl:w-32 shrink-0">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold"><Trans>Wert</Trans></span>
                            </label>
                            <GermanValueInput
                                value={discount.price}
                                unit={discount.type === 'discount_percent' ? '%' : '€'}
                                onCommit={(majorUnits) => onDiscountChange(idx, 'price', majorUnits)}
                                ariaLabel={valueLabel}
                                errorId={`invoice-discount-value-${idx}-error`}
                                testId={`invoice-discount-value-${idx}`}
                            />
                        </div>

                        <div className="form-control w-full xl:w-28 shrink-0">
                            <label className="label py-1">
                                <span className="label-text text-sm font-bold"><Trans>Gesamt</Trans></span>
                            </label>
                            <div className="text-right font-mono font-bold mt-1 text-base-content">
                                {formatDiscountAmount(orderedDiscountAmounts?.[idx])}
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={() => onRemoveDiscount(idx)}
                            aria-label={deleteLabel}
                            className="btn btn-sm btn-ghost text-error shrink-0 mt-7 ml-auto min-h-11 md:min-h-0"
                        >
                            <span className="iconify mdi--trash-can text-lg"></span>
                        </button>
                    </div>
                    );
                })}

                {discounts.length === 0 && (
                    <p className="text-sm opacity-50 italic px-2"><Trans>Keine Rabatte angewendet.</Trans></p>
                )}
            </div>
        </div>
    );
}
