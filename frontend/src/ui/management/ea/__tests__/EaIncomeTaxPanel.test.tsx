import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    calculateEaIncomeTax,
    useEaHelpTexts,
    type EaIncomeTaxResult,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaIncomeTaxPanel from '../EaIncomeTaxPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, calculateEaIncomeTax: vi.fn(), useEaHelpTexts: vi.fn()};
});

const pauschalen = {e40_code: '9215', e40_label: 'Arbeitsplatzpauschale', e39_code: null, e39_label: null};
const steuerbilanz = {
    betriebliche_einnahmen_cents: 100000,
    betriebliche_ausgaben_cents: 20000,
    gewinn_cents: 80000,
    steuerlicher_gewinn_cents: 68000,
    afa_cents: 5000,
    pauschalen,
};
const est_allocation = {
    total_income_cents: 1000000,
    tax_cents: 380800,
    employment_tax_cents: 129220,
    rental_tax_cents: 28000,
    business_tax_cents: 223580,
    due_cents: 230800,
    prepayment_cents: 10000,
    wage_tax_cents: 12000,
};

const result: EaIncomeTaxResult = {
    year: 2026,
    profit_cents: 100000,
    basic_allowance_cents: 10000,
    taxable_cents: 90000,
    income_tax_cents: 15000,
    tax_free_threshold_cents: 12000,
    stages: [{from_cents: 0, to_cents: null, rate_per_10000: 2000}],
    kz: {'245': 100000, '260': 15000, U13: 1000, U26: 2000, E39: 30000, E40: 40000},
    steuerbilanz,
    est_allocation,
};

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function renderPanel(e1ByCode?: EaIncomeTaxResult['e1_by_code'], profitCents = 100000, year?: number, month?: number) {
    vi.mocked(useEaHelpTexts).mockReturnValue(swrResult<ReturnType<typeof useEaHelpTexts>>({help: []}));
    return renderWithProviders(
        <EaIncomeTaxPanel year={year} month={month} defaultProfitCents={profitCents} e1ByCode={e1ByCode}/>,
    );
}

