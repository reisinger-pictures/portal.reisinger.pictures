import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {describe, expect} from 'vitest';
import {
    calculateUpgradePrice,
    isCovered,
    RES_RANKS,
    type DurationTier,
    type PricingTerms,
    type ResolutionTier,
    type TerritoryTier,
    type UsageTier,
} from '../pricingLogic';
import {gwgEligible} from '../eaAssetGwg';
import {eaDefaultMonthSelection} from '../eaDefaultMonth';
import {formatEaHourlyRate} from '../eaHourlyRate';
import {isCalendarIsoDate} from '../eaInputGuards';
import {
    flattenGroups,
    formatDateToDE,
    moveArrayItemDown,
    moveArrayItemUp,
    toSlug,
    type GalleryGroup,
} from '../utils';
import type {EaAsset, EaAssetKind} from '../useEa';

const NBSP = '\u00A0';
const pad2 = (value: number): string => String(value).padStart(2, '0');
const isoDate = (year: number, month: number, day: number): string =>
    `${year}-${pad2(month)}-${pad2(day)}`;

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 1,
    name: 'Gut',
    invoice_no: 'R-1',
    supplier: 'Händler',
    purchase_date: '2026-01-15',
    cost_cents: 9990,
    useful_life_years: 3,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    years: [],
    ...overrides,
});

const RESOLUTION_TIERS: readonly ResolutionTier[] = ['web', 'print', 'original'];
const userLevelGen = gen.constantFrom(undefined, 'none', 'web', 'print', 'original', 'foo');
const userRank = (userLevel: string | undefined): number => RES_RANKS[userLevel || 'none'] || 0;

const groupLeafGen = gen.record({
    id: gen.int({min: 0, max: 20}),
    isPublic: gen.option(gen.bool()),
}).map(({id, isPublic}): GalleryGroup => ({
    id: String(id),
    name: `g${id}`,
    parent_id: null,
    is_public: isPublic,
}));

const groupGen = gen.recursive<GalleryGroup>(groupLeafGen, (self) => gen.record({
    id: gen.int({min: 0, max: 20}),
    isPublic: gen.option(gen.bool()),
    children: gen.array(self, {minLength: 0, maxLength: 2}),
}).map(({id, isPublic, children}): GalleryGroup => ({
    id: String(id),
    name: `g${id}`,
    parent_id: null,
    is_public: isPublic,
    children,
})), {maxDepth: 3});

const preorderGroups = (
    groups: readonly GalleryGroup[],
    depth = 0,
): Array<{id: string; name: string; depth: number; is_public: boolean | null}> =>
    groups.flatMap((group) => [
        {id: group.id, name: group.name, depth, is_public: group.is_public ?? null},
        ...(group.children ? preorderGroups(group.children, depth + 1) : []),
    ]);

const ASSET_KINDS: readonly EaAssetKind[] = ['movable', 'building', 'land'];
const ASSET_SCOPES: readonly EaAsset['scope'][] = ['business', 'nutzungseinlage', undefined];

