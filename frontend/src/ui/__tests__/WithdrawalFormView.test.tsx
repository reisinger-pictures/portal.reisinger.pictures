import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';
import WithdrawalFormView from '../WithdrawalFormView';
import { submitPublicWithdrawal, usePublicWithdrawalForm } from '../../logic/useWithdrawal';

vi.mock('../../logic/useWithdrawal', () => ({
    usePublicWithdrawalForm: vi.fn(),
    submitPublicWithdrawal: vi.fn(),
}));

vi.mock('../components/PublicPageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main data-testid="public-layout">{children}</main>,
}));

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const SIGNED_QUERY = '?expires=1767225600&signature=e2e-signature&email=anna%40example.test';

function renderAt(path: string) {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/vertrag-widerrufen/:contractId" element={<WithdrawalFormView />} />
            </Routes>
        </MemoryRouter>,
    );
}

const loadedForm = {
    contract_number: 'RF-2026-0007',
    concluded_at: '2026-01-03T10:00:00+01:00',
    contract_withdrawn_at: null,
    signer: { name: 'Anna Verbraucherin', email: 'anna@example.test' },
    withdrawal_instruction_version: '2026-12-12',
    withdrawal_instruction_text: null,
    withdrawal_model_form_text: null,
    period: {
        starts_at: '2026-01-03T10:00:00+01:00',
        ends_at: '2026-01-17T10:00:00+01:00',
        ends_at_label: '15.01.2030',
    },
    function_url: 'https://portal.example.test/vertrag-widerrufen',
};

const receipt = {
    id: 'withdrawal-1',
    status: 'received',
    received_at: '2026-01-03T10:15:00+01:00',
    contract_reference: 'RF-2026-0007',
    consumer_name: 'Anna Verbraucherin',
    consumer_email: 'anna@example.test',
};

describe('WithdrawalFormView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(usePublicWithdrawalForm).mockReturnValue({
            form: loadedForm,
            error: undefined,
            isLoading: false,
        });
    });

    it('explains an incomplete signed link instead of loading the form', () => {
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}`);

        expect(screen.getByText('Dieser Widerrufslink ist unvollständig oder abgelaufen.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Neuen Bestätigungslink anfordern' }))
            .toHaveAttribute('href', '/vertrag-widerrufen');
        expect(usePublicWithdrawalForm).toHaveBeenCalledWith(CONTRACT_ID, '', false);
    });

    it('prefills name and e-mail and shows contract reference and period end', async () => {
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);

        expect(await screen.findByTestId('withdrawal-contract-reference')).toHaveTextContent('RF-2026-0007');
        expect(screen.getByTestId('withdrawal-ends-at')).toHaveTextContent('15.01.2030');
        expect(screen.getByLabelText('Name')).toHaveValue('Anna Verbraucherin');
        expect(screen.getByLabelText('E-Mail-Adresse')).toHaveValue('anna@example.test');
        // The signed query is forwarded verbatim: every parameter is signed.
        expect(usePublicWithdrawalForm).toHaveBeenCalledWith(CONTRACT_ID, SIGNED_QUERY, true);
    });

    it('informs about an existing whole-contract declaration', async () => {
        vi.mocked(usePublicWithdrawalForm).mockReturnValue({
            form: {...loadedForm, contract_withdrawn_at: '2026-01-03T10:15:00+01:00'},
            error: undefined,
            isLoading: false,
        });
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);

        expect(await screen.findByTestId('withdrawal-contract-already-withdrawn'))
            .toHaveTextContent('Der Widerruf wirkt für den gesamten Vertrag.');
    });

    it('requires the explicit confirmation before submitting', async () => {
        const user = userEvent.setup();
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);

        const checkbox = await screen.findByRole('checkbox');
        expect(checkbox).not.toBeChecked();
        expect(checkbox).toBeRequired();
        expect(screen.getByText('Ich widerrufe diesen Vertrag hiermit verbindlich.')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Widerruf bestätigen' }));

        const error = await screen.findByText('Bitte bestätige deinen Widerruf.');
        expect(error).toHaveAttribute('role', 'alert');
        expect(error).toHaveAttribute('id', 'withdrawal-form-confirm-error');
        expect(checkbox).toHaveAttribute('aria-invalid', 'true');
        expect(checkbox).toHaveAttribute('aria-describedby', 'withdrawal-form-confirm-error');
        expect(submitPublicWithdrawal).not.toHaveBeenCalled();
    });

    it('submits the confirmation and shows the receipt text', async () => {
        const user = userEvent.setup();
        vi.mocked(submitPublicWithdrawal).mockResolvedValue(receipt);
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);

        await screen.findByRole('checkbox');
        await user.click(screen.getByRole('checkbox'));
        await user.click(screen.getByRole('button', { name: 'Widerruf bestätigen' }));

        expect(await screen.findByTestId('withdrawal-confirmation')).toHaveTextContent(
            'Ihr Widerruf ist eingegangen. Sie erhalten unverzüglich eine Bestätigung per E-Mail.',
        );
        expect(submitPublicWithdrawal).toHaveBeenCalledWith(CONTRACT_ID, SIGNED_QUERY, {
            name: 'Anna Verbraucherin',
            email: 'anna@example.test',
            confirm: true,
        });
    });

    it('treats a repeat submission as the same receipt instead of an error', async () => {
        const user = userEvent.setup();
        // The server answers the second POST with 200 and the existing receipt.
        vi.mocked(submitPublicWithdrawal).mockResolvedValue(receipt);
        const first = renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);

        await screen.findByRole('checkbox');
        await user.click(screen.getByRole('checkbox'));
        await user.click(screen.getByRole('button', { name: 'Widerruf bestätigen' }));
        expect(await screen.findByTestId('withdrawal-confirmation')).toHaveTextContent(
            'Ihr Widerruf ist eingegangen.',
        );
        first.unmount();

        // Reopening the same signed link shows the form again; submitting it
        // must not surface an error.
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);
        await waitFor(() => expect(screen.getByRole('checkbox')).toBeInTheDocument());
        await user.click(screen.getByRole('checkbox'));
        await user.click(screen.getByRole('button', { name: 'Widerruf bestätigen' }));

        expect(await screen.findByTestId('withdrawal-confirmation')).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('offers a new link when the signed link is expired', async () => {
        vi.mocked(usePublicWithdrawalForm).mockReturnValue({
            form: null,
            error: new Error('Signatur abgelaufen'),
            isLoading: false,
        });
        renderAt(`/vertrag-widerrufen/${CONTRACT_ID}${SIGNED_QUERY}`);

        await waitFor(() => expect(screen.getByText('Signatur abgelaufen')).toBeInTheDocument());
        expect(screen.getByText('Der Bestätigungslink ist abgelaufen oder ungültig. Fordere einen neuen Link an.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Neuen Bestätigungslink anfordern' }))
            .toHaveAttribute('href', '/vertrag-widerrufen');
    });
});