describe('EaIncomeTaxPanel completion controls', () => {
    it('updates the untouched profit from the selected year and keeps an edited value', async () => {
        const user = userEvent.setup();
        const view = renderPanel(undefined, 123456, 2026);
        const profit = screen.getByRole('textbox', {name: 'Gewinn (€)'});

        expect(profit).toHaveValue('1.234,56');
        expect(screen.getByTestId('ea-income-tax-year')).toHaveTextContent('2026');

        view.rerender(
            <EaIncomeTaxPanel year={2027} defaultProfitCents={100000} />,
        );
        expect(profit).toHaveValue('1.000,00');
        expect(screen.getByTestId('ea-income-tax-year')).toHaveTextContent('2027');

        await user.clear(profit);
        await user.type(profit, '900,00');
        view.rerender(
            <EaIncomeTaxPanel year={2028} defaultProfitCents={200000} />,
        );
        expect(profit).toHaveValue('900,00');
    });

    it('offers six German Rechenmodus options and sends every completed input', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel(undefined, 100000, 2027);

        const selector = screen.getByRole('combobox', {name: 'Rechenmodus'});
        expect(selector).toHaveValue('total');
        expect(within(selector).getByRole('option', {name: 'Gesamt'})).toBeVisible();
        expect(within(selector).getByRole('option', {name: 'Nur Betrieb'})).toBeVisible();
        expect(within(selector).getByRole('option', {name: 'Nur Vermietung'})).toBeVisible();
        expect(within(selector).getByRole('option', {name: 'Prognose'})).toBeVisible();
        expect(within(selector).getByRole('option', {name: 'Nur Bruttolohn'})).toBeVisible();
        expect(within(selector).getByRole('option', {name: 'Nur andere Gewinne'})).toBeVisible();

        await userEvent.selectOptions(selector, 'business');
        await userEvent.type(screen.getByRole('textbox', {name: 'Bruttolohn/des Einkommens (KZ 245)'}), '1000');
        await userEvent.type(screen.getByRole('textbox', {name: 'Bezahlte Lohnsteuer (KZ 260)'}), '200');
        await userEvent.type(screen.getByRole('textbox', {name: 'Einkommensteuer-Vorauszahlung'}), '100');
        await userEvent.type(screen.getByRole('textbox', {name: 'Ergonomisches Mobiliar (E39)'}), '100');
        await userEvent.type(screen.getByRole('textbox', {name: 'Arbeitsplatzpauschale (E40)'}), '500');
        await userEvent.type(screen.getByRole('textbox', {name: 'Arbeitszimmer (KZ 9275)'}), '50');
        await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Prognose'}), 'ja');
        await userEvent.type(screen.getByRole('textbox', {name: 'Prognose des Betriebsergebnisses (€)'}), '250');
        await userEvent.type(screen.getByRole('textbox', {name: 'Prognose des Vermietungsergebnisses (€)'}), '30');
        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(calculateEaIncomeTax).toHaveBeenCalledWith(100000, {
            mode: 'business',
            year: 2027,
            employment_income_cents: 100000,
            wage_tax_cents: 20000,
            prepayment_cents: 10000,
            ergonomisches_mobiliar_cents: 10000,
            arbeitsplatzpauschale_cents: 50000,
            arbeitszimmer_cents: 5000,
            prognose: true,
            business_forecast_cents: 25000,
            rental_forecast_cents: 3000,
        });
    });

    it('omits empty inputs and sends a Nein prognose explicitly', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel();

        await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Rechenmodus'}), 'gross_wage');
        await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Prognose'}), 'nein');
        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(calculateEaIncomeTax).toHaveBeenCalledWith(100000, {
            mode: 'gross_wage',
            prognose: false,
            year: 2026,
        });
    });

    it('validates E40 and E39 inline before sending', async () => {
        vi.mocked(calculateEaIncomeTax).mockClear();
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel();

        const workplace = screen.getByRole('textbox', {name: 'Arbeitsplatzpauschale (E40)'});
        const ergonomics = screen.getByRole('textbox', {name: 'Ergonomisches Mobiliar (E39)'});
        const button = screen.getByRole('button', {name: 'Steuer berechnen'});

        await userEvent.type(workplace, '24');
        expect(screen.getByText('Für E40 sind 25 € bis 1.200 € erlaubt.')).toBeVisible();
        expect(button).toBeDisabled();

        await userEvent.clear(workplace);
        await userEvent.type(workplace, '1201');
        expect(screen.getByText('Für E40 sind 25 € bis 1.200 € erlaubt.')).toBeVisible();

        await userEvent.clear(workplace);
        await userEvent.type(workplace, '25');
        expect(screen.queryByText('Für E40 sind 25 € bis 1.200 € erlaubt.')).not.toBeInTheDocument();

        await userEvent.type(ergonomics, '301');
        expect(screen.getByText('Für E39 sind 0 € bis 300 € erlaubt.')).toBeVisible();
        expect(button).toBeDisabled();

        await userEvent.clear(ergonomics);
        await userEvent.type(ergonomics, '300');
        expect(button).toBeEnabled();
        expect(calculateEaIncomeTax).not.toHaveBeenCalled();
    });

    it('renders the additional KZ values and the Steuerbilanz after a calculation', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(screen.getByRole('heading', {name: 'Weitere Kennzahlen'})).toBeVisible();
        expect(screen.getByText('Kennzahl 245')).toBeVisible();
        expect(screen.getByText('Kennzahl U13')).toBeVisible();
        expect(screen.getByText('Kennzahl E39 (Ergonomisches Mobiliar)')).toBeVisible();
        expect(screen.getByRole('heading', {name: 'Steuerbilanz'})).toBeVisible();
        expect(screen.getByText('Betriebliche Einnahmen')).toBeVisible();
        expect(screen.getByText('Betriebliche Ausgaben')).toBeVisible();
        expect(screen.getByRole('heading', {name: 'Einordnung der Pauschalen'})).toBeVisible();
        expect(screen.getByText(/E1A 9215: Arbeitsplatzpauschale/)).toBeVisible();
    });

    it('shows the EUE-101/102 warnings from the response next to the Pauschalen', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue({
            ...result,
            steuerbilanz: {
                ...steuerbilanz,
                pauschalen: {
                    ...pauschalen,
                    e40_warning: 'Großes Arbeitsplatzpauschale (9217)',
                    e39_warning: 'Wert löschen (wegen 9217 große Pauschale) →',
                },
            },
        });
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(screen.getByText('Großes Arbeitsplatzpauschale (9217)')).toBeVisible();
        expect(screen.getByText('Wert löschen (wegen 9217 große Pauschale) →')).toBeVisible();
    });

    it('shows the EUE-103 allocation with the pinned German U-code labels', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(screen.getByRole('heading', {name: 'Aufteilung der Einkommensteuer'})).toBeVisible();
        const expectations: Array<[string, string, string]> = [
            ['U23', 'Endsteuer', '3.808,00'],
            ['U27', 'Lohnsteueranteil', '1.292,20'],
            ['U25', 'Vermietungsanteil', '280,00'],
            ['U24', 'Betriebsanteil', '2.235,80'],
            ['U29', 'Zahllast', '2.308,00'],
        ];
        for (const [code, label, amount] of expectations) {
            const row = screen.getByText(label).closest('tr');
            expect(row).not.toBeNull();
            expect(row).toHaveTextContent(code);
            expect(row).toHaveTextContent(amount);
        }
    });

    it('renders the tariff stage rate as a whole percentage, not its hundredth', async () => {
        // Regression: the row passed `rate_per_10000 / 100` to a formatter that
        // already expects basis points, so 20 % was displayed as "0,20 %".
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        const stageRow = screen.getByText('offen').closest('tr');
        expect(stageRow).not.toBeNull();
        const text = ((stageRow as HTMLElement).textContent ?? '').replace(/\u00A0/g, ' ');

        expect(text).toContain('20,00 %');
        expect(text).not.toContain('0,20 %');
    });

    it('shows an empty Betriebsanteil in the Bruttolohn mode', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue({
            ...result,
            est_allocation: {...est_allocation, business_tax_cents: null},
        });
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        const row = screen.getByText('Betriebsanteil').closest('tr');
        expect(row).not.toBeNull();
        expect(within(row as HTMLElement).getByText('—')).toBeVisible();
    });

    it('renders grouped E1A/E1B rows from the tax response when month data is absent', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue({
            ...result,
            e1a_e1b: {E1A: {'9130': 5000}, E1B: {'9500': 3000}},
        });
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(screen.getByRole('heading', {name: 'E1A/E1B je Kennzahl'})).toBeVisible();
        expect(screen.getByText('E1A 9130')).toBeVisible();
        expect(screen.getByText('E1B 9500')).toBeVisible();
    });

    it('renders E1A/E1B rows from the month data without a calculation', () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel({'9040': {income_cents: 50000, expense_cents: 0}, 'E1B 9460': {income_cents: 20000, expense_cents: 0}});

        expect(screen.getByRole('heading', {name: 'E1A/E1B je Kennzahl'})).toBeVisible();
        expect(screen.getByTestId('ea-e1-row-E1A-9040')).toHaveTextContent('E1A 9040');
        expect(screen.getByTestId('ea-e1-row-E1B-9460')).toHaveTextContent('E1B 9460');
        expect(screen.queryByRole('heading', {name: 'Weitere Kennzahlen'})).not.toBeInTheDocument();
    });

    // AW-12: die E1-Tabelle trägt ihren Zeitraum; der Tarif folgt dem Jahr.
    it('labels the E1 table with its period and the tariff with the year (AW-12)', () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel({'9040': {income_cents: 50000, expense_cents: 0}}, 100000, 2027, 5);

        expect(screen.getByRole('heading', {name: 'E1A/E1B je Kennzahl — Mai 2027'})).toBeVisible();
        expect(screen.getByText(/gepinnten Tarif 2027/)).toBeVisible();
    });

    it('shows both sides and a signed, coloured saldo for the grouped additive payload', () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel({
            E1A: {
                '9040': {income_cents: 7505, expense_cents: 0},
                '9230': {income_cents: 0, expense_cents: 12000},
            },
            E1B: {'9460': {income_cents: 20000, expense_cents: 5000}},
        });

        const income = within(screen.getByTestId('ea-e1-row-E1A-9040')).getAllByRole('cell');
        expect(income[1]).toHaveTextContent('75,05');
        expect(income[2]).toHaveTextContent('—');
        expect(income[3]).toHaveTextContent('+75,05');
        expect(income[3]).toHaveClass('text-emerald-700');

        const expense = within(screen.getByTestId('ea-e1-row-E1A-9230')).getAllByRole('cell');
        expect(expense[1]).toHaveTextContent('—');
        expect(expense[2]).toHaveTextContent('120,00');
        expect(expense[3]).toHaveTextContent('-120,00');
        expect(expense[3]).toHaveClass('text-rose-700');

        const rental = within(screen.getByTestId('ea-e1-row-E1B-9460')).getAllByRole('cell');
        expect(rental[3]).toHaveTextContent('+150,00');
    });
});

