import {describe, expect, it} from 'vitest';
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
