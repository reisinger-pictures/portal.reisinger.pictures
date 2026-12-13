import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/vitest';
import { describe, expect } from 'vitest';
import {
    formatEuro,
    formatEuroDecimal,
    formatEuroInputValue,
    formatEuroWhole,
    formatPercent,
} from '../formatCurrency';
import { formatGermanEuroInput, parseGermanEuroCents } from '../eaPaymentBalancesApi';

const NBSP = '\u00A0';

/**
 * Parses a `formatPercent` result back to basis points with plain string
 * arithmetic: drop the NBSP + `%` unit and the grouping dots, then join the
 * whole digits and the two fraction digits. No float division anywhere, so
 * the reconstruction stays exact up to `Number.MAX_SAFE_INTEGER`.
 */
function parseFormattedPercent(formatted: string): number {
    const withoutUnit = formatted.replace(`${NBSP}%`, '');
    const negative = withoutUnit.startsWith('-');
    const unsigned = negative ? withoutUnit.slice(1) : withoutUnit;
    const commaIndex = unsigned.indexOf(',');
    const wholePart = commaIndex === -1 ? unsigned : unsigned.slice(0, commaIndex);
    const fractionPart = commaIndex === -1 ? '' : unsigned.slice(commaIndex + 1);
    const wholeDigits = wholePart.replaceAll('.', '');
    const fractionDigits = fractionPart.padEnd(2, '0');
    const magnitude = Number(BigInt(`${wholeDigits}${fractionDigits}`));
    return negative ? -magnitude : magnitude;
}

// Small branch keeps cent/thousand boundaries in reach; the wide branch
// covers magnitudes up to ~10^15 cents, still well inside the safe range.
const centsGen = gen.oneOf(
    gen.int({ min: 0, max: 200_000 }),
    gen.int({ min: -200_000, max: 200_000 }),
    gen.int({ min: -1_000_000_000_000_000, max: 1_000_000_000_000_000 }),
    gen.constantFrom(0, 1, -1, 99, -99, 100, -100, 101, -101, 999, -999),
);

const nonNegativeCentsUpToTrillionGen = gen.oneOf(
    gen.int({ min: 0, max: 200_000 }),
    gen.int({ min: 0, max: 1_000_000_000_000 }),
);

const signedCentsUpToTrillionGen = gen.oneOf(
    gen.int({ min: -200_000, max: 200_000 }),
    gen.int({ min: -1_000_000_000_000, max: 1_000_000_000_000 }),
);

const basisPointsNearSafeIntegerGen = gen.oneOf(
    gen.constantFrom(
        Number.MAX_SAFE_INTEGER,
        -Number.MAX_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER - 1,
        -(Number.MAX_SAFE_INTEGER - 1),
        Number.MAX_SAFE_INTEGER - 99,
        -(Number.MAX_SAFE_INTEGER - 99),
    ),
    gen.int({ min: 0, max: 1000 }).map((offset) => Number.MAX_SAFE_INTEGER - offset),
    gen.int({ min: 0, max: 1000 }).map((offset) => -(Number.MAX_SAFE_INTEGER - offset)),
);

const basisPointsGen = gen.oneOf(
    gen.int({ min: -10_000, max: 10_000 }),
    gen.int({ min: -1_000_000, max: 1_000_000 }),
    basisPointsNearSafeIntegerGen,
);

describe('German money text Tear properties', () => {
    propTest(
        'parseGermanEuroCents(formatGermanEuroInput(cents)) round-trips safe-integer cents',
        property(centsGen, (cents) => {
            expect(parseGermanEuroCents(formatGermanEuroInput(cents))).toBe(cents);
        }),
    );

    propTest(
        'parseGermanEuroCents(formatEuro(cents / 100)) round-trips cents in 0..10^12',
        property(nonNegativeCentsUpToTrillionGen, (cents) => {
            expect(parseGermanEuroCents(formatEuro(cents / 100))).toBe(cents);
        }),
    );

    propTest(
        'parseGermanEuroCents(formatEuroDecimal(cents / 100)) round-trips signed cents up to 10^12',
        property(signedCentsUpToTrillionGen, (cents) => {
            expect(parseGermanEuroCents(formatEuroDecimal(cents / 100))).toBe(cents);
        }),
    );

    propTest(
        'parseGermanEuroCents(formatEuroWhole(euros)) round-trips whole euros as euros * 100 cents',
        property(gen.int({ min: -1_000_000_000, max: 1_000_000_000 }), (euros) => {
            expect(parseGermanEuroCents(formatEuroWhole(euros))).toBe(euros * 100);
        }),
    );

    propTest(
        'formatEuroInputValue(cents / 100) parses back to the same cents for small cents',
        property(gen.int({ min: -200_000, max: 200_000 }), (cents) => {
            const parsedCents = Math.round(Number.parseFloat(formatEuroInputValue(cents / 100)) * 100);
            expect(parsedCents).toBe(cents);
        }),
    );

    propTest(
        'formatPercent basis points round-trip through string parsing',
        property(basisPointsGen, (basisPoints) => {
            expect(parseFormattedPercent(formatPercent(basisPoints))).toBe(basisPoints);
        }),
    );

    propTest(
        'formatGermanEuroInput returns empty string for non-safe-integer cents',
        property(
            gen.constantFrom(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1.5),
            (cents) => {
                expect(formatGermanEuroInput(cents)).toBe('');
            },
        ),
    );

    propTest(
        'parseGermanEuroCents rejects malformed German euro strings',
        property(
            gen.constantFrom(
                'abc',
                '1,234.56',
                '1.234,567',
                '12.34,56',
                '--1,00',
                '€1,00',
                '1,00 € €',
                '1,234',
            ),
            (raw) => {
                expect(parseGermanEuroCents(raw)).toBeNull();
            },
        ),
    );
});
