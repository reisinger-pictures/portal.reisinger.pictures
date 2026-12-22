import { describe, expect, it } from 'vitest';
import { splitIntoOcrSegments, utf8OffsetToIndex } from '../../ui/management/ea/ocrAnalysis';
import type { EaOcrCandidate } from '../useEa';

/**
 * #180: Die API liefert UTF-8-Byte-Offsets, React arbeitet mit UTF-16-Indizes.
 * Ein Umlaut vor dem Betrag verschiebt die Markierung, wenn nicht umgerechnet
 * wird — genau dieser Fall ist hier festgehalten.
 */
const candidate = (overrides: Partial<EaOcrCandidate> = {}): EaOcrCandidate => ({
    start: 0,
    end: 0,
    cents: 1000,
    role: 'total',
    matches_draft: true,
    ...overrides,
});

const byteOffset = (text: string, index: number): number =>
    new TextEncoder().encode(text.slice(0, index)).length;

describe('ocrAnalysis (#180)', () => {
    it('rechnet UTF-8-Byte-Offsets in JS-Indizes um', () => {
        const text = 'Bäckerei Gesamt 10,00';
        const index = text.indexOf('10,00');

        expect(utf8OffsetToIndex(text, byteOffset(text, index))).toBe(index);
        expect(byteOffset(text, index)).toBeGreaterThan(index);
    });

    it('zerlegt den Text in Segmente um die Beträge', () => {
        const text = 'Bäckerei: Gesamt 10,00 €';
        const start = text.indexOf('10,00');
        const segments = splitIntoOcrSegments(text, [candidate({
            start: byteOffset(text, start),
            end: byteOffset(text, start + '10,00'.length),
        })]);

        expect(segments.map((segment) => segment.text)).toEqual(['Bäckerei: Gesamt ', '10,00', ' €']);
        expect(segments[1].candidate?.cents).toBe(1000);
    });

    it('verwirft überlappende Kandidaten statt Zeichen doppelt zu zeigen', () => {
        const text = 'Gesamt 10,00';
        const start = text.indexOf('10,00');
        const segments = splitIntoOcrSegments(text, [
            candidate({start: byteOffset(text, start), end: byteOffset(text, start + 5)}),
            candidate({start: byteOffset(text, start + 2), end: byteOffset(text, start + 5)}),
        ]);

        expect(segments.filter((segment) => segment.candidate !== null)).toHaveLength(1);
    });
});
