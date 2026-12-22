import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import ManagementWithdrawalsView from '../management/ManagementWithdrawalsView';
import {
    recordWithdrawalRefund,
    resendWithdrawalConfirmation,
    updateWithdrawalStatus,
    useManagementWithdrawal,
    useManagementWithdrawals,
} from '../../logic/useWithdrawal';

vi.mock('../../logic/useWithdrawal', () => ({
    useManagementWithdrawals: vi.fn(),
    useManagementWithdrawal: vi.fn(),
    updateWithdrawalStatus: vi.fn(),
    recordWithdrawalRefund: vi.fn(),
    resendWithdrawalConfirmation: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: () => ({ isSuperAdmin: true }),
}));

const showToast = vi.fn();
vi.mock('../components/UIContext', () => ({
    useUI: () => ({ showToast, confirm: vi.fn(async () => true) }),
}));

const summary = {
    id: 'withdrawal-1',
    contract_id: '2ff0b0a0-0000-4000-8000-000000000001',
    contract_reference: 'RF-2026-0007',
    consumer_name: 'Anna Verbraucherin',
    consumer_email: 'anna@example.test',
    received_at: '2026-01-03T10:15:00Z',
    status: 'received',
    refund_amount_cents: null,
};

const detail = {
    ...summary,
    statement_text: 'Hiermit widerrufe ich den Vertrag RF-2026-0007.',
    internal_note: 'Kunde telefonisch erreicht.',
    confirmation_sent_at: '2026-01-03T10:16:00Z',
    refund_amount_cents: 14900,
    refunded_at: '2026-01-05T00:00:00Z',
    settled_at: null,
    created_at: '2026-01-03T10:15:00Z',
    updated_at: '2026-01-05T00:00:00Z',
};

const mutateList = vi.fn();
const mutateDetail = vi.fn();
const loadMore = vi.fn();

const secondSummary = {
    ...summary,
    id: 'withdrawal-2',
    contract_reference: 'RF-2026-0008',
    consumer_name: 'Bernd Verbraucher',
    consumer_email: 'bernd@example.test',
};

const secondDetail = {
    ...detail,
    id: 'withdrawal-2',
    contract_reference: 'RF-2026-0008',
    consumer_name: 'Bernd Verbraucher',
    consumer_email: 'bernd@example.test',
    statement_text: 'Ich widerrufe den zweiten Vertrag.',
    refund_amount_cents: null,
    refunded_at: null,
    internal_note: null,
};

