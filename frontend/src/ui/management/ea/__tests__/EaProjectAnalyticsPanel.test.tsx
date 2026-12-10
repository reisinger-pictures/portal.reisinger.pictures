import {describe, expect, it, vi} from 'vitest';
import {screen, within} from '@testing-library/react';
import {
    useEaProjectAnalytics,
    type EaProjectAnalytics,
    type EaProjectAnalyticsCheck,
    type EaProjectAnalyticsMonth,
    type EaProjectAnalyticsRow,
} from '../../../../logic/useEa';
import {renderWithProviders} from '../../../../test-setup';
import EaProjectAnalyticsPanel from '../EaProjectAnalyticsPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaProjectAnalytics: vi.fn()};
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

type CellValues = Omit<EaProjectAnalyticsMonth, 'month'>;

function monthsWith(month: number, values: CellValues): EaProjectAnalyticsMonth[] {
    return Array.from({length: 12}, (_, index) => ({
        month: index + 1,
        income_cents: index + 1 === month ? values.income_cents : 0,
        expense_cents: index + 1 === month ? values.expense_cents : 0,
        hours_minutes: index + 1 === month ? values.hours_minutes : 0,
        result_cents: index + 1 === month ? values.result_cents : 0,
        result_per_hour_cents: index + 1 === month ? values.result_per_hour_cents : null,
    }));
}

const alphaValues: CellValues = {
    income_cents: 100000,
    expense_cents: 40000,
    hours_minutes: 180,
    result_cents: 60000,
    result_per_hour_cents: 333,
};
const betaValues: CellValues = {
    income_cents: 50000,
    expense_cents: 20000,
    hours_minutes: 0,
    result_cents: 30000,
    result_per_hour_cents: null,
};

const projects: EaProjectAnalyticsRow[] = [
    {project: 'Projekt Alpha', months: monthsWith(1, alphaValues), totals: alphaValues},
    {project: 'Projekt Beta', months: monthsWith(2, betaValues), totals: betaValues},
];

const checks: EaProjectAnalyticsCheck[] = [
    {code: 'P121-INCOME', ok: true, message: 'Einnahmen OK', hint: '💡 Keine Maßnahme nötig.'},
    {code: 'P121-EXPENSE', ok: true, message: 'Ausgaben OK', hint: '💡 Keine Maßnahme nötig.'},
    {code: 'P121-HOURS', ok: true, message: 'Stunden OK', hint: '💡 Keine Maßnahme nötig.'},
];

function analytics(overrides: Partial<EaProjectAnalytics> = {}): EaProjectAnalytics {
    return {
        year: 2026,
        projects,
        month_totals: Array.from({length: 12}, (_, index) => ({
            month: index + 1,
            income_cents: index === 0 ? 100000 : index === 1 ? 50000 : 0,
            expense_cents: index === 0 ? 40000 : index === 1 ? 20000 : 0,
            hours_minutes: index === 0 ? 180 : 0,
            result_cents: index === 0 ? 60000 : index === 1 ? 30000 : 0,
        })),
        totals: {
            income_cents: 150000,
            expense_cents: 60000,
            hours_minutes: 180,
            result_cents: 90000,
            result_per_hour_cents: 500,
        },
        undistributed_hours_minutes: 60,
        prior_year_afa_cents: 12345,
        sv_excluded_cents: 9999,
        checks,
        match: true,
        ...overrides,
    };
}

function renderPanel(data: EaProjectAnalytics = analytics()) {
    vi.mocked(useEaProjectAnalytics).mockReturnValue(swrResult(data));
    return renderWithProviders(<EaProjectAnalyticsPanel year={2026}/>);
}

