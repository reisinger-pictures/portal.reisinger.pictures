import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {describe, expect} from 'vitest';
import type {VolumeTierConfig} from '../CartContext';
import {
    calculateVolumeTier,
    calculateVolumeTotal,
    DEFAULT_PRESET_KEY,
    parseVolumePricing,
    presetKeyFromId,
    tiersFromApi,
    type VolumePricingConfig,
    type VolumePricingTierPayload,
} from '../useVolumeLicensing';

// PHP mirror verified before pinning the clamp expectation:
// backend/app/Pricing/VolumeLicensingStrategy.php effectivePriceCents()
// (lines 248-260) returns `max(0, min($basePrice, $qualifyingPrice))`, where
// basePriceCents() (lines 241-244) is the first tier's price. CheckoutService
// constructs that strategy at backend/app/Services/CheckoutService.php:802.
// This mirrors useVolumeLicensing.ts lines 134-137. Tier selection also
// mirrors: PHP lines 230-236 use `$count >= $tier->min_quantity` like JS line 126.
//
// Parse ambiguity note (lines 200-257): the task shorthand "malformed inputs
// collapse preset_id and tiers to null" is NOT what code+docs promise for a
// single malformed member. Docs (lines 237-240) say a malformed *member* is
// dropped to its safe default; code (line 243) returns null for the whole
// payload only for a non-record, and lines 244-255 null only the tiers member
// when it is not a non-empty array. So properties below assert per-member
// collapse (other valid members preserved), which is what code and docs agree
// on, instead of a blanket both-null for a single bad member.

const tierRowsGen = gen.array(
    gen.tuple(gen.int({min: 1, max: 15}), gen.int({min: 0, max: 5000})),
    {minLength: 1, maxLength: 4},
);

const configGen = tierRowsGen.map((rows): VolumePricingConfig => {
    let cumulative = 0;
    const tiers: VolumeTierConfig[] = rows.map(([increment, priceCents], index) => {
        if (index > 0) cumulative += increment;
        return {minQuantity: cumulative, priceCents};
    });
    return {tiers};
});

// Dependent count: either a plain 0..60 count or an exact tier boundary
// (a generated tier index mapped to that tier's minQuantity).
const configAndCountGen = configGen.flatMap(config => gen.oneOf(
    gen.int({min: 0, max: 60}),
    gen.int({min: 0, max: config.tiers.length - 1})
        .map(tierIndex => config.tiers[tierIndex]?.minQuantity ?? 0),
).map(count => ({config, count})));

const expectedTierIndex = (config: VolumePricingConfig, count: number): number => {
    let expected = 0;
    config.tiers.forEach((tier, index) => {
        if (count >= tier.minQuantity) expected = index;
    });
    return expected;
};

const apiTiersGen = gen.array(
    gen.tuple(gen.int({min: 0, max: 60}), gen.int({min: 0, max: 5000})),
    {minLength: 1, maxLength: 5},
).map((rows): VolumePricingTierPayload[] =>
    rows.map(([min_quantity, price_cents]) => ({min_quantity, price_cents})));

const validPayloadGen = gen.tuple(
    gen.int({min: 1, max: 1_000_000}),
    gen.int({min: 1, max: 9999}),
    tierRowsGen,
).map(([preset_id, nameSuffix, rows]): {
    preset_id: number;
    preset_name: string;
    tiers: VolumePricingTierPayload[];
} => {
    let cumulative = 0;
    const tiers = rows.map(([increment, price_cents], index) => {
        if (index > 0) cumulative += increment;
        return {min_quantity: cumulative, price_cents};
    });
    return {preset_id, preset_name: `Preset ${nameSuffix}`, tiers};
});

