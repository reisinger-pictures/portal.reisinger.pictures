import { assume, gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/vitest';
import { describe, expect } from 'vitest';
import type { EaAsset, EaPlanYear } from '../useEa';
import {
    eaLinearAnnualCents,
    eaNutzungseinlageAnnualBasisCents,
    eaNutzungseinlageConsumptionCents,
    eaOpenNutzungseinlageCents,
    eaShareCents,
} from '../eaAssetProjection';

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 1,
    name: 'Gut',
    invoice_no: 'R-1',
    supplier: 'Händler',
    purchase_date: '2026-01-15',
    cost_cents: 9990,
    useful_life_years: 3,
    business_share: 0,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    years: [],
    ...overrides,
});

const plan = (overrides: Partial<EaPlanYear> = {}): EaPlanYear => ({
    year: 2026,
    method: 'linear',
    depreciation_cents: 3330,
    book_value_cents: 6660,
    private_use_percent: 100,
    private_use_cents: 3330,
    business_use_cents: 0,
    status: 'open',
    ea_entry_id: null,
    ...overrides,
});

// Tiny branch (0..5) keeps the rounding-to-zero corners in reach; the wide
// branch covers ordinary cent amounts.
const costCentsGen = gen.oneOf(
    gen.int({min: 0, max: 5}),
    gen.int({min: 0, max: 2_000_000}),
);
const monthGen = gen.int({min: 1, max: 12});
const lifeGen = gen.int({min: 1, max: 10});
const buildingRateGen = gen.constantFrom(150, 250);

const buildingAssetGen = gen.tuple(
    costCentsGen,
    buildingRateGen,
    monthGen,
    lifeGen,
    gen.int({min: 2000, max: 2030}),
).map(([costCents, rate, month, life, year]) => asset({
    asset_kind: 'building',
    building_rate_per_10000: rate,
    purchase_date: `${year}-${String(month).padStart(2, '0')}-15`,
    cost_cents: costCents,
    useful_life_years: life,
}));

const planRowGen = gen.record({
    year: gen.int({min: 2024, max: 2032}),
    nutzungseinlage_beleg_cents: gen.option(gen.int({min: 0, max: 500_000})),
    business_use_cents: gen.int({min: 0, max: 500_000}),
    ea_entry_id: gen.option(gen.int({min: 1, max: 100_000})),
    status: gen.constantFrom('open', 'booked', 'planned'),
}).map((row) => plan({
    year: row.year,
    nutzungseinlage_beleg_cents: row.nutzungseinlage_beleg_cents,
    business_use_cents: row.business_use_cents,
    ea_entry_id: row.ea_entry_id,
    status: row.status,
}));

const purchaseYearOf = (a: EaAsset): number => Number(a.purchase_date.slice(0, 4));