describe('EaProjectAnalyticsPanel', () => {
    it('renders the project × month values, reconciliation and AfA/SV summary', () => {
        renderPanel();

        const panel = screen.getByTestId('ea-project-analytics-panel');
        expect(within(panel).getByRole('heading', {name: /Projekte-Auswertung/})).toBeVisible();
        expect(within(panel).getByRole('columnheader', {name: 'Projekt'})).toBeVisible();
        expect(within(panel).getByRole('columnheader', {name: 'Jän'})).toBeVisible();
        expect(within(panel).getByRole('columnheader', {name: 'Dez'})).toBeVisible();
        expect(within(panel).getByRole('columnheader', {name: 'Euro pro Stunde'})).toBeVisible();

        const january = within(panel).getByTestId('ea-project-cell-Projekt Alpha-1');
        expect(within(january).getByText('1.000,00 €')).toBeVisible();
        expect(within(january).getByText('400,00 €')).toBeVisible();
        expect(within(january).getByText('180 Min.')).toBeVisible();
        expect(within(january).getByText('600,00 €')).toBeVisible();

        const february = within(panel).getByTestId('ea-project-cell-Projekt Beta-2');
        expect(within(february).getByText('500,00 €')).toBeVisible();
        expect(within(february).getByText('200,00 €')).toBeVisible();
        expect(within(february).getByText('300,00 €')).toBeVisible();

        expect(within(panel).getByText(/✓✓ Abgleich Projekte: alle berücksichtigten Buchungen und Stunden/)).toBeVisible();
        expect(within(panel).getByText(/^Vorjahres-AfA/)).toBeVisible();
        expect(within(panel).getByText('123,45 €')).toBeVisible();
        expect(within(panel).getByText(/^SV-Bereinigung/)).toBeVisible();
        expect(within(panel).getByText('99,99 €')).toBeVisible();
        expect(within(panel).getByText(/Stunden ohne Projekt/)).toBeVisible();
        expect(within(panel).getByText('60 Min.')).toBeVisible();
        expect(within(panel).getByText(/keinem Projekt zuordnen/)).toBeVisible();
    });

    it('renders euro per hour values, keeps null as dash and formats the total row', () => {
        const gammaValues: CellValues = {...alphaValues, result_per_hour_cents: 27};
        renderPanel(analytics({
            projects: [
                {
                    project: 'Projekt Gamma',
                    months: monthsWith(1, gammaValues),
                    totals: gammaValues,
                },
                {
                    project: 'Projekt Beta',
                    months: monthsWith(2, betaValues),
                    totals: betaValues,
                },
            ],
        }));

        const panel = screen.getByTestId('ea-project-analytics-panel');
        const table = within(panel).getByRole('table', {name: 'Projekte-Auswertung (EUE-121)'});
        expect(within(table).getByRole('columnheader', {name: 'Euro pro Stunde'})).toBeVisible();

        const gamma = within(panel).getByTestId('ea-project-row-Projekt Gamma');
        expect(within(gamma).getByText('16,20 €/h')).toBeVisible();
        expect(within(gamma).queryByText('27')).toBeNull();

        const beta = within(panel).getByTestId('ea-project-row-Projekt Beta');
        expect(within(beta).getByText('—')).toBeVisible();

        const totalRow = within(table).getAllByRole('rowgroup')[2];
        expect(within(totalRow).getByText('300,00 €/h')).toBeVisible();
    });

    // #258: "alle Buchungen" was wrong while the footnote excludes KZ 9225.
    it('nennt nur die berücksichtigten Buchungen und erklärt den 9225-Ausschluss im Status (#258)', () => {
        renderPanel(analytics({sv_excluded_cents: 15540}));

        const panel = screen.getByTestId('ea-project-analytics-panel');
        const status = within(panel).getByRole('status');
        expect(status).toHaveTextContent('alle berücksichtigten Buchungen und Stunden sind erfasst');
        expect(status).toHaveTextContent('Die SV-Bereinigung (KZ 9225) ist nicht in der Projektsumme enthalten.');
        expect(status).not.toHaveTextContent('alle Buchungen und Stunden');
        // Der bezifferte Ausschluss bleibt sichtbar und passt zur Fußnote.
        expect(within(panel).getByText('155,40 €')).toBeVisible();
        expect(within(panel).getByText(/Gebuchte 9225-Beiträge werden außer im UV-Modus/)).toBeVisible();
    });

    it('nennt den 9225-Ausschluss nicht, wenn im UV-Modus nichts ausgeschlossen ist (#258)', () => {
        renderPanel(analytics({sv_excluded_cents: 0}));

        const status = within(screen.getByTestId('ea-project-analytics-panel')).getByRole('status');
        expect(status).toHaveTextContent('alle berücksichtigten Buchungen und Stunden sind erfasst');
        expect(status).not.toHaveTextContent('SV-Bereinigung (KZ 9225) ist nicht in der Projektsumme enthalten');
    });

    it('shows the deviation message when a check fails', () => {
        renderPanel(analytics({
            match: false,
            checks: [
                {code: 'P121-EXPENSE', ok: false, message: '⚠ Ausgaben fehlen.', hint: '💡 Bitte prüfen.'},
            ],
        }));

        expect(screen.getByText(/Δ Abweichung Projekte/)).toBeVisible();
        expect(screen.getByText(/Ausgaben fehlen/)).toBeVisible();
    });

    // AW-09/AW-10/AW-16: named share, screen-reader cell sentence, dash on empty total.
    it('names the income share, describes cells in text and shows a dash on an empty total', () => {
        renderPanel();

        const panel = screen.getByTestId('ea-project-analytics-panel');
        expect(within(panel).getByRole('columnheader', {name: 'Anteil an den Einnahmen'})).toBeVisible();

        const january = within(panel).getByTestId('ea-project-cell-Projekt Alpha-1');
        const srText = january.querySelector('.sr-only')?.textContent ?? '';
        expect(srText).toMatch(/Einnahmen 1\.000,00/);
        expect(srText).toMatch(/Ausgaben 400,00/);
        expect(srText).toMatch(/Stunden 180 Min\./);
        expect(srText).toMatch(/Ergebnis 600,00/);
    });

    it('shows a dash instead of 0,0 %/100,0 % when there are no income totals (AW-16)', () => {
        const zeroCell: CellValues = {
            income_cents: 0,
            expense_cents: 0,
            hours_minutes: 0,
            result_cents: 0,
            result_per_hour_cents: null,
        };
        renderPanel(analytics({
            projects: [{project: 'Projekt Leer', months: monthsWith(1, zeroCell), totals: zeroCell}],
            month_totals: monthsWith(1, zeroCell),
            totals: {...zeroCell, result_per_hour_cents: null},
        }));

        const panel = screen.getByTestId('ea-project-analytics-panel');
        expect(within(panel).queryByText('0,0 %')).not.toBeInTheDocument();
        expect(within(panel).queryByText('100,0 %')).not.toBeInTheDocument();
        expect(within(panel).getByTestId('ea-project-row-Projekt Leer')).toHaveTextContent('—');
    });

    it('renders the empty state without a table when there is no data', () => {
        renderPanel(analytics({projects: [], match: true}));

        expect(screen.getByText(/Noch keine Buchungen oder Stunden für die Projekte-Auswertung/)).toBeVisible();
        expect(screen.queryByRole('table')).toBeNull();
    });
});
