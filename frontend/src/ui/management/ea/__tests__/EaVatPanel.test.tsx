import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { calculateEaVat, type EaVatResult } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaVatPanel from '../EaVatPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, calculateEaVat: vi.fn()};
});

const result: EaVatResult = {
    year: 2026,
    month: 1,
    kz: {
        '000': 100000,
        '016': null,
        '057': 0,
        '070': 0,
        '072': 0,
        '073': 0,
        '008': 0,
        '125': 0,
        zahllast: 1000,
    },
    erklaerung: [
        '1. Umsatzsteuervoranmeldung\nKennzahl 000: 1.000,00 €',
        '2. Umsatzsteuererklärung\nZahllast: 10,00 €',
    ],
};

function renderVatPanel(year = 2026, month = 1) {
    return renderWithProviders(<EaVatPanel year={year} month={month}/>);
}

describe('EaVatPanel declaration blocks', () => {
    it('renders both declaration blocks after a calculation', async () => {
        vi.mocked(calculateEaVat).mockResolvedValue(result);
        renderVatPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));

        expect(screen.getByRole('table', {name: 'Umsatzsteuer'})).toBeVisible();
        expect(screen.getByRole('heading', {name: 'Erklärungen'})).toBeVisible();
        expect(screen.getByRole('heading', {name: '1. Umsatzsteuervoranmeldung'})).toBeVisible();
        expect(screen.getByRole('heading', {name: '2. Umsatzsteuererklärung'})).toBeVisible();
        expect(screen.getByText(/Kennzahl 000: 1\.000,00 €/)).toBeVisible();
        expect(screen.getByText(/Zahllast: 10,00 €/)).toBeVisible();
    });

    it('renders structured declaration blocks with their server-supplied titles and text', async () => {
        vi.mocked(calculateEaVat).mockResolvedValue({
            ...result,
            erklaerung: {
                voranmeldung: {
                    key: 'voranmeldung',
                    title: '1. Umsatzsteuervoranmeldung',
                    text: 'Voranmeldungstext aus dem Regelkatalog',
                    zahllast_cents: 1000,
                },
                erklaerung: {
                    key: 'erklaerung',
                    title: '2. Umsatzsteuererklärung',
                    text: 'Erklärungstext aus dem Regelkatalog',
                    zahllast_cents: 1000,
                },
            },
        });
        renderVatPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));

        expect(screen.getByRole('heading', {name: 'Erklärungen'})).toBeVisible();
        expect(screen.getByRole('heading', {name: '1. Umsatzsteuervoranmeldung'})).toBeVisible();
        expect(screen.getByRole('heading', {name: '2. Umsatzsteuererklärung'})).toBeVisible();
        expect(screen.getByText('Voranmeldungstext aus dem Regelkatalog')).toBeVisible();
        expect(screen.getByText('Erklärungstext aus dem Regelkatalog')).toBeVisible();
    });

    it('omits the declaration section when the response has no blocks', async () => {
        vi.mocked(calculateEaVat).mockResolvedValue({...result, erklaerung: []});
        renderVatPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));

        expect(screen.queryByRole('heading', {name: 'Erklärungen'})).not.toBeInTheDocument();
    });
});

/** #220: cockpit year, field grouping and invalidation of an old result. */
describe('EaVatPanel Jahr, Gruppierung und Ergebnis-Invalidierung (#220)', () => {
    it('verwendet und zeigt das ausgewählte Wirtschaftsjahr statt einer festen 2026', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue({...result, year: 2027});
        renderVatPanel(2027);

        expect(screen.getByTestId('ea-vat-year')).toHaveTextContent('2027');
        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));

        expect(calculateEaVat).toHaveBeenCalledWith({
            year: 2027,
            month: 1,
            small_business_income_cents: null,
            reverse_charge_cents: null,
            ig_bases_cents: {'20': null, '10': null, '13': null, '49': null},
        });
    });

    it('gliedert die sieben Felder in Zeitraum, Umsatz und IG-Erwerb-Basen', () => {
        renderVatPanel();

        const sections = [
            ['Zeitraum', 'ea-vat-section-zeitraum'],
            ['Umsatz und Reverse Charge', 'ea-vat-section-umsatz'],
            ['IG-Erwerb-Basen', 'ea-vat-section-ig-erwerb'],
        ] as const;
        for (const [legend, testId] of sections) {
            const section = screen.getByTestId(testId);
            expect(section).toHaveTextContent(legend);
            expect(screen.getByRole('group', {name: legend})).toBe(section);
        }

        expect(within(screen.getByTestId('ea-vat-section-zeitraum')).getByRole('combobox', {name: 'Monat'})).toBeVisible();
        expect(within(screen.getByTestId('ea-vat-section-umsatz')).getByRole('textbox', {name: /Kleinunternehmer-Umsatz/})).toBeVisible();
        expect(within(screen.getByTestId('ea-vat-section-umsatz')).getByRole('textbox', {name: /Reverse Charge/})).toBeVisible();
        const bases = within(screen.getByTestId('ea-vat-section-ig-erwerb'));
        for (const label of ['IG-Erwerb 20 % (€)', 'IG-Erwerb 10 % (€)', 'IG-Erwerb 13 % (€)', 'IG-Erwerb 4,9 % (€)']) {
            expect(bases.getByRole('textbox', {name: label})).toBeVisible();
        }
    });

    it('markiert die Kennzahlen nach einer Eingabeänderung als veraltet', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue(result);
        renderVatPanel();

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));
        expect(screen.getByRole('heading', {name: 'Erklärungen'})).toBeVisible();
        expect(screen.queryByTestId('ea-vat-stale')).not.toBeInTheDocument();

        await userEvent.type(screen.getByRole('textbox', {name: /Kleinunternehmer-Umsatz/}), '1000');
        expect(screen.getByTestId('ea-vat-stale')).toHaveTextContent(/veraltet/);

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));
        expect(screen.queryByTestId('ea-vat-stale')).not.toBeInTheDocument();
    });

    it('markiert ein Ergebnis beim Wechsel des Wirtschaftsjahrs als veraltet', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue(result);
        const {rerender} = renderVatPanel(2026);

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));
        expect(screen.queryByTestId('ea-vat-stale')).not.toBeInTheDocument();

        rerender(<EaVatPanel year={2027} month={1}/>);
        expect(screen.getByTestId('ea-vat-year')).toHaveTextContent('2027');
        expect(screen.getByTestId('ea-vat-stale')).toHaveTextContent(/veraltet/);
    });
});

