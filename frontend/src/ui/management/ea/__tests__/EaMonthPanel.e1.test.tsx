import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { useEaMonth, type EaMonthData } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaMonthPanel from '../EaMonthPanel';

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({
        confirm: vi.fn().mockResolvedValue(false),
        showToast: vi.fn(),
        hasUnsavedChanges: false,
        setUnsavedChanges: vi.fn(),
    }),
}));

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaMonth: vi.fn(), closeEaMonth: vi.fn()};
});

const monthData: EaMonthData = {
    year: 2026,
    month: 5,
    lines: [],
    totals: {income_cents: 0, expense_cents: 0, warehouse_cents: 0, vat_cents: 0, hours_minutes: 0},
    checks: [],
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
    income_tax: {profit_cents: 0, tax_cents: 0},
    report: {status: 'open', closed_at: null},
    signature: {status: 'none', provider: null, is_test: false},
};

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function renderPanel(data: EaMonthData) {
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>(data));
    return renderWithProviders(<EaMonthPanel year={2026} month={5} onMonthChange={vi.fn()}/>);
}

/** Kennzahl | Einnahmen | Ausgaben | Saldo — the saldo cell carries the colour. */
function rowCells(code: string): HTMLElement[] {
    const row = screen.getByTestId(`ea-e1-row-${code}`);
    return within(row).getAllByRole('cell');
}

describe('EaMonthPanel E1A/E1B rows', () => {
    it('renders the grouped additive payload with both sides and a signed, coloured saldo', () => {
        renderPanel({
            ...monthData,
            e1_by_code: {
                E1A: {
                    '9040': {income_cents: 7505, expense_cents: 0},
                    '9160': {income_cents: 0, expense_cents: -7000},
                    '9230': {income_cents: 0, expense_cents: 12000},
                },
                E1B: {'9460': {income_cents: 2000, expense_cents: 1000}},
            },
        });

        expect(screen.getByRole('heading', {name: 'E1A/E1B je Kennzahl'})).toBeVisible();

        const income = rowCells('E1A-9040');
        expect(income[0]).toHaveTextContent('E1A 9040');
        expect(income[1]).toHaveTextContent('75,05');
        expect(income[2]).toHaveTextContent('—');
        expect(income[3]).toHaveTextContent('+75,05');
        expect(income[3]).toHaveClass('text-emerald-700');

        // Die negative Korrektur bleibt negativ, das Saldo wird dadurch positiv.
        const correction = rowCells('E1A-9160');
        expect(correction[1]).toHaveTextContent('—');
        expect(correction[2]).toHaveTextContent('-70,00');
        expect(correction[3]).toHaveTextContent('+70,00');
        expect(correction[3]).toHaveClass('text-emerald-700');

        const expense = rowCells('E1A-9230');
        expect(expense[1]).toHaveTextContent('—');
        expect(expense[2]).toHaveTextContent('120,00');
        expect(expense[3]).toHaveTextContent('-120,00');
        expect(expense[3]).toHaveClass('text-rose-700');
        expect(expense[3]).not.toHaveClass('text-emerald-700');

        const rental = rowCells('E1B-9460');
        expect(rental[1]).toHaveTextContent('20,00');
        expect(rental[2]).toHaveTextContent('10,00');
        expect(rental[3]).toHaveTextContent('+10,00');
    });

    it('renders the legacy grouped nets with dashes on both sides', () => {
        renderPanel({
            ...monthData,
            e1_by_code: {
                E1A: {'9130': 5000},
                E1B: {'9500': 3000},
            },
        });

        expect(screen.getByRole('heading', {name: 'E1A/E1B je Kennzahl'})).toBeVisible();
        const legacy = rowCells('E1A-9130');
        expect(legacy[0]).toHaveTextContent('E1A 9130');
        expect(legacy[1]).toHaveTextContent('—');
        expect(legacy[2]).toHaveTextContent('—');
        expect(legacy[3]).toHaveTextContent('50,00');
        expect(screen.getByTestId('ea-e1-row-E1B-9500')).toHaveTextContent('E1B 9500');
    });

    it('keeps the existing rendering when e1_by_code is absent', () => {
        renderPanel(monthData);

        expect(screen.queryByRole('heading', {name: 'E1A/E1B je Kennzahl'})).not.toBeInTheDocument();
        expect(screen.getByRole('heading', {name: 'Monatsabschluss'})).toBeVisible();
    });
});
