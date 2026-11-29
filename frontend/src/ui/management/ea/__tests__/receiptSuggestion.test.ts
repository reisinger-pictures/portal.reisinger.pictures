import { describe, expect, it } from 'vitest';
import { suggestReceiptNo, type ReceiptEntry } from '../receiptSuggestion';

const entry = (year: number, month: number, receipt_no: string | null): ReceiptEntry =>
    ({year, month, receipt_no});

/**
 * #79 / D-122: from 2027 the suggestion is direction-aware (`E-YYYY-NNN` /
 * `A-YYYY-NNN`); 2026 keeps the legacy `B-YYYYMM-NNN` as the owner's exception.
 */
describe('suggestReceiptNo legacy scheme (2026, D-122 exception)', () => {
    it('starts at 001 when the month has no entries', () => {
        expect(suggestReceiptNo([], 2026, 1, 'income')).toBe('B-202601-001');
        expect(suggestReceiptNo([], 2026, 1, 'expense')).toBe('B-202601-001');
    });

    it('continues after the highest existing suffix of the same month', () => {
        expect(suggestReceiptNo([
            entry(2026, 1, 'B-202601-001'),
            entry(2026, 1, 'B-202601-004'),
            entry(2026, 1, 'B-202601-002'),
        ], 2026, 1, 'expense')).toBe('B-202601-005');
    });

    it('ignores other months, other years and foreign formats', () => {
        expect(suggestReceiptNo([
            entry(2026, 2, 'B-202602-009'),
            entry(2025, 1, 'B-202501-042'),
            entry(2026, 1, 'RE-10'),
            entry(2026, 1, null),
        ], 2026, 1, 'income')).toBe('B-202601-001');
    });

    it('pads the month with two digits', () => {
        expect(suggestReceiptNo([entry(2026, 7, 'B-202607-012')], 2026, 7, 'income'))
            .toBe('B-202607-013');
    });

    it('keeps counting beyond 999 instead of producing a duplicate', () => {
        expect(suggestReceiptNo([entry(2026, 1, 'B-202601-999')], 2026, 1, 'income'))
            .toBe('B-202601-1000');
    });
});

describe('suggestReceiptNo circle scheme (from 2027, D-122)', () => {
    it('uses E for income and A for expenses', () => {
        expect(suggestReceiptNo([], 2027, 1, 'income')).toBe('E-2027-001');
        expect(suggestReceiptNo([], 2027, 1, 'expense')).toBe('A-2027-001');
    });

    it('never proposes the same number for both directions', () => {
        const existing = [
            entry(2027, 1, 'E-2027-001'),
            entry(2027, 1, 'A-2027-001'),
        ];

        expect(suggestReceiptNo(existing, 2027, 1, 'income')).toBe('E-2027-002');
        expect(suggestReceiptNo(existing, 2027, 1, 'expense')).toBe('A-2027-002');
    });

    it('counts per circle and year across months', () => {
        expect(suggestReceiptNo([
            entry(2027, 1, 'E-2027-003'),
            entry(2027, 6, 'E-2027-007'),
            entry(2027, 3, 'A-2027-004'),
        ], 2027, 2, 'income')).toBe('E-2027-008');
    });

    it('ignores the other circle, other years and the legacy 2026 format', () => {
        expect(suggestReceiptNo([
            entry(2027, 1, 'A-2027-009'),
            entry(2026, 1, 'E-2026-042'),
            entry(2026, 1, 'B-202601-042'),
            entry(2027, 1, 'RE-10'),
            entry(2027, 1, null),
        ], 2027, 1, 'income')).toBe('E-2027-001');
    });

    it('keeps counting beyond 999 instead of producing a duplicate', () => {
        expect(suggestReceiptNo([entry(2027, 1, 'A-2027-999')], 2027, 1, 'expense'))
            .toBe('A-2027-1000');
    });
});
