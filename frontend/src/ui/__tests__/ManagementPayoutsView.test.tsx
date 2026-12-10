import {describe, it, expect, vi, beforeEach} from 'vitest';
import {screen, fireEvent, waitFor} from '@testing-library/react';
import {renderWithProviders} from '../../test-setup';
import ManagementPayoutsView from '../management/ManagementPayoutsView';

const mocks = vi.hoisted(() => ({
    calculateMonth: vi.fn(),
    updateStatus: vi.fn(),
    showToast: vi.fn(),
    confirm: vi.fn(),
}));

vi.mock('../../logic/usePayouts', () => ({
    useAdminPayouts: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(),
}));

import {useAdminPayouts} from '../../logic/usePayouts';
import {useUI} from '../components/UIContext';

function renderView() {
    return renderWithProviders(<ManagementPayoutsView />);
}

function statementFixture(overrides: Record<string, unknown> = {}) {
    return {
        id: 'stmt-1',
        sequence_number: 'ST-2026-07-ABC123',
        month: 7,
        year: 2026,
        total_shares_earned: 10,
        pool_earnings_cents: 25000,
        delta_surcharge_earnings_cents: 0,
        earned_amount_cents: 25000,
        rolled_over_amount_cents: 0,
        total_payable_cents: 25000,
        status: 'pending',
        corrections: [],
        user: {id: 'user-1', name: 'Ada Fotografin', email: 'ada@example.com'},
        ...overrides,
    };
}

function mockAdmin(statements: ReturnType<typeof statementFixture>[] = []) {
    vi.mocked(useAdminPayouts).mockReturnValue({
        data: {pools: [], statements},
        isLoading: false,
        calculateMonth: mocks.calculateMonth,
        updateStatus: mocks.updateStatus,
    } as never);
}