describe('ManagementWithdrawalsView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(useManagementWithdrawals).mockReturnValue({
            withdrawals: [summary],
            error: undefined,
            isLoading: false,
            mutate: mutateList,
            isReachingEnd: true,
            loadMore,
        });
        vi.mocked(useManagementWithdrawal).mockImplementation((id: string | null) => ({
            withdrawal: id === secondSummary.id ? secondDetail : (id ? detail : null),
            error: undefined,
            isLoading: false,
            mutate: mutateDetail,
        }));
        mutateList.mockResolvedValue(undefined);
        mutateDetail.mockResolvedValue(undefined);
        vi.mocked(updateWithdrawalStatus).mockResolvedValue(detail);
        vi.mocked(recordWithdrawalRefund).mockResolvedValue(detail);
        vi.mocked(resendWithdrawalConfirmation).mockResolvedValue({ success: true });
    });

    it('renders the list with contract reference, consumer, status and refund', () => {
        renderWithProviders(<ManagementWithdrawalsView />);

        expect(screen.getByRole('heading', { name: 'Widerrufe' })).toBeInTheDocument();
        expect(screen.getByTestId('withdrawal-effectiveness-note')).toHaveTextContent(
            'Der Widerruf ist mit dem Eingang wirksam. Die Bearbeitung ändert die Wirksamkeit nicht.',
        );
        const row = screen.getByTestId('management-withdrawal-row');
        expect(row).toHaveTextContent('RF-2026-0007');
        expect(row).toHaveTextContent('Anna Verbraucherin');
        expect(row).toHaveTextContent('anna@example.test');
        expect(row).toHaveTextContent('Eingegangen');
    });

    it('shows the full statement, timestamps, German euro refund and internal note', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));

        const panel = await screen.findByTestId('management-withdrawal-detail');
        expect(panel).toHaveTextContent('Hiermit widerrufe ich den Vertrag RF-2026-0007.');
        expect(panel).toHaveTextContent('Kunde telefonisch erreicht.');
        expect(screen.getByTestId('withdrawal-refund-amount')).toHaveTextContent('149,00');
        expect(screen.getByTestId('withdrawal-refund-amount')).toHaveTextContent('€');
    });

    it('exposes expanded state, controls and a labelled detail region', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementWithdrawalsView />);

        expect(screen.getByRole('columnheader', { name: 'Aktionen' })).toBeInTheDocument();
        const openButton = screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' });
        expect(openButton).toHaveAttribute('aria-expanded', 'false');
        expect(openButton).not.toHaveAttribute('aria-controls');

        await user.click(openButton);

        const panel = await screen.findByTestId('management-withdrawal-detail');
        expect(openButton).toHaveAttribute('aria-expanded', 'true');
        expect(openButton).toHaveAttribute('aria-controls', 'management-withdrawal-detail');
        expect(panel).toHaveAttribute('role', 'region');
        expect(panel).toHaveAttribute('aria-labelledby', 'management-withdrawal-detail-heading');
        const heading = screen.getByRole('heading', { name: /Widerruf RF-2026-0007/ });
        expect(heading).toHaveAttribute('id', 'management-withdrawal-detail-heading');
    });

    it('keeps focus on an action control while the request is in flight', async () => {
        const user = userEvent.setup();
        let resolveUpdate: ((value: typeof detail) => void) | undefined;
        vi.mocked(updateWithdrawalStatus).mockImplementation(() => new Promise(resolve => {
            resolveUpdate = resolve;
        }));
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));
        const action = await screen.findByRole('button', { name: 'In Prüfung setzen' });
        action.focus();
        await user.click(action);

        await waitFor(() => expect(action).toHaveAttribute('aria-disabled', 'true'));
        expect(document.activeElement).toBe(action);
        // A second click while busy is ignored.
        await user.click(action);
        expect(updateWithdrawalStatus).toHaveBeenCalledTimes(1);

        resolveUpdate?.(detail);
        await waitFor(() => expect(action).not.toHaveAttribute('aria-disabled', 'true'));
        expect(document.activeElement).toBe(action);
    });

    it('validates refund fields with accessible error descriptions', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));
        await screen.findByTestId('management-withdrawal-detail');
        const amount = screen.getByLabelText('Rückerstattungsbetrag (Euro)');
        const date = screen.getByLabelText('Datum der Rückerstattung');
        await user.clear(amount);
        await user.clear(date);
        await user.click(screen.getByRole('button', { name: 'Rückerstattung erfassen' }));

        await waitFor(() => expect(amount).toHaveAttribute('aria-invalid', 'true'));
        expect(amount).toHaveAttribute('aria-describedby', 'withdrawal-refund-amount-error');
        expect(date).toHaveAttribute('aria-invalid', 'true');
        expect(date).toHaveAttribute('aria-describedby', 'withdrawal-refund-date-error');
        const amountError = document.getElementById('withdrawal-refund-amount-error');
        const dateError = document.getElementById('withdrawal-refund-date-error');
        expect(amountError).toHaveAttribute('role', 'alert');
        expect(amountError?.textContent).not.toBe('');
        expect(dateError).toHaveAttribute('role', 'alert');
        expect(dateError).toHaveTextContent('Bitte gib das Datum der Rückerstattung an.');
        expect(recordWithdrawalRefund).not.toHaveBeenCalled();
    });

    it('moves the withdrawal into review', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));
        await user.click(await screen.findByRole('button', { name: 'In Prüfung setzen' }));

        await waitFor(() => expect(updateWithdrawalStatus).toHaveBeenCalledWith('withdrawal-1', 'in_review'));
        expect(showToast).toHaveBeenCalledWith('success', 'Widerruf in Prüfung gesetzt.');
        expect(mutateList).toHaveBeenCalledTimes(1);
    });

    it('records a refund from German euro input as whole cents', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));
        await screen.findByTestId('management-withdrawal-detail');

        const amount = screen.getByLabelText('Rückerstattungsbetrag (Euro)');
        await user.clear(amount);
        await user.type(amount, '1.234,56');
        const date = screen.getByLabelText('Datum der Rückerstattung');
        await user.clear(date);
        await user.type(date, '2026-01-05');
        await user.click(screen.getByRole('button', { name: 'Rückerstattung erfassen' }));

        await waitFor(() => expect(recordWithdrawalRefund).toHaveBeenCalledWith('withdrawal-1', {
            amount_cents: 123456,
            refunded_at: '2026-01-05',
            internal_note: 'Kunde telefonisch erreicht.',
        }));
        expect(showToast).toHaveBeenCalledWith('success', 'Rückerstattung wurde erfasst.');
    });

    it('resends the confirmation', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));
        await user.click(await screen.findByRole('button', { name: 'Bestätigung erneut senden' }));

        await waitFor(() => expect(resendWithdrawalConfirmation).toHaveBeenCalledWith('withdrawal-1'));
        expect(showToast).toHaveBeenCalledWith('success', 'Bestätigung wurde erneut gesendet.');
    });

    it('loads the next page when more withdrawals exist', async () => {
        const user = userEvent.setup();
        vi.mocked(useManagementWithdrawals).mockReturnValue({
            withdrawals: [summary],
            error: undefined,
            isLoading: false,
            mutate: mutateList,
            isReachingEnd: false,
            loadMore,
        });
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Mehr laden' }));

        expect(loadMore).toHaveBeenCalledTimes(1);
    });

    it('resets the refund form when another withdrawal is selected', async () => {
        const user = userEvent.setup();
        vi.mocked(useManagementWithdrawals).mockReturnValue({
            withdrawals: [summary, secondSummary],
            error: undefined,
            isLoading: false,
            mutate: mutateList,
            isReachingEnd: true,
            loadMore,
        });
        renderWithProviders(<ManagementWithdrawalsView />);

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0007 öffnen' }));
        await screen.findByTestId('management-withdrawal-detail');
        const amount = screen.getByLabelText('Rückerstattungsbetrag (Euro)');
        expect(amount).toHaveValue('149,00');
        await user.clear(amount);
        await user.type(amount, '12,00');

        await user.click(screen.getByRole('button', { name: 'Widerruf RF-2026-0008 öffnen' }));

        await waitFor(() => expect(screen.getByLabelText('Rückerstattungsbetrag (Euro)')).toHaveValue(''));
        expect(screen.getByTestId('withdrawal-statement')).toHaveTextContent('Ich widerrufe den zweiten Vertrag.');
    });
});
