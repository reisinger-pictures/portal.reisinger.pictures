import { expect } from 'vitest';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/vitest';
import type { InvoiceItem } from '../../api';
import type { ContractWireItem, ContractWireLine } from '../contractPricing';
import {
    calculateEditorManualInvoiceSubtotal,
    calculateEditorSubtotal,
    calculateWireLineTotal,
    fixedPointToMajorUnits,
} from '../contractPricing';

// Oracles are the plain specification on the generated inputs, computed with
// BigInt: items contribute price*qty, a percent discount is
// round-half-up(running*rate/10000), a fixed discount subtracts, and the final
// total is clamped at zero. The implementation's internal decomposition is
// deliberately not mirrored here.

const roundHalfUpDiv = (product: bigint, scale: bigint): bigint => {
    const quotient = product / scale;
    const remainder = product % scale;
    return remainder * 2n >= scale ? quotient + 1n : quotient;
};

const PERCENT_SCALE = 10000n;
const MANUAL_SCALE = 100n;

const smallPriceGen = gen.int({ min: 0, max: 10000 });
const largePriceGen = gen.int({ min: 0, max: 1_000_000_000_000 });
const priceGen = gen.oneOf(smallPriceGen, largePriceGen);
const qtyGen = gen.int({ min: 1, max: 5 });
const rateGen = gen.int({ min: 0, max: 10000 });
const fixedGen = gen.oneOf(
    gen.int({ min: 0, max: 10000 }),
    gen.int({ min: 0, max: 1_000_000_000_000 }),
);

const itemPairsGen = gen.array(gen.tuple(priceGen, qtyGen), { minLength: 0, maxLength: 4 });
const nonEmptyItemPairsGen = gen.array(gen.tuple(priceGen, qtyGen), { minLength: 1, maxLength: 4 });

const toWireItems = (pairs: readonly (readonly [number, number])[]): ContractWireItem[] =>
    pairs.map(([price, qty]) => ({ type: 'item', description: 'x', notes: '', qty, price }));

const itemSum = (pairs: readonly (readonly [number, number])[]): bigint =>
    pairs.reduce((sum, [price, qty]) => sum + BigInt(price) * BigInt(qty), 0n);

propTest(
    'items-only wire total equals sum of price*qty',
    { maxRuns: 100 },
    property(itemPairsGen, (pairs) => {
        expect(calculateWireLineTotal(toWireItems(pairs))).toBe(Number(itemSum(pairs)));
    }),
);

propTest(
    'items then one percent discount equals clamp0(subtotal - roundHalfUp(subtotal*rate/10000))',
    { maxRuns: 100 },
    property(nonEmptyItemPairsGen, rateGen, (pairs, rate) => {
        const subtotal = itemSum(pairs);
        const discount = roundHalfUpDiv(subtotal * BigInt(rate), PERCENT_SCALE);
        const remaining = subtotal - discount;
        const expected = remaining < 0n ? 0n : remaining;
        const lines: ContractWireLine[] = [
            ...toWireItems(pairs),
            { type: 'discount_percent', description: 'd', notes: '', price: rate },
        ];

        expect(calculateWireLineTotal(lines)).toBe(Number(expected));
    }),
);

propTest(
    'items then one fixed discount equals max(0, subtotal - fixed)',
    { maxRuns: 100 },
    property(itemPairsGen, fixedGen, (pairs, fixed) => {
        const remaining = itemSum(pairs) - BigInt(fixed);
        const expected = remaining < 0n ? 0n : remaining;
        const lines: ContractWireLine[] = [
            ...toWireItems(pairs),
            { type: 'discount_fixed', description: 'd', notes: '', price: fixed },
        ];

        expect(calculateWireLineTotal(lines)).toBe(Number(expected));
    }),
);

propTest(
    'manual-invoice subtotal equals sum of roundHalfUp(priceCents*qtyHundredths/100)',
    { maxRuns: 100 },
    property(
        gen.array(gen.tuple(priceGen, gen.int({ min: 1, max: 500 })), { minLength: 1, maxLength: 4 }),
        (pairs) => {
            const items: InvoiceItem[] = pairs.map(([priceCents, qtyHundredths]) => ({
                type: 'item',
                description: 'x',
                notes: '',
                qty: qtyHundredths / 100,
                price: priceCents / 100,
            }));
            const expected = pairs.reduce(
                (sum, [priceCents, qtyHundredths]) =>
                    sum + roundHalfUpDiv(BigInt(priceCents) * BigInt(qtyHundredths), MANUAL_SCALE),
                0n,
            );

            expect(calculateEditorManualInvoiceSubtotal(items)).toBe(Number(expected));
        },
    ),
);

propTest(
    'fixedPointToMajorUnits round-trips through calculateEditorSubtotal',
    { maxRuns: 100 },
    property(
        gen.oneOf(
            gen.int({ min: 0, max: 1_000_000_000 }),
            gen.int({ min: 0, max: 10_000_000_000_000 }),
        ),
        (cents) => {
            const major = fixedPointToMajorUnits(cents);
            const item: InvoiceItem = { type: 'item', description: 'x', notes: '', qty: 1, price: major };

            expect(calculateEditorSubtotal([item])).toBe(cents);
        },
    ),
);

const wireItemGen = gen
    .record({ price: priceGen, qty: qtyGen })
    .map(({ price, qty }): ContractWireItem => ({ type: 'item', description: 'x', notes: '', qty, price }));
const wireFixedGen = gen
    .record({ price: fixedGen })
    .map(({ price }): ContractWireLine => ({ type: 'discount_fixed', description: 'd', notes: '', price }));
const wirePercentGen = gen
    .record({ price: rateGen })
    .map(({ price }): ContractWireLine => ({ type: 'discount_percent', description: 'd', notes: '', price }));
const wireLineGen = gen.oneOf(wireItemGen, wireFixedGen, wirePercentGen);

propTest(
    'random wire line sequence total is between 0 and item sum inclusive',
    { maxRuns: 100 },
    property(gen.array(wireLineGen, { maxLength: 6 }), (lines) => {
        const bound = lines.reduce(
            (sum, line) => (line.type === 'item' ? sum + BigInt(line.price) * BigInt(line.qty) : sum),
            0n,
        );
        const total = calculateWireLineTotal(lines);

        expect(total).toBeGreaterThanOrEqual(0);
        expect(total).toBeLessThanOrEqual(Number(bound));
    }),
);
