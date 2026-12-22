import {describe, expect, it} from 'vitest';
import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {
    eaDefaultMonthSelection,
    type EaClosedMonth,
    type EaDefaultMonthInput,
} from '../eaDefaultMonth';

/** Closed months of one year up to (inclusive) `throughMonth`. */
function closedThrough(year: number, throughMonth: number): EaClosedMonth[] {
    return Array.from({length: throughMonth}, (_, index) => ({year, month: index + 1}));
}

function selection(overrides: Partial<EaDefaultMonthInput>): {year: number; month: number} {
    return eaDefaultMonthSelection({
        now: new Date(2026, 4, 10),
        closedMonths: [],
        earliestBookableYear: 2026,
        visibleYears: [2026],
        requestedYear: null,
        requestedMonth: null,
        fallbackYear: 2026,
        legacyMonth: 5,
        ...overrides,
    });
}

describe('eaDefaultMonthSelection (#430)', () => {
    it('returns December of the previous year on 1 Jan while December is still open', () => {
        expect(selection({
            now: new Date(2027, 0, 1),
            closedMonths: closedThrough(2026, 11),
            visibleYears: [2026, 2027],
            fallbackYear: 2027,
        })).toEqual({year: 2026, month: 12});
    });

    it('returns January once December is closed', () => {
        expect(selection({
            now: new Date(2027, 0, 1),
            closedMonths: closedThrough(2026, 12),
            visibleYears: [2026, 2027],
            fallbackYear: 2027,
        })).toEqual({year: 2027, month: 1});
    });

    it('returns January mid-year while January to March are still open', () => {
        expect(selection({
            now: new Date(2026, 5, 15),
            closedMonths: [],
            legacyMonth: 6,
        })).toEqual({year: 2026, month: 1});
    });

    it('returns the month after the current one when every month up to today is closed', () => {
        expect(selection({
            now: new Date(2026, 2, 15),
            closedMonths: closedThrough(2026, 3),
            legacyMonth: 3,
        })).toEqual({year: 2026, month: 4});
    });

    it('rolls into January of the next year when December closes the year', () => {
        expect(selection({
            now: new Date(2026, 11, 15),
            closedMonths: closedThrough(2026, 12),
            visibleYears: [2026, 2027],
            legacyMonth: 12,
        })).toEqual({year: 2027, month: 1});
    });

    it('never selects a rule-basis year below the earliest bookable year', () => {
        // 2024/2025 are not closed here, but they are below the bound and
        // must never count as open: the earliest open month is Jan 2026.
        expect(selection({
            now: new Date(2027, 0, 1),
            closedMonths: [],
            visibleYears: [2026, 2027],
            fallbackYear: 2027,
        })).toEqual({year: 2026, month: 1});
    });

    it('keeps an explicit month deep link over an earlier open month', () => {
        expect(selection({
            now: new Date(2027, 0, 1),
            closedMonths: closedThrough(2026, 11),
            visibleYears: [2026, 2027],
            requestedYear: 2027,
            requestedMonth: 3,
            fallbackYear: 2027,
        })).toEqual({year: 2027, month: 3});
    });

    it('keeps an explicit month even in the fallback year', () => {
        expect(selection({
            now: new Date(2027, 0, 1),
            closedMonths: closedThrough(2026, 11),
            visibleYears: [2026, 2027],
            requestedMonth: 3,
            fallbackYear: 2027,
        })).toEqual({year: 2027, month: 3});
    });

    it('falls back to the legacy year and month when the target year is not visible', () => {
        // All of 2026 is closed, so the target would be Jan 2027 — but 2027
        // is not selectable, so the previous fallback logic stands.
        expect(selection({
            now: new Date(2026, 11, 15),
            closedMonths: closedThrough(2026, 12),
            visibleYears: [2026],
            fallbackYear: 2026,
            legacyMonth: 12,
        })).toEqual({year: 2026, month: 12});
    });

    it('keeps the legacy logic while closed months are unavailable', () => {
        expect(selection({
            now: new Date(2026, 4, 10),
            closedMonths: undefined,
            legacyMonth: 5,
        })).toEqual({year: 2026, month: 5});
    });

    it('treats an invalid month parameter as absent', () => {
        expect(selection({
            now: new Date(2026, 4, 10),
            closedMonths: [],
            requestedMonth: 99,
            legacyMonth: 5,
        })).toEqual({year: 2026, month: 1});
    });

    // Pinned choice (#430): an explicit `?jahr=` without `?monat=` searches
    // only within that year — past years to December, the running and
    // future years only to the running month number; without an open
    // month in range the legacy month of that year stands.
    it('pins an explicit past year to its earliest open month', () => {
        expect(selection({
            now: new Date(2027, 5, 15),
            closedMonths: closedThrough(2026, 3),
            visibleYears: [2026, 2027],
            requestedYear: 2026,
            fallbackYear: 2027,
            legacyMonth: 12,
        })).toEqual({year: 2026, month: 4});
    });

    it('pins an explicit past year with every month closed to the legacy month', () => {
        expect(selection({
            now: new Date(2027, 5, 15),
            closedMonths: closedThrough(2026, 12),
            visibleYears: [2026, 2027],
            requestedYear: 2026,
            fallbackYear: 2027,
            legacyMonth: 7,
        })).toEqual({year: 2026, month: 7});
    });

    it('bounds an explicit running year by the running month', () => {
        expect(selection({
            now: new Date(2026, 4, 10),
            closedMonths: closedThrough(2026, 5),
            requestedYear: 2026,
            legacyMonth: 5,
        })).toEqual({year: 2026, month: 5});
    });

    it('bounds an explicit future year by the running month number', () => {
        expect(selection({
            now: new Date(2026, 4, 10),
            closedMonths: [],
            visibleYears: [2026, 2027],
            requestedYear: 2027,
            fallbackYear: 2026,
            legacyMonth: 1,
        })).toEqual({year: 2027, month: 1});
    });

    it('ignores closed months below the bookable bound', () => {
        expect(selection({
            now: new Date(2026, 0, 15),
            closedMonths: [{year: 2025, month: 12}],
            legacyMonth: 1,
        })).toEqual({year: 2026, month: 1});
    });
});

describe('eaDefaultMonthSelection Tear properties', () => {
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
});
