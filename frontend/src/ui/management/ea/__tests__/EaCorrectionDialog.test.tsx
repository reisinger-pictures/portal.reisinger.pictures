import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaInvoiceCorrection, type EaEntry } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaCorrectionDialog from '../EaCorrectionDialog';

// The real module is fully mocked: the working tree currently carries an
// unrelated syntax error in `useEa.ts`, so `importOriginal()` cannot parse it.
vi.mock('../../../../logic/useEa', () => ({
    createEaInvoiceCorrection: vi.fn(),
    EUR_MONTHS: [
        'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
        'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
    ],
}));

const onClose = vi.fn();
const onCreated = vi.fn();

// `day` liefert `GET /ea/entries`, ist im TypeScript-Interface aber nicht
// deklariert; der Dialog liest es strukturell.
const entry = {
    id: 12,
    year: 2026,
    month: 5,
    day: 4,
    direction: 'income',
    kind_type: 'Rechnung',
    e1a_code: '9040',
    business_share: 100,
    amount_cents: 120000,
    business_amount_cents: 120000,
    vat_kind: null,
    payment_method: null,
    project: null,
    customer: null,
    receipt_no: 'P-2026-0005-0001',
    note: null,
} as unknown as EaEntry;

const entryWithoutReceipt = {
    ...entry,
    receipt_no: null,
} as unknown as EaEntry;

function renderDialog(target: EaEntry = entry) {
    return renderWithProviders(
        <EaCorrectionDialog entry={target} onClose={onClose} onCreated={onCreated}/>,
    );
}

async function fillValidForm(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText('Rückzahlung (€)'), '70,00');
    await user.type(screen.getByLabelText('Grund der Korrektur'), 'Teilweise erstattet');
}

describe('EaCorrectionDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaInvoiceCorrection).mockResolvedValue(undefined);
    });

    it('belegt Rechnungsnummer, Ursprungsbetrag und Buchungsdatum aus der Buchung vor', () => {
        renderDialog();

        expect(screen.getByText('P-2026-0005-0001')).toBeVisible();
        expect(screen.getByText(/1\.200,00\s*€/)).toBeVisible();
        expect(screen.getByText('04.05.2026')).toBeVisible();
        // Keine freie Rechnungsnummer: der Bezug kommt ausschließlich aus der Buchung.
        expect(screen.queryByLabelText('Rechnungsnummer')).not.toBeInTheDocument();
    });

    it('bucht die Korrektur mit den Werten der Ursprungsbuchung und schließt den Dialog', async () => {
        const user = userEvent.setup();
        renderDialog();
        await fillValidForm(user);

        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        await waitFor(() => expect(createEaInvoiceCorrection).toHaveBeenCalledWith({
            invoice_number: 'P-2026-0005-0001',
            refund_cents: 7000,
            reason: 'Teilweise erstattet',
            year: 2026,
            month: 5,
            day: 4,
        }));
        expect(onCreated).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('sperrt die Korrektur ohne hinterlegte Rechnungsnummer und erklärt warum', async () => {
        const user = userEvent.setup();
        renderDialog(entryWithoutReceipt);

        expect(screen.getByText(/keine Rechnungsnummer hinterlegt/)).toBeVisible();
        expect(screen.getByText('Nicht hinterlegt')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();

        await fillValidForm(user);
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
        expect(createEaInvoiceCorrection).not.toHaveBeenCalled();
    });

    it('sperrt das Buchen, solange das Formular unvollständig ist', async () => {
        const user = userEvent.setup();
        renderDialog();

        const submit = screen.getByRole('button', {name: 'Rechnungskorrektur buchen'});
        expect(submit).toBeDisabled();

        await user.type(screen.getByLabelText('Rückzahlung (€)'), '70,00');
        expect(submit).toBeDisabled();

        await user.type(screen.getByLabelText('Grund der Korrektur'), 'Teilweise erstattet');
        await waitFor(() => expect(submit).toBeEnabled());
    });

    it('validiert Rückzahlungsbetrag und Grund auf Deutsch', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByLabelText('Rückzahlung (€)'));
        await user.tab();
        await user.click(screen.getByLabelText('Grund der Korrektur'));
        await user.tab();

        expect(await screen.findByText('Bitte einen gültigen Rückzahlungsbetrag über null angeben')).toBeVisible();
        expect(screen.getByText('Bitte einen Grund für die Korrektur angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
        expect(createEaInvoiceCorrection).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('zeigt die Servermeldung, wenn die Ursprungsbuchung nicht gefunden wird', async () => {
        vi.mocked(createEaInvoiceCorrection).mockRejectedValue(new Error('Rechnung nicht gefunden.'));
        const user = userEvent.setup();
        renderDialog();
        await fillValidForm(user);

        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        expect(await screen.findByRole('alert')).toHaveTextContent('Rechnung nicht gefunden.');
        expect(onCreated).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });
});

describe('EaCorrectionDialog · Schließen-Konvention (#176)', () => {
    it('bietet genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByRole('dialog', {name: 'Rechnungskorrektur'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
