import { describe, expect, it } from 'vitest';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/vitest';
import type { EaAsset, EaAssetKind } from '../useEa';
import { gwgEligible } from '../eaAssetGwg';

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 1,
    name: 'Gut',
    invoice_no: 'R-1',
    supplier: 'Händler',
    purchase_date: '2026-01-15',
    cost_cents: 80000,
    useful_life_years: 3,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    years: [],
    ...overrides,
});

describe('gwgEligible (D-93)', () => {
    const limitCents = 100000;

    it('is true for a business asset below the limit in its acquisition year', () => {
        expect(gwgEligible(asset(), 2026, limitCents)).toBe(true);
    });

    it('is false for a private asset in its acquisition year', () => {
        expect(gwgEligible(asset({scope: 'nutzungseinlage', business_share: 30}), 2026, limitCents)).toBe(false);
    });

    it('is false for a legacy private-investment asset', () => {
        expect(gwgEligible(asset({scope: undefined, is_nutzungseinlage: true}), 2026, limitCents)).toBe(false);
    });

    it('is false for a business asset in a later year', () => {
        expect(gwgEligible(asset(), 2027, limitCents)).toBe(false);
    });

    it('is false at and above the limit', () => {
        expect(gwgEligible(asset({cost_cents: 100000}), 2026, limitCents)).toBe(false);
        expect(gwgEligible(asset({cost_cents: 120000}), 2026, limitCents)).toBe(false);
    });

    // D-128 (#151): Grund und Boden hat keine AfA und ist nie ein GWG.
    it('is false for land below the limit in its acquisition year', () => {
        expect(gwgEligible(asset({asset_kind: 'land', cost_cents: 50000}), 2026, limitCents)).toBe(false);
    });
});

const ASSET_KINDS: readonly EaAssetKind[] = ['movable', 'building', 'land'];
const ASSET_SCOPES: readonly EaAsset['scope'][] = ['business', 'nutzungseinlage', undefined];

describe('gwgEligible Tear properties', () => {
    propTest(
        'gwgEligible: true iff non-land non-nutzungseinlage in purchase year and cost below limit',
        property(
            gen.int({min: 0, max: 10000}),
            gen.constantFrom(-1, 0, 1),
            gen.int({min: 2024, max: 2028}),
            gen.constantFrom(-1, 0, 1),
            gen.int({min: 0, max: 2}),
            gen.int({min: 0, max: 2}),
            gen.bool(),
            (costCents, limitDelta, purchaseYear, yearDelta, kindIndex, scopeIndex, isNutzungseinlage) => {
                // Dependent limit puts cost == limit on the boundary often.
                const limitCents = Math.max(0, costCents + limitDelta);
                const kind = ASSET_KINDS[kindIndex] ?? 'movable';
                const scope = ASSET_SCOPES[scopeIndex];
                const testAsset = asset({
                    asset_kind: kind,
                    scope,
                    is_nutzungseinlage: isNutzungseinlage,
                    purchase_date: `${purchaseYear}-06-15`,
                    cost_cents: costCents,
                });
                const expected =
                    kind !== 'land' &&
                    scope !== 'nutzungseinlage' &&
                    !isNutzungseinlage &&
                    yearDelta === 0 &&
                    costCents < limitCents;
                expect(gwgEligible(testAsset, purchaseYear + yearDelta, limitCents)).toBe(expected);
            },
        ),
    );
});