describe('eaMiscPure Tear properties', () => {
    propTest(
        'pricingLogic: a covered request costs 0 and coverage implies editorial 1_year national at sufficient rank',
        property(
            userLevelGen,
            gen.constantFrom<ResolutionTier>('web', 'print', 'original'),
            gen.constantFrom<UsageTier>('editorial', 'commercial'),
            gen.constantFrom<DurationTier>('1_year', 'unlimited'),
            gen.constantFrom<TerritoryTier>('national', 'international'),
            (userLevel, reqRes, reqUsage, reqDuration, reqTerritory) => {
                if (!isCovered(userLevel, reqRes, reqUsage, reqDuration, reqTerritory)) return;
                expect(reqUsage).toBe('editorial');
                expect(reqDuration).toBe('1_year');
                expect(reqTerritory).toBe('national');
                expect(userRank(userLevel)).toBeGreaterThanOrEqual(RES_RANKS[reqRes] || 0);
                // Covered returns before any term is read (pricingLogic.ts:53).
                expect(calculateUpgradePrice(null, userLevel, reqRes, reqUsage, reqDuration, reqTerritory)).toBe(0);
            },
        ),
    );

    propTest(
        'pricingLogic: upgrade price is never negative, never exceeds the full required price, and is monotone in resolution rank',
        property(
            gen.int({min: 0, max: 3000}),
            gen.int({min: 0, max: 3000}),
            gen.int({min: 0, max: 3000}),
            gen.int({min: 1, max: 3}),
            gen.int({min: 1, max: 3}),
            gen.int({min: 1, max: 3}),
            userLevelGen,
            gen.constantFrom<UsageTier>('editorial', 'commercial'),
            gen.constantFrom<DurationTier>('1_year', 'unlimited'),
            gen.constantFrom<TerritoryTier>('national', 'international'),
            (webPrice, printIncrement, originalIncrement, multCommercial, multUnlimited,
                multInternational, userLevel, reqUsage, reqDuration, reqTerritory) => {
                // Ordered base prices make the requested price monotone in the
                // resolution tier for fixed multipliers (all multipliers >= 1).
                const prices: Record<ResolutionTier, number> = {
                    web: webPrice,
                    print: webPrice + printIncrement,
                    original: webPrice + printIncrement + originalIncrement,
                };
                const terms: PricingTerms = {
                    price_web: String(prices.web),
                    price_print: String(prices.print),
                    price_original: String(prices.original),
                    mult_commercial: String(multCommercial),
                    mult_unlimited: String(multUnlimited),
                    mult_international: String(multInternational),
                };
                const multiplierProduct =
                    (reqUsage === 'commercial' ? multCommercial : 1) *
                    (reqDuration === 'unlimited' ? multUnlimited : 1) *
                    (reqTerritory === 'international' ? multInternational : 1);
                const upgradePrices = RESOLUTION_TIERS.map((tier) =>
                    calculateUpgradePrice(terms, userLevel, tier, reqUsage, reqDuration, reqTerritory));
                RESOLUTION_TIERS.forEach((tier, index) => {
                    const fullRequiredPrice = prices[tier] * multiplierProduct;
                    expect(upgradePrices[index]).toBeGreaterThanOrEqual(0);
                    expect(upgradePrices[index]).toBeLessThanOrEqual(fullRequiredPrice);
                });
                expect(upgradePrices[1]).toBeGreaterThanOrEqual(upgradePrices[0] ?? 0);
                expect(upgradePrices[2]).toBeGreaterThanOrEqual(upgradePrices[1] ?? 0);
            },
        ),
    );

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

    propTest(
        'eaDefaultMonthSelection: a valid requestedMonth always wins with the provisional year',
        property(
            gen.int({min: 2024, max: 2030}),
            gen.int({min: 1, max: 12}),
            gen.int({min: 1, max: 12}),
            gen.constantFrom<number | null>(null, 2026, 2027, 2028),
            gen.constantFrom(2026, 2027),
            gen.int({min: 1, max: 12}),
            gen.array(gen.record({
                year: gen.int({min: 2024, max: 2030}),
                month: gen.int({min: 1, max: 12}),
            }), {minLength: 0, maxLength: 6}),
            (nowYear, nowMonth, requestedMonth, requestedYear, fallbackYear, legacyMonth, closedMonths) => {
                const visibleYears: readonly number[] = [2026, 2027];
                const expectedYear =
                    requestedYear !== null && visibleYears.includes(requestedYear)
                        ? requestedYear
                        : fallbackYear;
                expect(eaDefaultMonthSelection({
                    now: new Date(nowYear, nowMonth - 1, 15),
                    closedMonths,
                    earliestBookableYear: 2026,
                    visibleYears,
                    requestedYear,
                    requestedMonth,
                    fallbackYear,
                    legacyMonth,
                })).toEqual({year: expectedYear, month: requestedMonth});
            },
        ),
    );

    propTest(
        'formatEaHourlyRate: output parses back to abs(centsPerMinute * 60) with the sign in front',
        property(gen.int({min: -10000, max: 10000}), (centsPerMinute) => {
            const formatted = formatEaHourlyRate(centsPerMinute);
            const suffix = `${NBSP}€/h`;
            expect(formatted.endsWith(suffix)).toBe(true);
            expect(formatted.startsWith('-')).toBe(centsPerMinute < 0);
            const body = formatted.slice(0, formatted.length - suffix.length);
            const unsigned = body.startsWith('-') ? body.slice(1) : body;
            const parts = unsigned.split(',');
            expect(parts).toHaveLength(2);
            expect(parts[1]).toMatch(/^\d{2}$/);
            const wholeDigits = (parts[0] ?? '').replaceAll('.', '');
            const reconstructedCents = Number(wholeDigits) * 100 + Number(parts[1] ?? 0);
            expect(reconstructedCents).toBe(Math.abs(centsPerMinute * 60));
        }),
    );

    propTest(
        'isCalendarIsoDate: day 1..28 is always a calendar date and Feb 30 / day 31 of a 30-day month never is',
        property(
            gen.int({min: 2000, max: 2030}),
            gen.int({min: 1, max: 12}),
            gen.constantFrom(2, 4, 6, 9, 11),
            gen.int({min: 1, max: 28}),
            (year, validMonth, invalidMonth, validDay) => {
                expect(isCalendarIsoDate(isoDate(year, validMonth, validDay))).toBe(true);
                const invalidDay = invalidMonth === 2 ? 30 : 31;
                expect(isCalendarIsoDate(isoDate(year, invalidMonth, invalidDay))).toBe(false);
                expect(isCalendarIsoDate(isoDate(year, validMonth, 0))).toBe(false);
            },
        ),
    );

    propTest(
        'utils move: up/down round-trip for valid indices, no-op outside, and the input is never mutated',
        property(
            gen.array(gen.int({min: 0, max: 9}), {minLength: 0, maxLength: 6})
                .flatMap((arr) => gen.int({min: -1, max: arr.length}).map((index) => ({arr, index}))),
            ({arr, index}) => {
                const snapshot = [...arr];
                if (index >= 1 && index < arr.length) {
                    expect(moveArrayItemDown(moveArrayItemUp(arr, index), index - 1)).toEqual(snapshot);
                } else if (index === 0) {
                    expect(moveArrayItemUp(arr, 0)).toEqual(snapshot);
                    expect(moveArrayItemUp(moveArrayItemDown(arr, 0), 1)).toEqual(snapshot);
                } else {
                    expect(moveArrayItemUp(arr, index)).toEqual(snapshot);
                    expect(moveArrayItemDown(arr, index)).toEqual(snapshot);
                }
                expect(arr).toEqual(snapshot);
            },
        ),
    );

    propTest(
        'utils flattenGroups: preserves pre-order, depth, name and is_public for generated trees',
        property(gen.array(groupGen, {minLength: 0, maxLength: 3}), (groups) => {
            const flattened = flattenGroups(groups);
            expect(flattened).toEqual(preorderGroups(groups));
            expect(flattened).toHaveLength(preorderGroups(groups).length);
        }),
    );

    propTest(
        'utils toSlug: output matches lowercase slug charset, has no leading hyphen, and is idempotent',
        property(
            gen.array(
                gen.constantFrom('a', 'B', 'Z', '1', '9', ' ', '-', '_', 'ä', 'Ä', 'ö', 'ü', 'ß', '/', '.', 'x'),
                {minLength: 1, maxLength: 12},
            ),
            (chars) => {
                const slug = toSlug(chars.join(''));
                expect(slug).toMatch(/^[a-z0-9-]*$/);
                expect(slug.startsWith('-')).toBe(false);
                expect(toSlug(slug)).toBe(slug);
            },
        ),
    );

    propTest(
        'utils formatDateToDE: generated ISO dates render as DD.MM.YYYY with any time suffix ignored',
        property(
            gen.int({min: 1000, max: 9999}),
            gen.int({min: 1, max: 12}),
            gen.int({min: 1, max: 28}),
            gen.constantFrom('', 'T00:00:00Z', 'T12:34:56+01:00'),
            (year, month, day, suffix) => {
                const formatted = formatDateToDE(`${isoDate(year, month, day)}${suffix}`);
                expect(formatted).toMatch(/^\d{2}\.\d{2}\.\d{4}$/);
                expect(formatted).toBe(`${pad2(day)}.${pad2(month)}.${year}`);
            },
        ),
    );
});
