import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { EaOcrText } from '../EaOcrAnalysisView';
import { splitIntoOcrSegments, utf8OffsetToIndex } from '../ocrAnalysis';
import type { EaOcrCandidate } from '../../../../logic/useEa';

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

describe('EaOcrAnalysisView (#180)', () => {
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

    it('markiert passende Beträge grün und abweichende gelb — plus Unterstreichung und Textalternative (BV-11)', () => {
        const text = 'Gesamt 10,00 und 20,00';
        const first = text.indexOf('10,00');
        const second = text.indexOf('20,00');

        render(
            <EaOcrText
                text={text}
                candidates={[
                    candidate({start: byteOffset(text, first), end: byteOffset(text, first + 5)}),
                    candidate({start: byteOffset(text, second), end: byteOffset(text, second + 5), cents: 2000, matches_draft: false}),
                ]}
            />,
        );

        const marks = screen.getByTestId('ea-ocr-text').querySelectorAll('mark');
        expect(marks).toHaveLength(2);
        expect(marks[0]).toHaveTextContent('10,00');
        expect(marks[0].className).toContain('bg-success/25');
        expect(marks[0].className).toContain('underline');
        expect(marks[0].className).toContain('decoration-solid');
        expect(marks[0].getAttribute('data-ocr-match')).toBe('true');
        expect(marks[0].querySelector('.sr-only')).toHaveTextContent('(entspricht dem Entwurf)');
        expect(marks[1]).toHaveTextContent('20,00');
        expect(marks[1].className).toContain('bg-warning/25');
        expect(marks[1].className).toContain('underline');
        expect(marks[1].className).toContain('decoration-wavy');
        expect(marks[1].getAttribute('data-ocr-match')).toBe('false');
        expect(marks[1].querySelector('.sr-only')).toHaveTextContent('(Abweichung zum Entwurf)');
        // BV-11: no nested scroll box inside the scrolling dialog.
        expect(screen.getByTestId('ea-ocr-text').className).not.toContain('max-h-48');
        expect(screen.getByTestId('ea-ocr-text').className).not.toContain('overflow-y-auto');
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