describe('ManagementPayoutsView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.calculateMonth.mockResolvedValue(undefined);
        mocks.updateStatus.mockResolvedValue(undefined);
        mocks.confirm.mockResolvedValue(true);
        mockAdmin([]);
        vi.mocked(useUI).mockReturnValue({
            showToast: mocks.showToast,
            confirm: mocks.confirm,
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        } as never);
    });

    it('falls back to a valid month when the month input is cleared', () => {
        renderView();
        const monthInput = screen.getByDisplayValue(String(new Date().getMonth() + 1));

        fireEvent.change(monthInput, {target: {value: '5'}});
        expect((monthInput as HTMLInputElement).value).toBe('5');

        fireEvent.change(monthInput, {target: {value: ''}});
        expect((monthInput as HTMLInputElement).value).toBe('1');
    });

    it('falls back to the current year when the year input is cleared', () => {
        const currentYear = String(new Date().getFullYear());
        renderView();
        const yearInput = screen.getByDisplayValue(currentYear);

        fireEvent.change(yearInput, {target: {value: '2025'}});
        expect((yearInput as HTMLInputElement).value).toBe('2025');

        fireEvent.change(yearInput, {target: {value: ''}});
        expect((yearInput as HTMLInputElement).value).toBe(currentYear);
    });

    it('parses a German pool amount into whole cents and confirms the formatted amount', async () => {
        renderView();

        fireEvent.change(screen.getByPlaceholderText('z.B. 2.500,00'), {target: {value: '1.234,56'}});
        const form = screen.getByRole('button', {name: 'Berechnen'}).closest('form');
        expect(form).not.toBeNull();
        fireEvent.submit(form as HTMLFormElement);

        await waitFor(() => expect(mocks.calculateMonth).toHaveBeenCalledWith(
            new Date().getMonth() + 1,
            new Date().getFullYear(),
            123456,
        ));
        const confirmOptions = mocks.confirm.mock.calls[0]?.[0] as {message: string};
        expect(confirmOptions.message.replaceAll('\u00A0', ' ')).toContain('1.234,56 €');
        expect(mocks.showToast).toHaveBeenCalledWith('success', 'Abrechnung erfolgreich durchgeführt!');
    });

    it('rejects an invalid pool amount with the German error and sends no request', () => {
        renderView();

        fireEvent.change(screen.getByPlaceholderText('z.B. 2.500,00'), {target: {value: 'kein-betrag'}});
        const form = screen.getByRole('button', {name: 'Berechnen'}).closest('form');
        fireEvent.submit(form as HTMLFormElement);

        expect(mocks.showToast).toHaveBeenCalledWith('error', 'Bitte einen Betrag in Euro angeben, z. B. 1.234,56.');
        expect(mocks.confirm).not.toHaveBeenCalled();
        expect(mocks.calculateMonth).not.toHaveBeenCalled();
    });

    it('shows the server message when the calculation fails', async () => {
        mocks.calculateMonth.mockRejectedValue(new Error('Pool konnte nicht berechnet werden.'));
        renderView();

        fireEvent.change(screen.getByPlaceholderText('z.B. 2.500,00'), {target: {value: '100,50'}});
        const form = screen.getByRole('button', {name: 'Berechnen'}).closest('form');
        fireEvent.submit(form as HTMLFormElement);

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith('error', 'Pool konnte nicht berechnet werden.'));
    });

    it('approves a pending statement through the wired updateStatus mock', async () => {
        mockAdmin([statementFixture()]);
        renderView();

        fireEvent.click(screen.getByRole('button', {name: 'Freigeben'}));

        await waitFor(() => expect(mocks.updateStatus).toHaveBeenCalledWith('stmt-1', 'approve'));
        expect(mocks.showToast).not.toHaveBeenCalledWith('error', expect.anything());
    });

    it('shows the error toast when approving fails', async () => {
        mocks.updateStatus.mockRejectedValue(new Error('Freigabe fehlgeschlagen'));
        mockAdmin([statementFixture()]);
        renderView();

        fireEvent.click(screen.getByRole('button', {name: 'Freigeben'}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith('error', 'Freigabe fehlgeschlagen'));
    });

    it('asks for confirmation before paying and names payee, receipt and amount', async () => {
        mocks.confirm.mockResolvedValue(false);
        mockAdmin([statementFixture({id: 'stmt-2', sequence_number: 'ST-2026-07-XYZ789', status: 'approved'})]);
        renderView();

        fireEvent.click(screen.getByRole('button', {name: 'Als Bezahlt markieren'}));

        await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
        const confirmOptions = mocks.confirm.mock.calls[0]?.[0] as {message: string};
        expect(confirmOptions.message).toContain('Ada Fotografin');
        expect(confirmOptions.message).toContain('ST-2026-07-XYZ789');
        expect(confirmOptions.message.replaceAll('\u00A0', ' ')).toContain('250,00 €');
        expect(mocks.updateStatus).not.toHaveBeenCalled();
    });

    it('marks an approved statement as paid after the confirmation', async () => {
        mockAdmin([statementFixture({id: 'stmt-2', status: 'approved'})]);
        renderView();

        fireEvent.click(screen.getByRole('button', {name: 'Als Bezahlt markieren'}));

        await waitFor(() => expect(mocks.updateStatus).toHaveBeenCalledWith('stmt-2', 'pay'));
    });

    it('shows the error toast when paying fails', async () => {
        mocks.updateStatus.mockRejectedValue(new Error('Bezahlung fehlgeschlagen'));
        mockAdmin([statementFixture({id: 'stmt-2', status: 'approved'})]);
        renderView();

        fireEvent.click(screen.getByRole('button', {name: 'Als Bezahlt markieren'}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith('error', 'Bezahlung fehlgeschlagen'));
    });

    it('shows each payout correction as its own order-attributed line', () => {
        vi.mocked(useAdminPayouts).mockReturnValue({
            data: {
                pools: [],
                statements: [{
                    id: 'statement-1',
                    sequence_number: 'ST-2026-07-ABC123',
                    month: 7,
                    year: 2026,
                    total_shares_earned: 0,
                    pool_earnings_cents: 0,
                    delta_surcharge_earnings_cents: 0,
                    earned_amount_cents: -750,
                    rolled_over_amount_cents: 0,
                    total_payable_cents: -750,
                    status: 'rollover',
                    corrections: [{
                        id: 'correction-1',
                        order_id: 'order-1',
                        order_reference: 'INV-2026-001',
                        amount_cents: -750,
                        closed_month: 6,
                        closed_year: 2026,
                        settled_month: 7,
                        settled_year: 2026,
                        status: 'settled',
                    }],
                }],
            },
            isLoading: false,
            calculateMonth: mocks.calculateMonth,
            updateStatus: mocks.updateStatus,
        } as never);

        renderView();

        const correctionLine = screen.getByText('Korrektur Bestellung INV-2026-001').closest('li');
        expect(correctionLine).toHaveTextContent(/-7,50/);
        expect(correctionLine).toHaveTextContent('Geschlossener Monat: 6 / 2026');
    });
});