describe('volume tier Tear properties', () => {
    propTest(
        'calculateVolumeTier tierIndex equals index of last tier with minQuantity <= count',
        property(configAndCountGen, ({config, count}) => {
            const result = calculateVolumeTier(count, config);
            expect(result.tierIndex).toBe(expectedTierIndex(config, count));
        }),
    );

    propTest(
        'calculateVolumeTier priceCents is at least 0 and at most the first-tier price clamped base',
        property(configAndCountGen, ({config, count}) => {
            const result = calculateVolumeTier(count, config);
            const basePriceCents = config.tiers[0]?.priceCents ?? 0;
            const qualifyingIndex = expectedTierIndex(config, count);
            const qualifyingPriceCents = config.tiers[qualifyingIndex]?.priceCents ?? 0;

            expect(result.priceCents).toBeGreaterThanOrEqual(0);
            expect(result.priceCents).toBeLessThanOrEqual(basePriceCents);
            expect(result.priceCents).toBe(Math.max(0, Math.min(basePriceCents, qualifyingPriceCents)));
        }),
    );

    propTest(
        'calculateVolumeTotal equals non-quote count times the clamped tier price',
        property(
            configGen,
            gen.array(gen.bool(), {minLength: 0, maxLength: 30})
                .map(flags => flags.map(isQuote => ({isQuote}))),
            (config, items) => {
                const nonQuoteCount = items.filter(item => !item.isQuote).length;
                const firstTierPrice = config.tiers[0]?.priceCents ?? 0;
                const qualifyingPrice = config.tiers[expectedTierIndex(config, nonQuoteCount)]?.priceCents ?? 0;
                const expectedTierPrice = Math.max(0, Math.min(firstTierPrice, qualifyingPrice));
                expect(calculateVolumeTotal(items, config)).toBe(nonQuoteCount * expectedTierPrice);
            },
        ),
    );

    propTest(
        'tiersFromApi returns tiers sorted ascending by minQuantity with length preserved and prices at least 0',
        property(apiTiersGen, (payloadTiers) => {
            const result = tiersFromApi(payloadTiers);

            expect(result).toHaveLength(payloadTiers.length);
            expect(result.map(tier => tier.minQuantity))
                .toEqual(payloadTiers.map(tier => tier.min_quantity).slice().sort((a, b) => a - b));
            result.forEach((tier, index) => {
                expect(tier.priceCents).toBeGreaterThanOrEqual(0);
                if (index > 0) {
                    expect(tier.minQuantity)
                        .toBeGreaterThanOrEqual(result[index - 1]?.minQuantity ?? 0);
                }
            });
        }),
    );

    propTest(
        'parseVolumePricing round-trips a valid payload preset_id preset_name and tiers',
        property(validPayloadGen, (payload) => {
            expect(parseVolumePricing(payload)).toEqual(payload);
        }),
    );

    propTest(
        'parseVolumePricing collapses malformed preset_id to null while keeping valid preset_name and tiers',
        property(
            gen.tuple(gen.constantFrom('abc', -1, 1.5, null), validPayloadGen),
            ([preset_id, valid]) => {
                const result = parseVolumePricing({
                    preset_id,
                    preset_name: valid.preset_name,
                    tiers: valid.tiers,
                });
                expect(result?.preset_id).toBeNull();
                expect(result?.preset_name).toBe(valid.preset_name);
                expect(result?.tiers).toEqual(valid.tiers);
            },
        ),
    );

    propTest(
        'parseVolumePricing collapses non-array tiers to null while keeping valid preset_id and preset_name',
        property(
            gen.tuple(gen.constantFrom('not-an-array', 42, null, true), validPayloadGen),
            ([tiers, valid]) => {
                const result = parseVolumePricing({
                    preset_id: valid.preset_id,
                    preset_name: valid.preset_name,
                    tiers,
                });
                expect(result?.tiers).toBeNull();
                expect(result?.preset_id).toBe(valid.preset_id);
                expect(result?.preset_name).toBe(valid.preset_name);
            },
        ),
    );

    propTest(
        'parseVolumePricing returns null for non-record inputs',
        property(gen.constantFrom(null, 42, 'abc', true, []), (value) => {
            expect(parseVolumePricing(value)).toBeNull();
        }),
    );

    propTest(
        'parseVolumePricing tolerates a numeric-string preset_id as a positive integer',
        property(gen.int({min: 1, max: 100_000}), (presetId) => {
            const result = parseVolumePricing({
                preset_id: String(presetId),
                preset_name: 'Preset',
                tiers: [{min_quantity: 0, price_cents: 1234}],
            });
            expect(result?.preset_id).toBe(presetId);
        }),
    );

    propTest(
        'presetKeyFromId returns decimal string for positive ids and default sentinel for null or undefined',
        property(gen.int({min: 1, max: 1_000_000}), (presetId) => {
            expect(presetKeyFromId(presetId)).toBe(String(presetId));
            expect(presetKeyFromId(null)).toBe(DEFAULT_PRESET_KEY);
            expect(presetKeyFromId(undefined)).toBe(DEFAULT_PRESET_KEY);
        }),
    );
});
