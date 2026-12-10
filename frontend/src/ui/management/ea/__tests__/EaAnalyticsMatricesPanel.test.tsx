import {beforeEach, describe, expect, it, vi} from 'vitest';
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    saveEaPaymentOpeningBalances,
    type EaTypeMatrixExtended,
} from '../../../../logic/eaPaymentBalancesApi';
import {
    useEaExpenseTypeAnalytics,
    useEaIncomeTypeAnalytics,
    useEaPaymentReconciliation,
} from '../../../../logic/useEa';
import {usePermissions, type Permissions} from '../../../../logic/usePermissions';
import {renderWithProviders} from '../../../../test-setup';
import EaAnalyticsMatricesPanel from '../EaAnalyticsMatricesPanel';

// #168: das Startsaldi-Formular liest die Rolle; Vorgabe ist der Super-Admin.
vi.mock('../../../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

function permissions(isSuperAdmin: boolean): Permissions {
    return {
        isStaff: true,
        isSuperAdmin,
        isAdmin: isSuperAdmin,
        isPhotographer: false,
        isOrgAdmin: false,
        canEditMetadata: false,
        isPowerUser: false,
        canAccessB2BFeatures: true,
        canAccessProjectsBoard: isSuperAdmin,
        canAccessProductionBoard: isSuperAdmin,
        showOrgsSection: true,
        showCRM: true,
        showInvoicing: true,
        showPayouts: isSuperAdmin,
    };
}

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaIncomeTypeAnalytics: vi.fn(),
        useEaExpenseTypeAnalytics: vi.fn(),
        useEaPaymentReconciliation: vi.fn(),
    };
});