/** #219: structure, required profit and invalidation of an old result. */
describe('EaIncomeTaxPanel Formulargliederung und Ergebnis-Invalidierung (#219)', () => {
    it('gliedert die elf Eingaben in benannte Abschnitte und stellt die Aktion ans Ende', () => {
        const {container} = renderPanel();

        const sections = [
            ['Grundlagen', 'ea-income-tax-section-basics'],
            ['Einkommen und Lohnsteuer', 'ea-income-tax-section-employment'],
            ['Pauschalen und Arbeitszimmer', 'ea-income-tax-section-allowances'],
            ['Prognosewerte', 'ea-income-tax-section-forecast'],
        ] as const;
        for (const [legend, testId] of sections) {
            const section = screen.getByTestId(testId);
            expect(section).toHaveTextContent(legend);
            expect(screen.getByRole('group', {name: legend})).toBe(section);
        }

        const button = screen.getByRole('button', {name: 'Steuer berechnen'});
        const controls = Array.from(container.querySelectorAll('input, select, button'));
        expect(controls.indexOf(button)).toBe(controls.length - 1);
    });

    it('behandelt einen leeren Gewinn als fehlende Pflichtangabe und blockiert die Berechnung', async () => {
        vi.mocked(calculateEaIncomeTax).mockClear();
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel(undefined, 0);

        const profit = screen.getByRole('textbox', {name: /Gewinn \(€\)/});
        expect(profit).toHaveValue('');
        expect(screen.getByTestId('ea-income-tax-profit-error')).toHaveTextContent('Bitte den Gewinn angeben.');
        expect(profit).toHaveAttribute('aria-invalid', 'true');

        const button = screen.getByRole('button', {name: 'Steuer berechnen'});
        expect(button).toBeDisabled();
        await userEvent.click(button);
        expect(calculateEaIncomeTax).not.toHaveBeenCalled();

        await userEvent.type(profit, '1000');
        expect(screen.queryByTestId('ea-income-tax-profit-error')).not.toBeInTheDocument();
        expect(button).toBeEnabled();
    });

    it('markiert ein berechnetes Ergebnis nach einer Eingabeänderung als veraltet', async () => {
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        renderPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));
        expect(screen.getByRole('heading', {name: 'Weitere Kennzahlen'})).toBeVisible();
        expect(screen.queryByTestId('ea-income-tax-stale')).not.toBeInTheDocument();

        await userEvent.type(screen.getByRole('textbox', {name: 'Ergonomisches Mobiliar (E39)'}), '100');
        expect(screen.getByTestId('ea-income-tax-stale')).toHaveTextContent(/veraltet/);
        expect(screen.getByRole('heading', {name: 'Weitere Kennzahlen'})).toBeVisible();

        await userEvent.click(screen.getByRole('button', {name: 'Steuer berechnen'}));
        expect(screen.queryByTestId('ea-income-tax-stale')).not.toBeInTheDocument();
    });
});

