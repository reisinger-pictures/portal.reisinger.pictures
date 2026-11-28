import { describe, expect, it } from 'vitest';
import { suggestReceiptNo, type ReceiptEntry } from '../receiptSuggestion';

const entry = (year: number, month: number, receipt_no: string | null): ReceiptEntry =>
    ({year, month, receipt_no});

describe('suggestReceiptNo (#79)', () => {
    it('starts at 001 when the month has no entries', () => {
        expect(suggestReceiptNo([], 2026, 1)).toBe('B-202601-001');
    });

    it('continues after the highest existing suffix of the same month', () => {
        expect(suggestReceiptNo([
            entry(2026, 1, 'B-202601-001'),
            entry(2026, 1, 'B-202601-004'),
            entry(2026, 1, 'B-202601-002'),
        ], 2026, 1)).toBe('B-202601-005');
    });

    it('ignores other months, other years and foreign formats', () => {
        expect(suggestReceiptNo([
            entry(2026, 2, 'B-202602-009'),
            entry(2025, 1, 'B-202501-042'),
            entry(2026, 1, 'RE-10'),
            entry(2026, 1, null),
        ], 2026, 1)).toBe('B-202601-001');
    });

    it('pads the month with two digits', () => {
        expect(suggestReceiptNo([entry(2026, 7, 'B-202607-012')], 2026, 7)).toBe('B-202607-013');
    });

    it('keeps counting beyond 999 instead of producing a duplicate', () => {
        expect(suggestReceiptNo([entry(2026, 1, 'B-202601-999')], 2026, 1)).toBe('B-202601-1000');
    });
});
