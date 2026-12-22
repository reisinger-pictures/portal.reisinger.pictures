import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import { localTodayIsoDate } from '../../../../logic/eaInputGuards';
import type { DocumentFormData } from '../../../../api';
import ManualDocumentHeader from '../ManualDocumentHeader';

const data: DocumentFormData = {
    type: 'invoice', invoice_number: 'R-2026-001', date: '2026-01-15',
    due_date: 'Zahlbar sofort nach Erhalt der Rechnung.', service_date: '15.01.2026', validity: '',
    customer_name: '', customer_company: '', customer_street: '', customer_zip: '',
    customer_city: '', customer_country: '', customer_email: '', customer_uid: '', terms_html: '',
};

function renderHeader(
    docType: 'invoice' | 'offer',
    state: {reserved?: boolean; previewFailed?: boolean} = {},
) {
    return renderWithProviders(
        <ManualDocumentHeader
            docType={docType}
            data={data}
            dueDateOption="0"
            onUpdate={vi.fn()}
            onOptionChange={vi.fn()}
            onServiceDateChange={vi.fn()}
            invoiceNumberReserved={state.reserved ?? false}
            invoiceNumberPreviewFailed={state.previewFailed ?? false}
        />,
    );
}

// #404: das Rechnungs-/Angebotsdatum darf nicht in der Zukunft liegen —
// `max` ist das lokale Heute; das Zahlungsziel bleibt davon unberührt.
describe('ManualDocumentHeader · Zukunftsdatum (#404)', () => {
    it('setzt max auf das lokale Heute (Rechnung)', () => {
        renderHeader('invoice');

        expect(screen.getByDisplayValue('2026-01-15')).toHaveAttribute('max', localTodayIsoDate());
    });

    it('setzt max auf das lokale Heute (Angebot)', () => {
        renderHeader('offer');

        expect(screen.getByDisplayValue('2026-01-15')).toHaveAttribute('max', localTodayIsoDate());
    });
});

// RE-12: Labels sind mit ihren Feldern assoziiert — getByLabel findet sie
// semantisch statt über CSS-Klassen.
describe('ManualDocumentHeader · Label-Assoziation (RE-12)', () => {
    it('verknüpft Belegnummer, Datum, Leistungsdatum und Zahlungsziel mit ihren Feldern', () => {
        renderHeader('invoice');

        expect(screen.getByLabelText('Belegnummer')).toHaveValue('R-2026-001');
        expect(screen.getByLabelText('Rechnungsdatum')).toHaveValue('2026-01-15');
        expect(screen.getByLabelText(/Leistungsdatum/)).toBeInTheDocument();
        expect(screen.getByLabelText(/Zahlungsziel/)).toBeInTheDocument();
    });
});

// RE-10: die Nummernhinweise müssen den wahren Zustand sagen — Vorschlag
// vor dem Generieren, eigene Nummer bei fehlgeschlagener Vorschau,
// fest reserviert nach dem Generieren (Feld dann schreibgeschützt).
describe('ManualDocumentHeader · Nummernzustand (RE-10)', () => {
    it('nennt die Nummer vor dem Generieren einen erst beim Generieren reservierten Vorschlag', () => {
        renderHeader('invoice');

        expect(screen.getByText('Die Nummer ist ein Vorschlag des Servers und wird erst beim Generieren reserviert.')).toBeInTheDocument();
        expect(screen.getByDisplayValue('R-2026-001')).not.toHaveAttribute('readonly');
    });

    it('verlangt bei fehlgeschlagener Vorschau eine eigene Nummer statt einer Server-Nummer', () => {
        renderHeader('invoice', {previewFailed: true});

        expect(screen.getByText('Der Vorschlag des Servers konnte nicht geladen werden. Bitte eine eigene Nummer eingeben — sie wird beim Generieren geprüft und reserviert.')).toBeInTheDocument();
        expect(screen.queryByText('Die Nummer ist ein Vorschlag des Servers und wird erst beim Generieren reserviert.')).not.toBeInTheDocument();
        expect(screen.queryByText('Diese Nummer wurde beim Generieren reserviert und ist fest.')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Belegnummer')).not.toHaveAttribute('readonly');
    });

    it('zeigt eine reservierte Nummer als fest und schützt das Feld', () => {
        renderHeader('invoice', {reserved: true});

        expect(screen.getByText('Diese Nummer wurde beim Generieren reserviert und ist fest.')).toBeInTheDocument();
        expect(screen.getByDisplayValue('R-2026-001')).toHaveAttribute('readonly');
    });
});
