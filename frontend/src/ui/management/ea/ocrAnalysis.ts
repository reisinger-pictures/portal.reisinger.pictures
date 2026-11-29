import { t } from '@lingui/core/macro';
import type { EaOcrAnalysis, EaOcrCandidate, EaOcrStatus } from '../../../logic/useEa';

/**
 * #180: reine Helfer für die OCR-Anzeige.
 *
 * Der Server liefert Offsets als UTF-8-**Byte**-Offsets in den erkannten Text
 * (PHP zählt Bytes). JavaScript-Indizes zählen UTF-16-Code-Units, deshalb wird
 * jedes Offset einmal umgerechnet, statt Beträge am Text zu suchen — sonst
 * verschiebt ein Umlaut vor dem Betrag die Markierung.
 */

/** UTF-8-Byte-Offset → Index im JS-String (UTF-16-Code-Units). */
export const utf8OffsetToIndex = (text: string, byteOffset: number): number => {
    let bytes = 0;

    for (let index = 0; index < text.length; index += 1) {
        if (bytes >= byteOffset) return index;
        const code = text.codePointAt(index) ?? 0;
        const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
        bytes += size;
        // Ein Surrogatpaar belegt zwei Code-Units und vier Bytes.
        if (size === 4) index += 1;
    }

    return text.length;
};

export interface OcrTextSegment {
    key: string;
    text: string;
    candidate: EaOcrCandidate | null;
}

/**
 * Zerlegt den erkannten Text in Segmente; jeder Kandidat wird ein Segment.
 * Überlappende Kandidaten werden zugunsten des ersten verworfen, damit kein
 * Zeichen doppelt gerendert wird.
 */
export const splitIntoOcrSegments = (text: string, candidates: EaOcrCandidate[]): OcrTextSegment[] => {
    const ranges = candidates
        .map((candidate) => ({
            candidate,
            start: utf8OffsetToIndex(text, candidate.start),
            end: utf8OffsetToIndex(text, candidate.end),
        }))
        .filter((range) => range.start < range.end && range.end <= text.length)
        .sort((left, right) => left.start - right.start);

    const segments: OcrTextSegment[] = [];
    let cursor = 0;

    for (const range of ranges) {
        if (range.start < cursor) continue;
        if (range.start > cursor) {
            segments.push({key: `text-${cursor}`, text: text.slice(cursor, range.start), candidate: null});
        }
        segments.push({key: `candidate-${range.start}`, text: text.slice(range.start, range.end), candidate: range.candidate});
        cursor = range.end;
    }

    if (cursor < text.length) {
        segments.push({key: `text-${cursor}`, text: text.slice(cursor), candidate: null});
    }

    return segments;
};

/** Deutscher Status der Analyse; die vier Werte sind abschließend. */
export const ocrStatusLabel = (status: EaOcrStatus): string => {
    if (status === 'ok') return t`Betrag bestätigt`;
    if (status === 'deviation') return t`Abweichung zum Entwurf`;
    if (status === 'unclear') return t`Nicht eindeutig`;

    return t`OCR nicht möglich`;
};

/** Leere Analyse für den Fall, dass nur der Request scheiterte. */
export const emptyOcrAnalysis = (): EaOcrAnalysis => ({
    status: 'unsupported',
    reason_code: null,
    reason: null,
    text: null,
    external_receipt_no: null,
    date: null,
    amount_cents: null,
    expected_amount_cents: null,
    expected_date: null,
    candidates: [],
    checked_at: null,
});