vi.mock('../../../../logic/eaPaymentBalancesApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/eaPaymentBalancesApi')>();
    return {
        ...actual,
        saveEaPaymentOpeningBalances: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const incomeMatrix: EaTypeMatrixExtended = {
    year: 2026,
    kind: 'income',
    types: [
        {type: 'Dienstleistung', months: {1: 100000, 2: 100000}, total_cents: 200000},
        {type: 'Miete', months: {1: 50000}, total_cents: 50000},
    ],
    month_totals: {1: 150000, 2: 100000},
    total_cents: 250000,
    booked_cents: 250000,
    delta_cents: 0,
    match: true,
    month_checks: [
        {month: 1, match: true},
        {month: 2, match: false, delta_cents: -500},
    ],
};

const expenseMatrix: EaTypeMatrixExtended = {
    year: 2026,
    kind: 'expense',
    types: [
        {
            type: 'Software',
            months: {1: 20000},
            total_cents: 20000,
            sources: {A: 10000, AV: 5000, WEB: 3000, FR: 2000},
        },
        {type: 'Reisen (FR)', months: {1: 2000}, total_cents: 2000},
    ],
    month_totals: {1: 22000},
    total_cents: 22000,
    booked_cents: 27000,
    delta_cents: -5000,
    match: false,
};

// Spiegelt die Felder von `EaAnalyticsController::paymentReconciliation()`:
// `in_cents`/`out_cents` sind die Bruttoflüsse; SOLL und Delta gibt es #190
// getrennt für die Einnahmen- (E) und Ausgabenseite (A), monatlich je Zelle.
const paymentData = {
    year: 2026,
    methods: [
        {
            method: 'Bar',
            opening_balance_cents: 10000,
            closing_balance_cents: 90000,
            soll_income_cents: 100000,
            soll_expense_cents: 20000,
            income_delta_cents: 0,
            expense_delta_cents: 0,
            correction_cents: -5000,
            status: '✓✓',
            months: [{
                month: 1,
                in_cents: 100000,
                out_cents: 20000,
                correction_cents: -5000,
                soll_income_cents: 100000,
                soll_expense_cents: 20000,
                income_delta_cents: 0,
                expense_delta_cents: 0,
                balance_cents: 90000,
                closing_cents: 90000,
                status: '✓✓',
            }],
        },
        {
            method: 'Bankkonto',
            opening_balance_cents: null,
            closing_balance_cents: 50000,
            soll_income_cents: 61234,
            soll_expense_cents: 10500,
            income_delta_cents: -1234,
            expense_delta_cents: -500,
            correction_cents: 0,
            status: 'E-Fehler Δ -12,34 € · A-Fehler Δ -5,00 €',
            months: [{
                month: 1,
                in_cents: 60000,
                out_cents: 10000,
                correction_cents: 0,
                soll_income_cents: 60000,
                soll_expense_cents: 10000,
                income_delta_cents: -1234,
                expense_delta_cents: -500,
                closing_cents: 50000,
                status: 'E-Fehler Δ -12,34 € · A-Fehler Δ -5,00 €',
            }],
        },
        {
            method: 'Ohne Zahlart',
            opening_balance_cents: null,
            closing_balance_cents: 0,
            soll_income_cents: null,
            soll_expense_cents: null,
            income_delta_cents: null,
            expense_delta_cents: null,
            correction_cents: 0,
            status: '',
            months: [{
                month: 1, in_cents: 3000, out_cents: 0, closing_cents: 3000,
                soll_income_cents: null, soll_expense_cents: null,
                income_delta_cents: null, expense_delta_cents: null, status: '',
            }],
        },
    ],
};

describe('EaAnalyticsMatricesPanel', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(saveEaPaymentOpeningBalances).mockResolvedValue(undefined);
    });

    function renderPanel(isSuperAdmin = true) {
        vi.mocked(useEaIncomeTypeAnalytics).mockReturnValue(swrResult(incomeMatrix));
        vi.mocked(useEaExpenseTypeAnalytics).mockReturnValue(swrResult(expenseMatrix));
        vi.mocked(useEaPaymentReconciliation).mockReturnValue(swrResult(paymentData));
        vi.mocked(usePermissions).mockReturnValue(permissions(isSuperAdmin));
        return renderWithProviders(<EaAnalyticsMatricesPanel year={2026}/>);
    }

    it('renders the income/expense matrices with shares, ✓✓/Δ reconciliation, FR row and monthly ✓ status', () => {
        renderPanel();

        expect(screen.getByText('Einnahmen nach Art (BE-ART)')).toBeVisible();
        expect(screen.getByText('Ausgaben nach Art (BA-ART)')).toBeVisible();
        expect(screen.getByText('Reisen (FR)')).toBeVisible();

        // 200.000 / 250.000 = 80,0 %; 50.000 / 250.000 = 20,0 % (eine Stelle).
        expect(screen.getByText('80,0 %')).toBeVisible();
        expect(screen.getByText('20,0 %')).toBeVisible();
        expect(screen.getByText(/✓✓ Abgleich mit dem Journal/)).toBeVisible();
        expect(screen.getByText(/Δ Abweichung zum Journal/)).toBeVisible();

        // BA-ART zeigt die Herkunft A/AV/WEB/FR inklusive FR.
        expect(screen.getByText(/FR 20,00\s*€/)).toBeVisible();

        // Der monatliche Abgleich stammt aus der API, nicht aus einer Browser-Summe.
        expect(screen.getByText('Abgleich je Monat')).toBeVisible();
        expect(screen.getByText(/Fehler \(Δ -5,00\s*€\)/)).toBeVisible();
        expect(screen.getByRole('table', {name: 'Einnahmen nach Art (BE-ART)'})).toBeVisible();
        expect(screen.getByRole('table', {name: 'Ausgaben nach Art (BA-ART)'})).toBeVisible();
    });

    it('renders separate E/A SOLL values, deltas and statuses in the ZA table', () => {
        renderPanel();

        expect(screen.getByRole('table', {name: 'Zahlungsabgleich je Zahlungsart'})).toBeVisible();
        expect(screen.getByText('Zahlungsart (ZA)')).toBeVisible();
        expect(screen.getAllByText('Z / A · SE / SA / K').length).toBe(12);
        expect(screen.getByText('SOLL E/A')).toBeVisible();
        expect(screen.getByText('Korrektur')).toBeVisible();

        const bar = screen.getByText('Bar').closest('tr');
        expect(bar).not.toBeNull();
        const row = within(bar as HTMLElement);
        expect(row.getByText(/SE 1\.000,00\s*€ · SA 200,00\s*€ · K -50,00\s*€/)).toBeVisible();
        expect(row.getByText(/ΔE 0,00\s*€ · ΔA 0,00\s*€/)).toBeVisible();
        expect(row.getByText(/^SE 1\.000,00\s*€ · SA 200,00\s*€$/)).toBeVisible();
        expect(row.getAllByText('✓✓').length).toBe(2);

        const bank = screen.getByText('Bankkonto').closest('tr');
        expect(bank).not.toBeNull();
        const bankRow = within(bank as HTMLElement);
        expect(bankRow.getByText(/SE 612,34\s*€ · SA 105,00\s*€/)).toBeVisible();
        expect(bankRow.getByText(/ΔE -12,34\s*€ · ΔA -5,00\s*€/)).toBeVisible();
        expect(bankRow.getAllByText(/E-Fehler Δ -12,34\s*€ · A-Fehler Δ -5,00\s*€/).length).toBe(2);

        const rest = screen.getByText('Ohne Zahlart').closest('tr');
        expect(rest).not.toBeNull();
        const restRow = within(rest as HTMLElement);
        expect(restRow.getByText(/30,00\s*€/)).toBeVisible();
        expect(restRow.getAllByText(/SE — · SA —/).length).toBeGreaterThan(0);
        expect(restRow.queryByText(/ΔE|ΔA/)).toBeNull();
    });

    it('validates German euro input interactively and saves whole cents including empty as null', async () => {
        const user = userEvent.setup();
        renderPanel();

        const input = screen.getByRole('textbox', {name: 'Startsaldo Bar'});
        const bankInput = screen.getByRole('textbox', {name: 'Startsaldo Bankkonto'});
        const save = screen.getByRole('button', {name: 'Startsaldi speichern'});

        expect(input).toHaveValue('100,00');
        expect(bankInput).toHaveValue('');
        expect(save).toBeDisabled();

        await user.clear(input);
        await user.type(input, '1.234,567');
        expect(await screen.findByText(/Bitte einen Betrag in Euro/)).toBeVisible();
        expect(save).toBeDisabled();
        expect(saveEaPaymentOpeningBalances).not.toHaveBeenCalled();

        await user.clear(input);
        await user.type(input, '1.234,56');
        await waitFor(() => expect(save).toBeEnabled());

        await user.click(save);
        await waitFor(() => expect(saveEaPaymentOpeningBalances).toHaveBeenCalledWith({
            Bar: 123456,
            Bankkonto: null,
        }));
    });

    it('rendert die Startsaldi für Nicht-Super-Admins nur lesbar (#168)', async () => {
        const user = userEvent.setup();
        renderPanel(false);

        expect(screen.getByTestId('ea-opening-balances-readonly'))
            .toHaveTextContent('Nur Super-Admins können die Startsaldi ändern');
        const input = screen.getByRole('textbox', {name: 'Startsaldo Bar'});
        expect(input).toBeDisabled();
        expect(input).toHaveValue('100,00');

        const save = screen.getByRole('button', {name: 'Startsaldi speichern'});
        expect(save).toBeDisabled();
        await user.click(save);
        expect(saveEaPaymentOpeningBalances).not.toHaveBeenCalled();
    });

    // AW-10: the matrix abbreviations are explained in German next to the tables.
    it('explains BE-ART/BA-ART/ZA, the Herkunft codes and the ZA cell in German (AW-10)', () => {
        renderPanel();

        expect(screen.getByText(/BE-ART ist die Einnahmenmatrix nach Art/)).toBeVisible();
        expect(screen.getByText(/A Ausgabenjournal, AV Anlagenverzeichnis, WEB Wareneingang und FR Reisekosten/)).toBeVisible();
        expect(screen.getByText(/SE\/SA\/K = Soll-Einnahmen/)).toBeVisible();
        expect(screen.getAllByRole('columnheader', {name: 'Anteil an der Summe'})).toHaveLength(2);
    });

    // AW-16: with an empty total there is no basis for a share — dash, not 0 %/100 %.
    it('shows a dash instead of 0,0 %/100,0 % when the matrix total is empty (AW-16)', () => {
        const zeroIncome: EaTypeMatrixExtended = {
            ...incomeMatrix,
            types: [{type: 'Leerart', months: {}, total_cents: 0}],
            month_totals: {},
            total_cents: 0,
        };
        const zeroExpense: EaTypeMatrixExtended = {
            ...expenseMatrix,
            types: [{type: 'Leerart A', months: {}, total_cents: 0}],
            month_totals: {},
            total_cents: 0,
        };
        vi.mocked(useEaIncomeTypeAnalytics).mockReturnValue(swrResult(zeroIncome));
        vi.mocked(useEaExpenseTypeAnalytics).mockReturnValue(swrResult(zeroExpense));
        vi.mocked(useEaPaymentReconciliation).mockReturnValue(swrResult(paymentData));
        vi.mocked(usePermissions).mockReturnValue(permissions(true));
        renderWithProviders(<EaAnalyticsMatricesPanel year={2026}/>);

        expect(screen.getByText('Leerart')).toBeVisible();
        expect(screen.queryByText('0,0 %')).not.toBeInTheDocument();
        expect(screen.queryByText('100,0 %')).not.toBeInTheDocument();
    });

    it('shows a save error when the write fails', async () => {
        const user = userEvent.setup();
        vi.mocked(saveEaPaymentOpeningBalances).mockRejectedValueOnce(new Error('netzwerk'));
        renderPanel();

        const input = screen.getByRole('textbox', {name: 'Startsaldo Bar'});
        await user.clear(input);
        await user.type(input, '50');
        const save = screen.getByRole('button', {name: 'Startsaldi speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(await screen.findByText('Die Startsaldi konnten nicht gespeichert werden.')).toBeVisible();
    });
});
