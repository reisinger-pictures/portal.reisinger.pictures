import { describe, expect, it } from 'vitest';
import type { EaAsset, EaPlanYear } from '../useEa';
import {
    eaCategorySuggestionKey,
    eaLinearAnnualCents,
    eaNutzungseinlageAnnualBasisCents,
    eaOpenNutzungseinlageCents,
    eaPlanRowBooked,
    eaProjectionKey,
    eaShareCents,
    type EaDepreciationDraft,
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

describe('eaAssetProjection keys (#468)', () => {
    const draft: EaDepreciationDraft = {
        name: 'Laptop',
        costCents: 200000,
        usefulLifeYears: 10,
        acquisitionMonth: 1,
        businessShare: 100,
        degressiveRateBasisPoints: 3000,
    };

    it('excludes the name from the projection key so typing cannot refetch the amounts', () => {
        expect(eaProjectionKey(draft)).toBe(eaProjectionKey({...draft, name: 'Ganz anderer Name'}));
        expect(eaProjectionKey(draft)).not.toBe(eaProjectionKey({...draft, costCents: 200001}));
        expect(eaProjectionKey(draft)).not.toBe(eaProjectionKey({...draft, degressiveRateBasisPoints: 1200}));
    });

    it('keeps the category suggestion name-sensitive under its own key', () => {
        expect(eaCategorySuggestionKey(draft)).not.toBe(eaCategorySuggestionKey({...draft, name: 'Kamera'}));
        expect(eaCategorySuggestionKey(draft)).toContain(eaProjectionKey(draft));
    });
});

describe('eaAssetProjection NE display helpers (#464)', () => {
    it('rounds annual and share amounts to whole cents without floats', () => {
        expect(eaLinearAnnualCents(9990, 3, false, 1)).toBe(3330);
        expect(eaLinearAnnualCents(100000, 5, true, 7)).toBe(10000);
        expect(eaLinearAnnualCents(100000, 5, false, 7)).toBe(20000);
        expect(eaShareCents(3330, 0)).toBe(0);
        expect(eaShareCents(64782, 50)).toBe(32391);
        expect(eaShareCents(101, 50)).toBe(51);
        // F7: half-away-from-zero also for negative amounts, mirroring PHP
        // `Share::apply` (probe (-101, 50) = -51). A percent outside 0–100
        // throws in PHP; the display helper fails safe with 0.
        expect(eaShareCents(-101, 50)).toBe(-51);
        expect(eaShareCents(-100, 50)).toBe(-50);
        expect(eaShareCents(-1, 50)).toBe(-1);
        expect(eaShareCents(-3, 10)).toBe(0);
        expect(eaShareCents(101, 150)).toBe(0);
        expect(eaShareCents(101, -5)).toBe(0);
    });

    it('returns the selected-year basis and halves only the acquisition year', () => {
        const july = asset({purchase_date: '2026-07-15', cost_cents: 100000, useful_life_years: 5});
        expect(eaNutzungseinlageAnnualBasisCents(july, 2026)).toBe(10000);
        expect(eaNutzungseinlageAnnualBasisCents(july, 2027)).toBe(20000);
        expect(eaNutzungseinlageAnnualBasisCents(july, 2025)).toBeNull();
        expect(eaNutzungseinlageAnnualBasisCents(asset({asset_kind: 'land', useful_life_years: null}), 2026)).toBeNull();
    });

    it('returns the building residual in the stub/final year, not the full rate (#464 redo)', () => {
        const julyBuilding = asset({
            asset_kind: 'building',
            building_rate_per_10000: 250,
            purchase_date: '2026-07-15',
            cost_cents: 1000000,
            useful_life_years: 40,
        });
        expect(eaNutzungseinlageAnnualBasisCents(julyBuilding, 2026)).toBe(12500);
        expect(eaNutzungseinlageAnnualBasisCents(julyBuilding, 2027)).toBe(25000);
        // Stub year 41 (2066): residual to the 1-cent memory value.
        expect(eaNutzungseinlageAnnualBasisCents(julyBuilding, 2066)).toBe(12499);
        expect(eaNutzungseinlageAnnualBasisCents(julyBuilding, 2067)).toBeNull();

        const januaryBuilding = asset({
            asset_kind: 'building',
            building_rate_per_10000: 250,
            purchase_date: '2026-01-15',
            cost_cents: 1000000,
            useful_life_years: 40,
        });
        expect(eaNutzungseinlageAnnualBasisCents(januaryBuilding, 2065)).toBe(24999);
    });

    it('stops the movable NE basis after the consumption plan ends, with the capped final year', () => {
        const july = asset({
            purchase_date: '2026-07-15',
            cost_cents: 100000,
            useful_life_years: 5,
            business_share: 50,
        });
        expect(eaNutzungseinlageAnnualBasisCents(july, 2026)).toBe(10000);
        expect(eaNutzungseinlageAnnualBasisCents(july, 2027)).toBe(20000);
        expect(eaNutzungseinlageAnnualBasisCents(july, 2035)).toBe(20000);
        // Final plan year: the beleg is capped at the remaining 5000 ct, so
        // the theoretical depreciation is the smallest amount yielding it.
        expect(eaNutzungseinlageAnnualBasisCents(july, 2036)).toBe(9999);
        expect(eaNutzungseinlageAnnualBasisCents(july, 2037)).toBeNull();

        const january = asset({
            purchase_date: '2026-01-15',
            cost_cents: 100000,
            useful_life_years: 5,
            business_share: 50,
        });
        expect(eaNutzungseinlageAnnualBasisCents(january, 2035)).toBe(20000);
        expect(eaNutzungseinlageAnnualBasisCents(january, 2036)).toBeNull();

        const grouped = asset({
            purchase_date: '2026-07-15',
            cost_cents: 100000,
            useful_life_years: 5,
            business_share: 100,
            effective_business_share: 50,
        });
        expect(eaNutzungseinlageAnnualBasisCents(grouped, 2036)).toBe(9999);
        expect(eaNutzungseinlageAnnualBasisCents(grouped, 2037)).toBeNull();
    });

    it('returns the halved basis for a movable year whose beleg rounds to zero (F5)', () => {
        const tiny = asset({
            purchase_date: '2026-07-15',
            cost_cents: 1000,
            useful_life_years: 99,
            business_share: 5,
        });
        // Backend emits the acquisition-year row with a 0-ct beleg; the basis
        // is the halved annual rate (5 ct), the following year stays 10 ct.
        expect(eaNutzungseinlageAnnualBasisCents(tiny, 2026)).toBe(5);
        expect(eaNutzungseinlageAnnualBasisCents(tiny, 2027)).toBe(10);

        // F5 vector (6,3,Jul,25): years 1..7, belege [0,1,1,1,1,1,1].
        const six = asset({
            purchase_date: '2026-07-15',
            cost_cents: 6,
            useful_life_years: 3,
            business_share: 25,
        });
        expect(eaNutzungseinlageAnnualBasisCents(six, 2026)).toBe(1);
        expect(eaNutzungseinlageAnnualBasisCents(six, 2027)).toBe(2);
        expect(eaNutzungseinlageAnnualBasisCents(six, 2032)).toBe(2);
        expect(eaNutzungseinlageAnnualBasisCents(six, 2033)).toBeNull();
    });

    it('counts booked belege through the selected year only (#464 redo HIGH2)', () => {
        // Creation-style fixture: beleg amounts on ALL planned rows, only the
        // first booked. A newly created fully planned asset is fully open.
        const creationStyle = asset({
            cost_cents: 100000,
            years: [2026, 2027, 2028, 2029, 2030].map((year) => plan({
                year,
                depreciation_cents: 20000,
                nutzungseinlage_beleg_cents: 20000,
                ea_entry_id: year === 2026 ? 1 : null,
            })),
        });
        expect(eaOpenNutzungseinlageCents(creationStyle, 2026)).toBe(80000);
        expect(eaOpenNutzungseinlageCents(creationStyle, 2025)).toBe(100000);

        const fullyPlanned = asset({
            cost_cents: 240000,
            years: Array.from({length: 10}, (_, index) => plan({
                year: 2026 + index,
                nutzungseinlage_beleg_cents: 24000,
            })),
        });
        expect(eaOpenNutzungseinlageCents(fullyPlanned, 2026)).toBe(240000);

        // #464 redo LOW: booked_at alone does NOT count — PHP parity is
        // ea_entry_id present OR status === 'booked' only.
        const bookedAtOnly = asset({
            cost_cents: 100000,
            years: [
                plan({year: 2026, nutzungseinlage_beleg_cents: 10000, booked_at: '2026-12-31T10:00:00+01:00'}),
                plan({year: 2027, nutzungseinlage_beleg_cents: 10000, status: 'booked'}),
                plan({year: 2028, nutzungseinlage_beleg_cents: 10000}),
            ],
        });
        expect(eaPlanRowBooked(bookedAtOnly.years[0])).toBe(false);
        expect(eaPlanRowBooked(bookedAtOnly.years[1])).toBe(true);
        expect(eaOpenNutzungseinlageCents(bookedAtOnly, 2027)).toBe(90000);
        expect(eaOpenNutzungseinlageCents(bookedAtOnly, 2026)).toBe(100000);
    });

    it('pins the R1 and LP-E6NH owner vectors through booked consumption (#464)', () => {
        const r1 = asset({
            cost_cents: 749900,
            useful_life_years: 5,
            business_share: 40,
            years: [
                plan({
                    year: 2026,
                    depreciation_cents: 149980,
                    business_use_cents: 59992,
                    nutzungseinlage_beleg_cents: 59992,
                    ea_entry_id: 9,
                }),
                // Future planned rows must not consume the 2026 view.
                plan({year: 2027, depreciation_cents: 149980, nutzungseinlage_beleg_cents: 59992}),
            ],
        });
        expect(eaOpenNutzungseinlageCents(r1, 2026)).toBe(689908);

        const lpE6nh = asset({
            cost_cents: 9990,
            useful_life_years: 3,
            years: [
                plan({year: 2023, depreciation_cents: 3330, business_use_cents: 0, nutzungseinlage_beleg_cents: null}),
                plan({year: 2024, depreciation_cents: 3330, business_use_cents: 0, nutzungseinlage_beleg_cents: null}),
                plan({year: 2025, depreciation_cents: 3329, business_use_cents: 0, nutzungseinlage_beleg_cents: null}),
            ],
        });
        expect(eaOpenNutzungseinlageCents(lpE6nh, 2026)).toBe(9990);
    });
});
