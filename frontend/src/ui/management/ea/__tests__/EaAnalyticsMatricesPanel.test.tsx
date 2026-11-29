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
// `in_cents`/`out_cents` sind die Bruttoflüsse, `soll_cents` der SOLL-Wert.
const paymentData = {
    year: 2026,
    methods: [
        {
            method: 'Bar',
            opening_balance_cents: 10000,
            closing_balance_cents: 90000,
            soll_cents: 25000,
            correction_cents: -5000,
            status: '✓✓',
            months: [{
                month: 1,
                in_cents: 100000,
                out_cents: 20000,
                correction_cents: -5000,
                soll_cents: 25000,
                balance_cents: 90000,
                closing_cents: 90000,
                delta_cents: 0,
                status: '✓',
            }],
        },
        {
            method: 'Bankkonto',
            opening_balance_cents: null,
            closing_balance_cents: 50000,
            soll_cents: 60000,
            correction_cents: 0,
            status: 'Fehler (Δ -12,34 €)',
            months: [{
                month: 1,
                in_cents: 60000,
                out_cents: 10000,
                correction_cents: 0,
                soll_cents: 60000,
                closing_cents: 50000,
                delta_cents: -1234,
                status: 'Fehler (Δ -12,34 €)',
            }],
        },
        {
            method: 'Ohne Zahlart',
            opening_balance_cents: null,
            closing_balance_cents: 0,
            soll_cents: null,
            correction_cents: 0,
            status: '',
            months: [{month: 1, in_cents: 3000, out_cents: 0, closing_cents: 3000, status: ''}],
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
    });

    it('renders gross flows per month, SOLL/correction totals, the status and the Ohne-Zahlart rest row', () => {
        renderPanel();

        expect(screen.getByText('Zahlungsart (ZA)')).toBeVisible();
        expect(screen.getAllByText('Z / A · S / K').length).toBe(12);
        expect(screen.getByText('Korrektur')).toBeVisible();
        expect(screen.getByText('SOLL')).toBeVisible();

        const bar = screen.getByText('Bar').closest('tr');
        expect(bar).not.toBeNull();
        const row = within(bar as HTMLElement);
        expect(row.getByText('✓✓')).toBeVisible();
        expect(row.getByText('✓')).toBeVisible();
        expect(row.getAllByText(/1\.000,00\s*€/).length).toBeGreaterThan(0);
        expect(row.getAllByText(/250,00\s*€/).length).toBeGreaterThan(0);

        const bank = screen.getByText('Bankkonto').closest('tr');
        expect(bank).not.toBeNull();
        expect(within(bank as HTMLElement).getAllByText(/Fehler \(Δ -12,34\s*€\)/).length).toBeGreaterThan(0);

        const rest = screen.getByText('Ohne Zahlart').closest('tr');
        expect(rest).not.toBeNull();
        expect(within(rest as HTMLElement).getByText(/30,00\s*€/)).toBeVisible();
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
        expect(await screen.findByText(/Bitte einen Betrag in ganzen Cent/)).toBeVisible();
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
