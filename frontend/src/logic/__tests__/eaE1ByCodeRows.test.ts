import {describe, expect, it} from 'vitest';
import {e1ByCodeRows, type EaE1ByCode} from '../useEa';

/** #252 — Der additive Per-KZ-Vertrag kommt gruppiert aus der Monats-API. */
describe('e1ByCodeRows', () => {
    it('splits the grouped additive payload into one row per code and group', () => {
        const source: EaE1ByCode = {
            E1A: {
                '9040': {income_cents: 7505, expense_cents: 0},
                '9130': {income_cents: 0, expense_cents: -7000},
            },
            E1B: {'9460': {income_cents: 5000, expense_cents: 0}},
        };

        expect(e1ByCodeRows(source)).toEqual([
            {code: '9040', group: 'E1A', income_cents: 7505, expense_cents: 0, saldo_cents: 7505},
            {code: '9130', group: 'E1A', income_cents: 0, expense_cents: -7000, saldo_cents: 7000},
            {code: '9460', group: 'E1B', income_cents: 5000, expense_cents: 0, saldo_cents: 5000},
        ]);
    });

    it('keeps both sides when one code is booked as income and expense', () => {
        const rows = e1ByCodeRows({
            E1A: {'9040': {income_cents: 12000, expense_cents: 7505}},
            E1B: {},
        });

        expect(rows).toEqual([
            {code: '9040', group: 'E1A', income_cents: 12000, expense_cents: 7505, saldo_cents: 4495},
        ]);
    });

    it('keeps accepting a flat additive map and an encoded E1B prefix', () => {
        expect(e1ByCodeRows({
            '9040': {income_cents: 10000, expense_cents: 0},
            'E1B 9460': {income_cents: 20000, expense_cents: 0},
        })).toEqual([
            {code: '9040', group: 'E1A', income_cents: 10000, expense_cents: 0, saldo_cents: 10000},
            {code: '9460', group: 'E1B', income_cents: 20000, expense_cents: 0, saldo_cents: 20000},
        ]);
    });

    it('leaves income and expense null for legacy grouped nets', () => {
        expect(e1ByCodeRows({E1A: {'9130': 5000}, E1B: {'9500': 3000}})).toEqual([
            {code: '9130', group: 'E1A', income_cents: null, expense_cents: null, saldo_cents: 5000},
            {code: '9500', group: 'E1B', income_cents: null, expense_cents: null, saldo_cents: 3000},
        ]);
    });

    it('returns no rows without a payload', () => {
        expect(e1ByCodeRows(undefined)).toEqual([]);
    });

    // #240: ein fehlerhafter Nachbar (String, null, fehlendes Objekt) darf die
    // gültigen Kennzahlen derselben Gruppe nicht mitreißen und kein NaN erzeugen.
    it('skips malformed entries without dropping the valid codes of the group', () => {
        const rows = e1ByCodeRows({
            E1A: {
                '9040': {income_cents: 100},
                '9050': '5000',
                '9060': null,
            },
            E1B: {'9460': 700},
        } as unknown as EaE1ByCode);

        expect(rows).toEqual([
            {code: '9040', group: 'E1A', income_cents: 100, expense_cents: 0, saldo_cents: 100},
            {code: '9460', group: 'E1B', income_cents: null, expense_cents: null, saldo_cents: 700},
        ]);
        expect(rows.some((row) => Number.isNaN(row.saldo_cents))).toBe(false);
    });
});