/** #254: the cockpit month seeds the editable calculation month. */
describe('EaVatPanel Monatskontext (#254)', () => {
    it('startet mit dem Cockpit-Monat in Auswahl, Überschrift und nächster Berechnung', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue({...result, month: 9});
        renderVatPanel(2026, 9);

        const month = screen.getByRole('combobox', {name: 'Monat'});
        expect(month).toHaveValue('9');
        expect(month).toHaveTextContent('September');
        expect(screen.getByTestId('ea-vat-month')).toHaveTextContent('September 2026');

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));
        expect(calculateEaVat).toHaveBeenCalledWith({
            year: 2026,
            month: 9,
            small_business_income_cents: null,
            reverse_charge_cents: null,
            ig_bases_cents: {'20': null, '10': null, '13': null, '49': null},
        });
    });

    it('ändert nur die nächste Berechnung, wenn der Monat im Formular gewechselt wird', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue({...result, month: 12});
        renderVatPanel(2026, 9);

        await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Monat'}), '12');
        expect(screen.getByTestId('ea-vat-month')).toHaveTextContent('Dezember 2026');
        expect(calculateEaVat).not.toHaveBeenCalled();

        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));
        expect(calculateEaVat).toHaveBeenCalledWith(expect.objectContaining({year: 2026, month: 12}));
    });

    it('übernimmt einen neuen Cockpit-Monat über den Remount-Schlüssel', () => {
        const {rerender} = renderWithProviders(<EaVatPanel key="2026-9" year={2026} month={9}/>);
        expect(screen.getByRole('combobox', {name: 'Monat'})).toHaveValue('9');

        rerender(<EaVatPanel key="2026-12" year={2026} month={12}/>);
        expect(screen.getByRole('combobox', {name: 'Monat'})).toHaveValue('12');
        expect(screen.getByTestId('ea-vat-month')).toHaveTextContent('Dezember 2026');
    });
});

/** AW-02: German euro text must parse to whole cents, never silently to null. */
describe('EaVatPanel German euro input (AW-02)', () => {
    it('parses 1.234,56 / 1.000 / 0,00 into 123456 / 100000 / 0 cents', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue(result);
        renderVatPanel();

        await userEvent.type(screen.getByRole('textbox', {name: /Kleinunternehmer-Umsatz/}), '1.234,56');
        await userEvent.type(screen.getByRole('textbox', {name: /Reverse Charge/}), '1.000');
        await userEvent.type(screen.getByRole('textbox', {name: 'IG-Erwerb 20 % (€)'}), '0,00');
        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));

        expect(calculateEaVat).toHaveBeenCalledWith(expect.objectContaining({
            small_business_income_cents: 123456,
            reverse_charge_cents: 100000,
            ig_bases_cents: {'20': 0, '10': null, '13': null, '49': null},
        }));
        // Blur formats a valid entry back to canonical German euro text.
        expect(screen.getByRole('textbox', {name: /Kleinunternehmer-Umsatz/})).toHaveValue('1.234,56');
        expect(screen.getByRole('textbox', {name: /Reverse Charge/})).toHaveValue('1.000,00');
    });

    it('shows a German error and sends nothing for invalid or negative input', async () => {
        vi.mocked(calculateEaVat).mockClear();
        vi.mocked(calculateEaVat).mockResolvedValue(result);
        renderVatPanel();

        const income = screen.getByRole('textbox', {name: /Kleinunternehmer-Umsatz/});
        await userEvent.type(income, 'abc');

        expect(screen.getByTestId('ea-vat-income-error')).toHaveTextContent(
            'Bitte einen Betrag in Euro angeben, z. B. 1.234,56.',
        );
        expect(income).toHaveAttribute('aria-invalid', 'true');
        expect(screen.getByRole('button', {name: 'Kennzahlen berechnen'})).toBeDisabled();
        await userEvent.click(screen.getByRole('button', {name: 'Kennzahlen berechnen'}));
        expect(calculateEaVat).not.toHaveBeenCalled();

        await userEvent.clear(income);
        await userEvent.type(income, '-5,00');
        expect(screen.getByTestId('ea-vat-income-error')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Kennzahlen berechnen'})).toBeDisabled();
        expect(calculateEaVat).not.toHaveBeenCalled();
    });
});
