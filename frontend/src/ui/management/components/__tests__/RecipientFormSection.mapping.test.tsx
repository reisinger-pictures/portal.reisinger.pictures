import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import RecipientFormSection from '../RecipientFormSection';
import type { Customer, DocumentFormData } from '../../../../api';

/**
 * KV-07/KV-14: the recipient section had no direct test — its labels were not
 * programmatically linked and the 8-field CRM mapping (company, street,
 * e-mail, UID, country, …) was proven by no test. The AutocompleteInput is
 * stubbed to a button that fires the section's own onSelect with a full
 * customer fixture; the real combobox behaviour is covered by its own tests.
 */
interface StubAutocompleteProps {
    id?: string;
    label?: string;
    ariaLabel?: string;
    placeholder?: string;
    endpoint: string;
    onSelect: (item: unknown) => void;
}

const FULL_CUSTOMER: Customer = {
    id: 'customer-1',
    name: 'Anna Müller',
    company: 'Müller GmbH',
    email: 'anna@example.test',
    street: 'Hauptstraße 1',
    zip: '4020',
    city: 'Linz',
    country: 'Österreich',
    uid: 'ATU12345678',
};

vi.mock('../../../components/AutocompleteInput', () => ({
    // Mirrors the real component: a `label` becomes a <label htmlFor>, an
    // `ariaLabel` becomes the input's accessible name, and `id` reaches the input.
    default: ({ id, label, ariaLabel, placeholder, endpoint, onSelect }: StubAutocompleteProps) => (
        <div>
            {label && <label htmlFor={id}>{label}</label>}
            <input id={id} aria-label={ariaLabel} placeholder={placeholder} />
            <button
                type="button"
                data-testid={`stub-select-${endpoint.includes('customers') ? 'customer' : 'location'}`}
                onClick={() => onSelect(
                    endpoint.includes('customers')
                        ? FULL_CUSTOMER
                        : { id: 'loc-1', name: 'Linz', postal_code: '4020', country: 'Österreich', iso_country: 'AT' },
                )}
            >
                Auswahl simulieren
            </button>
        </div>
    ),
}));

const formData: DocumentFormData = {
    type: 'invoice',
    invoice_number: '',
    date: '',
    due_date: '',
    service_date: '',
    validity: '',
    customer_name: '',
    customer_company: '',
    customer_street: '',
    customer_zip: '',
    customer_city: '',
    customer_country: '',
    customer_email: '',
    customer_uid: '',
    terms_html: '',
};

function renderSection() {
    const onUpdate = vi.fn();
    const onMultiUpdate = vi.fn();
    renderWithProviders(
        <RecipientFormSection formData={formData} onUpdate={onUpdate} onMultiUpdate={onMultiUpdate} />,
    );
    return { onUpdate, onMultiUpdate };
}

describe('RecipientFormSection', () => {
    it('links every plain field label to its input and names PLZ/Stadt (KV-07)', () => {
        renderSection();

        expect(screen.getByLabelText('Firma')).toHaveAttribute('id', 'recipient-company');
        expect(screen.getByLabelText(/E-Mail \(wird angedruckt\)/)).toHaveAttribute('id', 'recipient-email');
        expect(screen.getByLabelText(/U-ID/)).toHaveAttribute('id', 'recipient-uid');
        expect(screen.getByLabelText(/Straße & Hausnummer/)).toHaveAttribute('id', 'recipient-street');
        expect(screen.getByLabelText('Postleitzahl')).toHaveAttribute('id', 'recipient-zip');
        expect(screen.getByLabelText('Stadt')).toHaveAttribute('id', 'recipient-city');
        expect(screen.getByRole('group', { name: /PLZ & Stadt/ })).toBeInTheDocument();
    });

    it('maps all eight CRM fields on customer selection (KV-14)', () => {
        const { onMultiUpdate } = renderSection();

        fireEvent.click(screen.getByTestId('stub-select-customer'));

        expect(onMultiUpdate).toHaveBeenCalledWith({
            customer_name: 'Anna Müller',
            customer_company: 'Müller GmbH',
            customer_street: 'Hauptstraße 1',
            customer_zip: '4020',
            customer_city: 'Linz',
            customer_country: 'Österreich',
            customer_email: 'anna@example.test',
            customer_uid: 'ATU12345678',
        });
    });
});
