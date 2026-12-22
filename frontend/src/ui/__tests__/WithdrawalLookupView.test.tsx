import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import WithdrawalLookupView from '../WithdrawalLookupView';
import { lookupWithdrawal } from '../../logic/useWithdrawal';

vi.mock('../../logic/useWithdrawal', () => ({
    lookupWithdrawal: vi.fn(),
}));

vi.mock('../components/PublicPageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main data-testid="public-layout">{children}</main>,
}));

describe('WithdrawalLookupView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders both required fields without optional labels', () => {
        renderWithProviders(<WithdrawalLookupView />);

        expect(screen.getByRole('heading', { name: 'Vertrag widerrufen' })).toBeInTheDocument();
        expect(screen.getByLabelText('Vertragsnummer')).toBeRequired();
        expect(screen.getByLabelText('E-Mail-Adresse')).toBeRequired();
        expect(screen.queryByText(/\(Optional\)/i)).not.toBeInTheDocument();
    });

    it('rejects empty input before calling the lookup', async () => {
        const user = userEvent.setup();
        renderWithProviders(<WithdrawalLookupView />);

        await user.click(screen.getByRole('button', { name: 'Bestätigungslink anfordern' }));

        expect(await screen.findByText('Bitte gib deine Vertragsnummer ein.')).toBeInTheDocument();
        expect(screen.getByText('Bitte gib deine E-Mail-Adresse ein.')).toBeInTheDocument();
        expect(lookupWithdrawal).not.toHaveBeenCalled();
    });

    it('shows only the neutral confirmation after a successful lookup', async () => {
        const user = userEvent.setup();
        vi.mocked(lookupWithdrawal).mockResolvedValue({ success: true });
        renderWithProviders(<WithdrawalLookupView />);

        await user.type(screen.getByLabelText('Vertragsnummer'), 'RF-2026-0007');
        await user.type(screen.getByLabelText('E-Mail-Adresse'), 'anna@example.test');
        await user.click(screen.getByRole('button', { name: 'Bestätigungslink anfordern' }));

        expect(await screen.findByTestId('withdrawal-lookup-confirmation')).toHaveTextContent(
            'Wenn die Angaben zu einem Vertrag mit Rücktrittsrecht passen, haben wir Ihnen einen Bestätigungslink per E-Mail geschickt.',
        );
        expect(lookupWithdrawal).toHaveBeenCalledWith({
            contract_reference: 'RF-2026-0007',
            email: 'anna@example.test',
        });
        // The answer must not reveal whether a contract exists.
        expect(screen.queryByText(/Vertrag gefunden/i)).not.toBeInTheDocument();
        expect(screen.queryByText(/kein Vertrag/i)).not.toBeInTheDocument();
    });

    it('names the next step when the request fails', async () => {
        const user = userEvent.setup();
        vi.mocked(lookupWithdrawal).mockRejectedValue(new Error('Netzwerkfehler'));
        renderWithProviders(<WithdrawalLookupView />);

        await user.type(screen.getByLabelText('Vertragsnummer'), 'RF-2026-0007');
        await user.type(screen.getByLabelText('E-Mail-Adresse'), 'anna@example.test');
        await user.click(screen.getByRole('button', { name: 'Bestätigungslink anfordern' }));

        await waitFor(() => expect(screen.getByText('Netzwerkfehler')).toBeInTheDocument());
        expect(screen.getByText(/Versuche es erneut/)).toBeInTheDocument();
        expect(screen.queryByTestId('withdrawal-lookup-confirmation')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Vertragsnummer')).toHaveValue('RF-2026-0007');
        expect(screen.getByRole('button', { name: 'Bestätigungslink anfordern' })).toBeEnabled();
    });
});
