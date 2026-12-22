import { describe, expect, it } from 'vitest';
import { gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/vitest';
import { euroTextToCents, isCalendarIsoDate } from '../eaInputGuards';

const pad2 = (value: number): string => String(value).padStart(2, '0');
const isoDate = (year: number, month: number, day: number): string =>
    `${year}-${pad2(month)}-${pad2(day)}`;

/**
 * #240 — die Buchungs- und Anlagegut-Dialoge teilen Betrag und Datum. Die
 * Grenzwerte standen vorher in vier Kopien mit unterschiedlichen Grenzen:
 * der Anlegen-Dialog ließ unsichere Cent-Werte durch, beide Anlagegut-Dialoge
 * akzeptierten unmögliche Kalenderdaten.
 */
describe('euroTextToCents (#240)', () => {
    it.each([
        ['100,00', 10000],
        ['1234,56', 123456],
        // BE-01: Tausenderpunkt aus der vorbelegten Anzeige wird gelesen,
        // statt per erstem Komma-Ersatz zu `NaN` zu werden.
        ['1.234,56', 123456],
        ['1.234,56 €', 123456],
        ['8,29', 829],
        ['-5,00', -500],
        ['0', 0],
        ['0,01', 1],
        // Englisches Dezimalformat ist kein deutsches Euroformat mehr.
        ['1000.50', null],
        ['', null],
        ['   ', null],
        ['abc', null],
        ['1,5', 150],
    ])('liest %s als %s ganze Cent', (input, expected) => {
        expect(euroTextToCents(input)).toBe(expected);
    });

    it('lehnt Beträge außerhalb sicherer ganzer Zahlen ab', () => {
        // 1e16 € → 1e18 Cent: als Zahl darstellbar, aber nicht mehr exakt.
        expect(euroTextToCents('10000000000000000')).toBeNull();
    });

    it('gibt für jeden gültigen Wert eine sichere ganze Zahl zurück', () => {
        for (const input of ['100,00', '0,01', '-5,00', '999999999,99', '1.234,56']) {
            const cents = euroTextToCents(input);
            expect(cents).not.toBeNull();
            expect(Number.isSafeInteger(cents as number)).toBe(true);
        }
    });
});

describe('isCalendarIsoDate (#240)', () => {
    it.each(['2026-02-28', '2024-02-29', '2026-12-31', '2026-01-01'])(
        'akzeptiert %s',
        (value) => expect(isCalendarIsoDate(value)).toBe(true),
    );

    it.each(['2026-02-31', '2026-04-31', '2026-00-00', '2026-13-01', '2026-01-32', '2026-1-01', ''])(
        'lehnt %s ab',
        (value) => expect(isCalendarIsoDate(value)).toBe(false),
    );

    it('akzeptiert den 29. Februar nur im Schaltjahr', () => {
        expect(isCalendarIsoDate('2025-02-29')).toBe(false);
        expect(isCalendarIsoDate('2024-02-29')).toBe(true);
    });
});

describe('isCalendarIsoDate Tear properties', () => {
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
});
