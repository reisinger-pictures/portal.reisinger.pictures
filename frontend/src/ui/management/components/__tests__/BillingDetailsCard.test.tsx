import {beforeEach, describe, expect, it, vi} from 'vitest';
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {renderWithProviders} from '../../../../test-setup';
import BillingDetailsCard from '../BillingDetailsCard';

const {mocks, BILLING_DETAILS} = vi.hoisted(() => ({
    mocks: {
        updateBillingDetails: vi.fn(),
        showToast: vi.fn(),
    },
    BILLING_DETAILS: {
        bank_holder: 'Reisinger Pictures',
        bank_iban: 'AT611904300234573201',
        bank_bic: 'BKAUATWW',
        company_street: 'Musterstraße 1',
        company_zip: '4020',
        company_city: 'Linz',
        company_country: 'Österreich',
        company_email: 'hello@reisinger.pictures',
        steuernummer: '',
        finanzamt: '',
        uid: '',
        rechtsform: '',
        branchenkennzahl: '742',
    },
}));

// `BILLING_DETAILS` keeps its identity across renders (hoisted): the card
// resets the form from it in an effect, so a fresh literal per render loops.
vi.mock('../../../../logic/useLicenseTerms', () => ({
    useBillingDetails: () => ({
        billingDetails: BILLING_DETAILS,
        isLoading: false,
        updateBillingDetails: mocks.updateBillingDetails,
    }),
}));

vi.mock('../../../../logic/usePermissions', () => ({
    usePermissions: () => ({isSuperAdmin: true}),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({showToast: mocks.showToast}),
}));

/**
 * PJ-04/PJ-05/PJ-06 regressions. There was no unit test for this card at all:
 * the missing per-field errors, the missing label association and the
 * structure-only IBAN check were invisible.
 */
describe('BillingDetailsCard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.updateBillingDetails.mockResolvedValue(undefined);
    });

    it('associates every field with its label', () => {
        renderWithProviders(<BillingDetailsCard/>);

        expect(screen.getByLabelText('Firmenname / Kontoinhaber')).toBeInTheDocument();
        expect(screen.getByLabelText('Straße & Hausnummer')).toBeInTheDocument();
        expect(screen.getByLabelText('PLZ')).toBeInTheDocument();
        expect(screen.getByLabelText('Stadt')).toBeInTheDocument();
        expect(screen.getByLabelText('IBAN')).toBeInTheDocument();
        expect(screen.getByLabelText('BIC')).toBeInTheDocument();
        expect(screen.getByLabelText('Branchenkennzahl')).toBeInTheDocument();

        // The labels are associated with fields prefilled from the server data.
        expect(screen.getByLabelText('Firmenname / Kontoinhaber')).toHaveValue(BILLING_DETAILS.bank_holder);
        expect(screen.getByLabelText('Straße & Hausnummer')).toHaveValue(BILLING_DETAILS.company_street);
        expect(screen.getByLabelText('PLZ')).toHaveValue(BILLING_DETAILS.company_zip);
        expect(screen.getByLabelText('Stadt')).toHaveValue(BILLING_DETAILS.company_city);
        expect(screen.getByLabelText('IBAN')).toHaveValue(BILLING_DETAILS.bank_iban);
        expect(screen.getByLabelText('BIC')).toHaveValue(BILLING_DETAILS.bank_bic);
        expect(screen.getByLabelText('Branchenkennzahl')).toHaveValue(BILLING_DETAILS.branchenkennzahl);
    });

    // PJ-04: an empty required field shows its German message instead of an
    // inert save button.
    it('shows the error of every empty required field', async () => {
        const user = userEvent.setup();
        renderWithProviders(<BillingDetailsCard/>);

        await user.clear(screen.getByLabelText('Firmenname / Kontoinhaber'));
        await user.clear(screen.getByLabelText('Straße & Hausnummer'));
        await user.clear(screen.getByLabelText('PLZ'));
        await user.clear(screen.getByLabelText('Stadt'));
        await user.click(screen.getByRole('button', {name: /Bankdaten speichern/}));

        await waitFor(() => expect(screen.getAllByText('Mindestens 2 Zeichen').length).toBeGreaterThanOrEqual(3));
        expect(screen.getByText('Mindestens 3 Zeichen')).toBeInTheDocument();
        expect(mocks.updateBillingDetails).not.toHaveBeenCalled();
        expect(screen.getByLabelText('PLZ')).toHaveAttribute('aria-invalid', 'true');
    });

    it('shows the ÖNACE range error under the field', async () => {
        const user = userEvent.setup();
        renderWithProviders(<BillingDetailsCard/>);

        const branchenkennzahl = screen.getByLabelText('Branchenkennzahl');
        await user.clear(branchenkennzahl);
        await user.type(branchenkennzahl, '5');
        await user.click(screen.getByRole('button', {name: /Bankdaten speichern/}));

        await waitFor(() => expect(screen.getByText(/ÖNACE\) muss zwischen 11 und 990 liegen/)).toBeInTheDocument());
        expect(mocks.updateBillingDetails).not.toHaveBeenCalled();
    });

    // PJ-05: a structurally valid IBAN with a wrong check digit is rejected.
    it('rejects an IBAN with a wrong check digit', async () => {
        const user = userEvent.setup();
        renderWithProviders(<BillingDetailsCard/>);

        const iban = screen.getByLabelText('IBAN');
        await user.clear(iban);
        await user.type(iban, 'AT001904300234573201');
        await user.click(screen.getByRole('button', {name: /Bankdaten speichern/}));

        await waitFor(() => expect(screen.getByText('Ungültige IBAN (AT/DE)')).toBeInTheDocument());
        expect(screen.getByLabelText('IBAN')).toHaveAttribute('aria-invalid', 'true');
        expect(mocks.updateBillingDetails).not.toHaveBeenCalled();
    });

    it('accepts a valid IBAN with grouping spaces and saves', async () => {
        const user = userEvent.setup();
        renderWithProviders(<BillingDetailsCard/>);

        const iban = screen.getByLabelText('IBAN');
        await user.clear(iban);
        await user.type(iban, 'AT61 1904 3002 3457 3201');
        await user.click(screen.getByRole('button', {name: /Bankdaten speichern/}));

        await waitFor(() => expect(mocks.updateBillingDetails).toHaveBeenCalledTimes(1));
        expect(mocks.showToast).toHaveBeenCalledWith('success', 'Bankdaten gespeichert.');
        expect(screen.getByRole('status')).toHaveTextContent('Bankdaten gespeichert.');
    });
});
