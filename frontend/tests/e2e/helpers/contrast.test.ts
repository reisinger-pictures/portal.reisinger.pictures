import {describe, expect, it} from 'vitest';
import {contrastRatio} from './contrast';

describe('contrastRatio', () => {
    it('measures RGB black and white as the WCAG maximum ratio', () => {
        expect(contrastRatio('rgb(0, 0, 0)', 'rgb(255, 255, 255)')).toBe(21);
    });

    it('parses computed OKLCH colors used by Tailwind CSS', () => {
        expect(contrastRatio('oklch(0.52 0.11 165)', 'rgb(255, 255, 255)'))
            .toBeCloseTo(5.2, 0);
    });
});
