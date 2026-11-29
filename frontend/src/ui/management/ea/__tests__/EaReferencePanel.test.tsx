import {describe, expect, it, vi} from 'vitest';
import {screen} from '@testing-library/react';
import type {EaReference} from '../../../../logic/useEa';
import {renderWithProviders} from '../../../../test-setup';
import EaReferencePanel from '../EaReferencePanel';

const reference = {
    business_year: 2026,
    expense_kinds: [
        {type: 'Wareneinkäufe', e1a: '9100', share_percent: null},
        {type: 'Rohstoffe', e1a: '9100', share_percent: null},
        {type: 'Fertig- und Einzelteile', e1a: '9100', share_percent: null},
    ],
    income_kinds: [{type: 'Dienstleistung', e1a: '9040', share_percent: null}],
    vat_kinds: [],
    vehicle_types: [],
    payment_methods: [],
    projects: [],
    travel: {countries: [], domestic: {day_cents: 3000, night_cents: 1700}},
    holidays: [],
    income_tax: {
        stages: [],
        tax_free_threshold_cents: 1353900,
        basic_allowance: {limit_cents: 3300000, rate_per_10000: 1500, maximum_cents: 495000},
    },
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
    usage_counts: {
        expense: {'Wareneinkäufe': 2, 'Rohstoffe': 0, 'Fertig- und Einzelteile': 100},
        income: {'Dienstleistung': 1000},
    },
} as unknown as EaReference;

function renderPanel(data: EaReference = reference) {
    return renderWithProviders(
        <EaReferencePanel reference={data} isLoading={false} error={undefined} onRetry={vi.fn()}/>,
    );
}

describe('EaReferencePanel usage counts (EUE-029)', () => {
    it('shows ❯ for unused kinds, the count for used ones and both capped labels', () => {
        renderPanel();

        expect(screen.getByText('Verwendungszähler')).toBeVisible();
        const unused = screen.getByText('Rohstoffe').closest('li');
        const used = screen.getByText('Wareneinkäufe').closest('li');
        const expenseCap = screen.getByText('Fertig- und Einzelteile').closest('li');
        const incomeCap = screen.getByText('Dienstleistung').closest('li');
        expect(unused?.textContent).toContain('❯');
        expect(used?.textContent).toContain('2');
        expect(expenseCap?.textContent).toContain('99+');
        expect(incomeCap?.textContent).toContain('999+');
    });

    it('renders the summed A/AV/WEB usage total verbatim (EUE-029)', () => {
        // [AUDIT-M6]/#198: the backend now sums A, AV and WEB for expense
        // kinds. A kind used only outside the A journal arrives with a count
        // > 0 and must not be shown as unused.
        renderPanel({
            ...reference,
            usage_counts: {
                expense: {'Wareneinkäufe': 3, 'Rohstoffe': 1, 'Fertig- und Einzelteile': 0},
                income: {'Dienstleistung': 0},
            },
        });

        expect(screen.getByText('Wareneinkäufe').closest('li')?.textContent).toContain('3');
        expect(screen.getByText('Rohstoffe').closest('li')?.textContent).toContain('1');
        expect(screen.getByText('Fertig- und Einzelteile').closest('li')?.textContent).toContain('❯');
        expect(screen.getByText('Dienstleistung').closest('li')?.textContent).toContain('❯');
    });

    it('omits the usage section for older payloads without usage_counts', () => {
        renderPanel({...reference, usage_counts: undefined});

        expect(screen.queryByText('Verwendungszähler')).not.toBeInTheDocument();
    });

    it('renders the basic allowance rate as a whole percentage, not its hundredth', () => {
        // Regression: the panel passed `rate_per_10000 / 100` to a formatter that
        // already expects basis points, so 15 % was displayed as "0,15 %".
        renderPanel();

        const paragraph = screen.getByRole('heading', {name: 'Grundfreibetrag'}).nextElementSibling;
        expect(paragraph).not.toBeNull();
        const text = ((paragraph as HTMLElement).textContent ?? '').replace(/\u00A0/g, ' ');

        expect(text).toContain('Bis 33.000,00 € Gewinn, 15,00 %');
        expect(text).toContain('höchstens 4.950,00 €');
        expect(text).not.toContain('0,15 %');
    });

    it('renders the catalog facts without duplicate React keys', () => {
        // Regression: the facts were keyed by their JSX label, which stringifies
        // to `[object Object]` — every card collided and React logged
        // "Encountered two children with the same key".
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            renderPanel();

            expect(screen.getAllByText('Ausgaben-Arten').length).toBeGreaterThan(0);
            expect(screen.getAllByText('Feiertage').length).toBeGreaterThan(0);
            expect(consoleError.mock.calls.map((call) => String(call[0])).filter(
                (message) => message.includes('same key'),
            )).toEqual([]);
        } finally {
            consoleError.mockRestore();
        }
    });
});
