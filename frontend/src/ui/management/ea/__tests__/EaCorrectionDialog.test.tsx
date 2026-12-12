import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaInvoiceCorrection, type EaEntry } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import { UIContext } from '../../../components/UIContext';
import EaCorrectionDialog from '../EaCorrectionDialog';

// The real module is fully mocked: the working tree currently carries an
// unrelated syntax error in `useEa.ts`, so `importOriginal()` cannot parse it.
vi.mock('../../../../logic/useEa', () => ({
    createEaInvoiceCorrection: vi.fn(),
    // RE-04: der Dialog importiert den deutschen Parser aus
    // `eaPaymentBalancesApi`, das seinerseits `revalidateEa` importiert.
    revalidateEa: vi.fn(),
    EUR_MONTHS: [
        'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
        'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
    ],
}));

const onClose = vi.fn();
const onCreated = vi.fn();
const showToastMock = vi.fn();

const MONTH_NAMES = [
    'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

const localTodayIso = (): string => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
};

const tomorrowIso = (): string => {
    const now = new Date();
    now.setDate(now.getDate() + 1);
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
};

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

function renderDialog(target: EaEntry = entry, entries?: EaEntry[]) {
    return renderWithProviders(
        <UIContext.Provider value={{
            confirm: vi.fn().mockResolvedValue(true),
            showToast: showToastMock,
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        }}>
            <EaCorrectionDialog entry={target} entries={entries} onClose={onClose} onCreated={onCreated}/>
        </UIContext.Provider>,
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

    it('belegt Rechnungsnummer, Ursprungsbetrag und Ursprungsdatum aus der Buchung vor', () => {
        renderDialog();

        expect(screen.getByText('P-2026-0005-0001')).toBeVisible();
        // Ursprungsbetrag und (ohne übergebene Einträge) der als Obergrenze
        // angezeigte noch mögliche Betrag zeigen denselben Wert.
        expect(screen.getAllByText(/1\.200,00\s*€/).length).toBeGreaterThanOrEqual(2);
        expect(screen.getByText('Noch möglich')).toBeVisible();
        expect(screen.getByText('Ursprungsdatum')).toBeVisible();
        expect(screen.getByText('04.05.2026')).toBeVisible();
        // RE-05: ohne Einträge sagt der Dialog ehrlich, dass der Server die
        // Summe aller Teilrückzahlungen prüft.
        expect(screen.getByText(/Bereits gebuchte Teilrückzahlungen werden vom Server/)).toBeVisible();
        // RE-03: das Rückzahlungsdatum startet heute und zeigt seinen Zeitraum.
        const today = new Date();
        expect(screen.getByLabelText('Rückzahlungsdatum')).toHaveValue(localTodayIso());
        expect(screen.getByTestId('ea-correction-period')).toHaveTextContent(
            `Gebucht in ${MONTH_NAMES[today.getMonth()]} ${today.getFullYear()}`,
        );
        // Keine freie Rechnungsnummer: der Bezug kommt ausschließlich aus der Buchung.
        expect(screen.queryByLabelText('Rechnungsnummer')).not.toBeInTheDocument();
    });

    // RE-03: der Zielzeitraum ist das Rückzahlungsdatum (Folge monats), nicht
    // der Ursprungsmonat. RE-06: der Erfolg wird per Toast mit Betrag und
    // Zeitraum bestätigt.
    it('bucht die Korrektur im Zeitraum des Rückzahlungsdatums und zeigt einen Erfolgstoast', async () => {
        const user = userEvent.setup();
        renderDialog();
        fireEvent.change(screen.getByLabelText('Rückzahlungsdatum'), {target: {value: '2026-06-15'}});
        expect(screen.getByTestId('ea-correction-period')).toHaveTextContent('Gebucht in Juni 2026');
        await fillValidForm(user);

        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        await waitFor(() => expect(createEaInvoiceCorrection).toHaveBeenCalledWith({
            invoice_number: 'P-2026-0005-0001',
            refund_cents: 7000,
            reason: 'Teilweise erstattet',
            year: 2026,
            month: 6,
            day: 15,
        }));
        expect(showToastMock).toHaveBeenCalledWith(
            'success',
            'Rückzahlung über 70,00 € gebucht (Juni 2026).',
        );
        expect(onCreated).toHaveBeenCalledOnce();
        expect(onClose).toHaveBeenCalledOnce();
    });

    it('bucht ohne Datumsänderung am heutigen Tag im heutigen Zeitraum (RE-03)', async () => {
        const user = userEvent.setup();
        renderDialog();
        await fillValidForm(user);

        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        const today = new Date();
        await waitFor(() => expect(createEaInvoiceCorrection).toHaveBeenCalledWith(expect.objectContaining({
            refund_cents: 7000,
            year: today.getFullYear(),
            month: today.getMonth() + 1,
            day: today.getDate(),
        })));
    });

    it('erfindet ohne Buchungstag der Ursprungsbuchung keine Tageszahl (RE-03)', async () => {
        const user = userEvent.setup();
        renderDialog({...entry, day: null} as unknown as EaEntry);
        expect(screen.getByText('Mai 2026')).toBeVisible();
        fireEvent.change(screen.getByLabelText('Rückzahlungsdatum'), {target: {value: '2026-06-15'}});
        await fillValidForm(user);

        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        await waitFor(() => expect(createEaInvoiceCorrection).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            month: 6,
            day: 15,
        })));
    });

    it('sperrt die Korrektur ohne hinterlegte Rechnungsnummer und erklärt warum', async () => {
        const user = userEvent.setup();
        renderDialog(entryWithoutReceipt);

        expect(screen.getByText(/wird erst mit der Abschlussvorbereitung vergeben/)).toBeVisible();
        expect(screen.getByText('Wird erst mit der Abschlussvorbereitung vergeben')).toBeVisible();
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

        expect(await screen.findByText('Bitte einen gültigen Rückzahlungsbetrag über null angeben, z. B. 1.234,56.')).toBeVisible();
        expect(screen.getByText('Bitte einen Grund für die Korrektur angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
        expect(createEaInvoiceCorrection).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });

    // RE-04: deutsches Format mit Tausenderpunkt wird zu ganzen Cent; die
    // Float-Falle `8,29` bleibt 829; ungültige Eingaben zeigen die deutsche
    // Meldung und lassen nichts senden.
    it.each([
        ['1.200,00', 120000],
        ['8,29', 829],
    ])('liest den Rückzahlungsbetrag %s als %s ganze Cent (RE-04)', async (input, expectedCents) => {
        const user = userEvent.setup();
        renderDialog();

        await user.type(screen.getByLabelText('Rückzahlung (€)'), input);
        await user.type(screen.getByLabelText('Grund der Korrektur'), 'Teilweise erstattet');
        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        await waitFor(() => expect(createEaInvoiceCorrection).toHaveBeenCalledWith(expect.objectContaining({
            refund_cents: expectedCents,
        })));
    });

    it.each(['70,005', '0,00', '1e3', '-70,00', '-5,00'])(
        'lehnt den Rückzahlungsbetrag %s auf Deutsch ab (RE-04)',
        async (input) => {
            const user = userEvent.setup();
            renderDialog();

            await user.type(screen.getByLabelText('Rückzahlung (€)'), input);
            await user.type(screen.getByLabelText('Grund der Korrektur'), 'Teilweise erstattet');
            await user.tab();

            expect(screen.getByText('Bitte einen gültigen Rückzahlungsbetrag über null angeben, z. B. 1.234,56.')).toBeVisible();
            expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
            expect(createEaInvoiceCorrection).not.toHaveBeenCalled();
        },
    );

    it('lehnt ein Rückzahlungsdatum in der Zukunft ab (RE-03)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dateInput = screen.getByLabelText('Rückzahlungsdatum');
        fireEvent.change(dateInput, {target: {value: tomorrowIso()}});
        fireEvent.blur(dateInput);
        await fillValidForm(user);
        await user.tab();

        expect(screen.getByText('Das Rückzahlungsdatum darf nicht in der Zukunft liegen.')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
        expect(createEaInvoiceCorrection).not.toHaveBeenCalled();
    });

    it('lehnt ein ungültiges Rückzahlungsdatum auf Deutsch ab (RE-03)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dateInput = screen.getByLabelText('Rückzahlungsdatum');
        fireEvent.change(dateInput, {target: {value: '2026-02-31'}});
        fireEvent.blur(dateInput);
        await fillValidForm(user);
        await user.tab();

        expect(screen.getByText('Bitte ein gültiges Rückzahlungsdatum angeben (JJJJ-MM-TT)')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
        expect(createEaInvoiceCorrection).not.toHaveBeenCalled();
    });

    // RE-05: mit übergebenen Einträgen zeigt der Dialog die bereits
    // korrigierte Summe, kappt die Eingabe am Restbetrag und nennt die
    // Grenze in der Ablehnung. Eine Korrektur einer anderen Rechnung zählt
    // nicht mit.
    it('kappt den Rückzahlungsbetrag am noch möglichen Restbetrag (RE-05)', async () => {
        const user = userEvent.setup();
        const existingCorrection = {
            ...entry,
            id: 99,
            amount_cents: -30000,
            business_amount_cents: -30000,
            category: 'Rechnungskorrektur',
            external_id: 'invoice-correction:P-2026-0005-0001:30000:2026-5-4',
        } as unknown as EaEntry;
        const foreignCorrection = {
            ...entry,
            id: 100,
            amount_cents: -5000,
            business_amount_cents: -5000,
            category: 'Rechnungskorrektur',
            receipt_no: 'P-2026-0009-0001',
            external_id: 'invoice-correction:P-2026-0009-0001:5000:2026-5-4',
        } as unknown as EaEntry;
        renderDialog(entry, [entry, existingCorrection, foreignCorrection]);

        expect(screen.getByText('Bereits korrigiert')).toBeVisible();
        expect(screen.getByText(/300,00\s*€/)).toBeVisible();
        expect(screen.getByText('Noch möglich')).toBeVisible();
        expect(screen.getAllByText(/900,00\s*€/).length).toBeGreaterThanOrEqual(1);

        const refund = screen.getByLabelText('Rückzahlung (€)');
        await user.type(refund, '900,01');
        await user.type(screen.getByLabelText('Grund der Korrektur'), 'Teilweise erstattet');
        await user.tab();

        expect(screen.getByText(/überschreitet den noch möglichen Rückzahlungsbetrag von 900,00 €/)).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeDisabled();
        expect(createEaInvoiceCorrection).not.toHaveBeenCalled();

        await user.clear(refund);
        await user.type(refund, '900,00');
        await waitFor(() => expect(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'})).toBeEnabled());
        await user.click(screen.getByRole('button', {name: 'Rechnungskorrektur buchen'}));

        await waitFor(() => expect(createEaInvoiceCorrection).toHaveBeenCalledWith(expect.objectContaining({
            refund_cents: 90000,
        })));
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
    it('bietet genau eine Icon-only-Schließen-Aktion im Kopf (#176, #293, #468)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const dialog = screen.getByRole('dialog', {name: 'Rechnungskorrektur'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
