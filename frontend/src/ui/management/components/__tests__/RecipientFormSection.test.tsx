import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import type { DocumentFormData } from '../../../../api';
import RecipientFormSection from '../RecipientFormSection';

const formData: DocumentFormData = {
    type: 'invoice', invoice_number: 'R-2026-001', date: '2026-01-15',
    due_date: 'Zahlbar sofort nach Erhalt der Rechnung.', service_date: '', validity: '',
    customer_name: 'Max Mustermann', customer_company: 'Firma GmbH', customer_street: 'Musterstr. 1',
    customer_zip: '12345', customer_city: 'Musterstadt', customer_country: 'Österreich',
    customer_email: 'max@example.com', customer_uid: 'ATU12345', terms_html: '',
};

// RE-12: Label↔Feld-Assoziation — die Empfängerfelder sind semantisch
// auffindbar (Firma/E-Mail/U-ID/Straße per Label, PLZ/Stadt per aria-label).
describe('RecipientFormSection · Label-Assoziation (RE-12)', () => {
    it('verknüpft die Textfelder mit ihren Labels', () => {
        renderWithProviders(
            <RecipientFormSection formData={formData} onUpdate={vi.fn()} onMultiUpdate={vi.fn()}/>,
        );

        expect(screen.getByLabelText('Firma')).toHaveValue('Firma GmbH');
        expect(screen.getByLabelText(/E-Mail/)).toHaveValue('max@example.com');
        expect(screen.getByLabelText(/U-ID/)).toHaveValue('ATU12345');
        expect(screen.getByLabelText(/Straße/)).toHaveValue('Musterstr. 1');
        expect(screen.getByLabelText('Postleitzahl')).toHaveValue('12345');
        expect(screen.getByLabelText('Stadt')).toHaveValue('Musterstadt');
    });
});