/** AW-02: German euro text parses to whole cents; invalid is a visible error. */
describe('EaIncomeTaxPanel German euro input (AW-02)', () => {
    it('prefills the profit with formatGermanEuroInput and parses 1.234,56 / 1.000 / 0,00 to cents', async () => {
        vi.mocked(calculateEaIncomeTax).mockClear();
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        const user = userEvent.setup();
        renderPanel(undefined, 123456);

        const profit = screen.getByRole('textbox', {name: /Gewinn \(€\)/});
        expect(profit).toHaveValue('1.234,56');

        await user.clear(profit);
        await user.type(profit, '1.234,56');
        await user.type(screen.getByRole('textbox', {name: 'Bruttolohn/des Einkommens (KZ 245)'}), '1.000');
        await user.type(screen.getByRole('textbox', {name: 'Bezahlte Lohnsteuer (KZ 260)'}), '0,00');
        await user.click(screen.getByRole('button', {name: 'Steuer berechnen'}));

        expect(calculateEaIncomeTax).toHaveBeenCalledWith(123456, expect.objectContaining({
            employment_income_cents: 100000,
            wage_tax_cents: 0,
        }));
        expect(profit).toHaveValue('1.234,56');
        expect(screen.getByRole('textbox', {name: 'Bezahlte Lohnsteuer (KZ 260)'})).toHaveValue('0,00');
    });

    it('shows a German inline error on other money fields and sends nothing when invalid (AW-11)', async () => {
        vi.mocked(calculateEaIncomeTax).mockClear();
        vi.mocked(calculateEaIncomeTax).mockResolvedValue(result);
        const user = userEvent.setup();
        renderPanel();

        const employment = screen.getByRole('textbox', {name: 'Bruttolohn/des Einkommens (KZ 245)'});
        await user.type(employment, 'abc');

        expect(screen.getByText('Bitte einen gültigen Betrag eingeben.')).toBeVisible();
        expect(employment).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByRole('button', {name: 'Steuer berechnen'})).toBeDisabled();
        await user.click(screen.getByRole('button', {name: 'Steuer berechnen'}));
        expect(calculateEaIncomeTax).not.toHaveBeenCalled();

        await user.clear(employment);
        await user.type(employment, '-5,00');
        expect(screen.getByText('Bitte einen gültigen Betrag eingeben.')).toBeVisible();
        expect(calculateEaIncomeTax).not.toHaveBeenCalled();
    });
});

/** #178 (UX-14): the two-part KZ badge must not break out of its pill. */
describe('EaIncomeTaxPanel KZ-Badge (#178)', () => {
    it('hält die mehrteilige Kennzahl im nicht schrumpfenden Badge und lässt das Label umbrechen', () => {
        renderPanel();

        const badge = screen.getByTestId('ea-kz-workplace');
        expect(badge).toHaveTextContent('9215 / 9217');
        expect(badge).toHaveClass('whitespace-nowrap', 'shrink-0');

        const label = badge.closest('.label-text');
        expect(label).not.toBeNull();
        expect(label).toHaveClass('flex-wrap', 'min-w-0');
    });
});