describe('eaAssetProjection Tear properties', () => {
    propTest(
        'building basis telescopes to cost minus the 1-cent memory value',
        property(buildingAssetGen, (a) => {
            const purchaseYear = purchaseYearOf(a);
            let sum = 0;
            let seenNull = false;
            for (let year = purchaseYear; year <= purchaseYear + 80; year++) {
                const basis = eaNutzungseinlageAnnualBasisCents(a, year);
                if (seenNull) {
                    expect(basis).toBeNull();
                } else if (basis === null) {
                    seenNull = true;
                } else {
                    sum += basis;
                }
            }
            // cost 0 takes the early null branch (sum 0); cost >= 1 ends at
            // the 1-cent memory value via the final-year residual, even when
            // the full rate rounds to 0 for tiny costs (PHP buildingPlan()).
            expect(sum).toBe(Math.max(a.cost_cents - 1, 0));
        }),
    );

    propTest(
        'building basis is non-negative and null from the first null year onwards',
        property(buildingAssetGen, (a) => {
            const purchaseYear = purchaseYearOf(a);
            expect(eaNutzungseinlageAnnualBasisCents(a, purchaseYear - 1)).toBeNull();
            let seenNull = false;
            for (let year = purchaseYear; year <= purchaseYear + 80; year++) {
                const basis = eaNutzungseinlageAnnualBasisCents(a, year);
                if (basis === null) {
                    seenNull = true;
                } else {
                    expect(seenNull).toBe(false);
                    expect(basis).toBeGreaterThanOrEqual(0);
                    expect(Number.isInteger(basis)).toBe(true);
                }
            }
        }),
    );

    propTest(
        'linear first year from month 7 is the half-up half of the full annual rate',
        property(
            costCentsGen,
            lifeGen,
            gen.int({min: 1, max: 6}),
            gen.int({min: 7, max: 12}),
            (costCents, life, lowMonth, highMonth) => {
                const fullAt7 = eaLinearAnnualCents(costCents, life, false, 7);
                // Round-half-up(a / 2) for a >= 0 in integer math.
                expect(eaLinearAnnualCents(costCents, life, true, 7))
                    .toBe(Math.floor((fullAt7 + 1) / 2));
                expect(eaLinearAnnualCents(costCents, life, true, lowMonth))
                    .toBe(eaLinearAnnualCents(costCents, life, false, lowMonth));
                expect(eaLinearAnnualCents(costCents, life, false, highMonth))
                    .toBe(eaLinearAnnualCents(costCents, life, false, lowMonth));
            },
        ),
    );

    propTest(
        'share is exact at 100 percent, zero at 0 percent, bounded and monotone in percent',
        property(
            costCentsGen,
            gen.int({min: 0, max: 100}),
            gen.int({min: 0, max: 100}),
            (costCents, p1, p2) => {
                assume(p1 <= p2);
                expect(eaShareCents(costCents, 100)).toBe(costCents);
                expect(eaShareCents(costCents, 0)).toBe(0);
                const s1 = eaShareCents(costCents, p1);
                const s2 = eaShareCents(costCents, p2);
                expect(s1).toBeGreaterThanOrEqual(0);
                expect(s1).toBeLessThanOrEqual(costCents);
                expect(s2).toBeGreaterThanOrEqual(0);
                expect(s2).toBeLessThanOrEqual(costCents);
                expect(s2).toBeGreaterThanOrEqual(s1);
            },
        ),
    );

    // F7: PHP `Share::apply` rounds half-away-from-zero, so the share is an
    // odd function of the amount for every percent in 0–100.
    propTest(
        'share mirrors for negative amounts (half-away-from-zero, F7)',
        property(
            costCentsGen,
            gen.int({min: 0, max: 100}),
            (costCents, percent) => {
                const positive = eaShareCents(costCents, percent);
                expect(eaShareCents(-costCents, percent)).toBe(positive === 0 ? 0 : -positive);
            },
        ),
    );

    propTest(
        'open Nutzungseinlage stays within [0, cost] and never grows with the through year',
        property(
            costCentsGen,
            gen.array(planRowGen, {minLength: 0, maxLength: 6}),
            gen.int({min: 2023, max: 2032}),
            gen.int({min: 2023, max: 2032}),
            (costCents, years, through1, through2) => {
                assume(through1 <= through2);
                const a = asset({cost_cents: costCents, years});
                const open1 = eaOpenNutzungseinlageCents(a, through1);
                const open2 = eaOpenNutzungseinlageCents(a, through2);
                expect(open1).toBeGreaterThanOrEqual(0);
                expect(open1).toBeLessThanOrEqual(costCents);
                expect(open2).toBeGreaterThanOrEqual(0);
                expect(open2).toBeLessThanOrEqual(costCents);
                expect(open2).toBeLessThanOrEqual(open1);
                expect(eaNutzungseinlageConsumptionCents(years, through2))
                    .toBeGreaterThanOrEqual(eaNutzungseinlageConsumptionCents(years, through1));
            },
        ),
    );
});
