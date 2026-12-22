import {describe, expect, it} from 'vitest';
import {gen, property} from '@anomaly/tear/pbt';
import {propTest} from '@anomaly/tear/pbt/vitest';
import {formatEaHourlyRate} from '../eaHourlyRate';

const NBSP = '\u00A0';

describe('formatEaHourlyRate', () => {
    it('converts whole cents per minute to euros per hour with two decimals', () => {
        expect(formatEaHourlyRate(500)).toBe(`300,00${NBSP}€/h`);
        expect(formatEaHourlyRate(27)).toBe(`16,20${NBSP}€/h`);
    });

    it('pads a single remaining cent and groups larger euro amounts', () => {
        expect(formatEaHourlyRate(1)).toBe(`0,60${NBSP}€/h`);
        expect(formatEaHourlyRate(10000)).toBe(`6.000,00${NBSP}€/h`);
    });

    it('keeps the sign in front of the euros for negative results', () => {
        expect(formatEaHourlyRate(-27)).toBe(`-16,20${NBSP}€/h`);
    });
});

describe('formatEaHourlyRate Tear properties', () => {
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
});
