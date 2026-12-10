import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaLeistungstausch, uploadEaDocument, type EaDocument, type EaEntry, type EaReference,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaLeistungstauschDialog from '../EaLeistungstauschDialog';
import {stubPreviewUrls} from './previewUrlStub';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaLeistungstausch: vi.fn(), uploadEaDocument: vi.fn()};
});

/** D-114: Leistungstausch exists in both managed lists, expense with 60 %. */
const reference = {
    income_kinds: [
        {type: 'Leistungstausch', e1a: '9040 - Erlöse', share_percent: null},
        {type: 'Dienstleistung', e1a: '9040 - Erlöse', share_percent: 100},
    ],
    expense_kinds: [
        {type: 'Leistungstausch', e1a: '9040 - Erlöse', share_percent: 60},
        {type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100},
    ],
} as unknown as EaReference;

const resultEntry = (direction: 'income' | 'expense'): EaEntry => ({
    id: direction === 'income' ? 1 : 2, year: 2026, month: 5, day: 1, direction,
    kind_type: 'Leistungstausch', e1a_code: '9040', business_share: 100,
    amount_cents: 25000, business_amount_cents: 25000, vat_kind: null,
    payment_method: null, project: null, customer: null, receipt_no: 'B-202605-001',
    note: null, checks: [],
});

function renderDialog(onClose = vi.fn(), onCreated = vi.fn()) {
    return renderWithProviders(
        <EaLeistungstauschDialog
            year={2026}
            month={5}
            entries={[]}
            reference={reference}
            onClose={onClose}
            onCreated={onCreated}
        />,
    );
}

const saveButton = () => screen.getByRole('button', {name: 'Leistungstausch speichern'});

/** Every valid save needs an amount and a description; the ticket is prefilled. */
const fillComplete = async (
    user: ReturnType<typeof userEvent.setup>,
    amount = '250',
    description = 'Tausch Fotoshooting',
) => {
    await user.type(screen.getByLabelText('Beschreibung'), description);
    await user.type(screen.getByLabelText('Betrag (€)'), amount);
};

describe('EaLeistungstauschDialog', () => {
    stubPreviewUrls();
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaLeistungstausch).mockResolvedValue({
            income: resultEntry('income'),
            expense: resultEntry('expense'),
        });
    });

    it('wählt Leistungstausch vor und belegt beide Betriebsanteile mit 100 % (D-115)', () => {
        renderDialog();

        expect(screen.getByRole('heading', {name: 'Neuer Leistungstausch'})).toBeVisible();
        expect(screen.getByLabelText('Kategorie Einnahme')).toHaveValue('Leistungstausch');
        expect(screen.getByLabelText('Kategorie Ausgabe')).toHaveValue('Leistungstausch');
        expect(screen.getByLabelText('Betriebsanteil Einnahme (%)')).toHaveValue(100);
        expect(screen.getByLabelText('Betriebsanteil Ausgabe (%)')).toHaveValue(100);
        expect(screen.getByLabelText('Beträge gleich')).toBeChecked();
    });

    it('speichert beide Seiten mit genau einer Anfrage und gemeinsamer Belegnummer (D-115)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onCreated = vi.fn();
        renderDialog(onClose, onCreated);

        const receipt = 'LT-202605-001';
        const receiptField = screen.getByLabelText('Belegnummer');
        await user.clear(receiptField);
        await user.type(receiptField, receipt);
        await fillComplete(user);
        const expenseShare = screen.getByLabelText('Betriebsanteil Ausgabe (%)');
        await user.clear(expenseShare);
        await user.type(expenseShare, '60');
        await user.click(saveButton());

        expect(createEaLeistungstausch).toHaveBeenCalledTimes(1);
        expect(createEaLeistungstausch).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            day: 1,
            description: 'Tausch Fotoshooting',
            receipt_no: receipt,
            income: {type: 'Leistungstausch', amount_cents: 25000, business_share: 100},
            expense: {type: 'Leistungstausch', amount_cents: 25000, business_share: 60},
        });
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('nutzt bei „Beträge gleich" ein einziges Betragsfeld für beide Seiten', async () => {
        const user = userEvent.setup();
        renderDialog();

        expect(screen.getByLabelText('Betrag (€)')).toBeVisible();
        expect(screen.queryByLabelText('Betrag Ausgabe (€)')).not.toBeInTheDocument();
        expect(screen.getByText('Der Betrag gilt für Einnahme und Ausgabe.')).toBeVisible();

        await fillComplete(user, '100');
        await user.click(saveButton());

        const [payload] = vi.mocked(createEaLeistungstausch).mock.calls[0]!;
        expect(payload.income.amount_cents).toBe(10000);
        expect(payload.expense.amount_cents).toBe(10000);
    });

    it('zeigt nach dem Abwählen von „Beträge gleich" ein eigenes Ausgabefeld', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.click(screen.getByLabelText('Beträge gleich'));

        expect(screen.queryByLabelText('Betrag (€)')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Betrag Einnahme (€)')).toBeVisible();
        expect(screen.getByLabelText('Betrag Ausgabe (€)')).toBeVisible();

        await user.type(screen.getByLabelText('Beschreibung'), 'Tausch mit Baranteil');
        await user.type(screen.getByLabelText('Betrag Einnahme (€)'), '250');
        expect(saveButton()).toBeDisabled();

        await user.type(screen.getByLabelText('Betrag Ausgabe (€)'), '90');
        await user.click(saveButton());

        const [payload] = vi.mocked(createEaLeistungstausch).mock.calls[0]!;
        expect(payload.income.amount_cents).toBe(25000);
        expect(payload.expense.amount_cents).toBe(9000);
    });

    it('blockiert unvollständige Eingaben, bevor der Server gefragt wird (D-115)', async () => {
        const user = userEvent.setup();
        renderDialog();

        expect(saveButton()).toBeDisabled();
        expect(createEaLeistungstausch).not.toHaveBeenCalled();

        await fillComplete(user, '250');
        expect(saveButton()).toBeEnabled();

        const receipt = screen.getByLabelText('Belegnummer');
        await user.clear(receipt);
        expect(screen.getByText('Bitte eine Belegnummer angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaLeistungstausch).not.toHaveBeenCalled();
    });

    it('meldet einen ungültigen Betriebsanteil auf Deutsch und blockiert den Save', async () => {
        const user = userEvent.setup();
        renderDialog();

        await fillComplete(user);
        const share = screen.getByLabelText('Betriebsanteil Einnahme (%)');
        await user.clear(share);
        await user.type(share, '7');

        expect(screen.getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaLeistungstausch).not.toHaveBeenCalled();
    });

    it('übernimmt Monat und Tag aus dem Datum und zieht die Belegnummer mit (#79/#80)', async () => {
        const user = userEvent.setup();
        renderDialog();

        expect(screen.getByLabelText('Datum')).toHaveValue('2026-05-01');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('B-202605-001');

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-09-12'}});
        expect(screen.getByLabelText('Monat')).toHaveValue('9');

        await user.selectOptions(screen.getByLabelText('Monat'), '2');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-02-12');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('B-202602-001');

        await fillComplete(user);
        await user.click(saveButton());

        expect(createEaLeistungstausch).toHaveBeenCalledWith(expect.objectContaining({
            month: 2,
            day: 12,
        }));
    });

    it('zeigt einen deutschen Fehler und lässt den Dialog offen, wenn der Server ablehnt', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        vi.mocked(createEaLeistungstausch).mockRejectedValueOnce(new Error('422'));
        renderDialog(onClose);

        await fillComplete(user);
        await user.click(saveButton());

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Der Leistungstausch konnte nicht gespeichert werden.');
        expect(screen.getByRole('dialog', {name: 'Neuer Leistungstausch'})).toBeVisible();
        expect(onClose).not.toHaveBeenCalled();
    });

    it('lädt genau einen Beleg mit der gemeinsamen Belegnummer hoch (#298)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'tausch.pdf', {type: 'application/pdf'});
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 12} as EaDocument, ocr: {} as never,
        });
        renderDialog();

        expect(screen.getByTestId('ea-leistungstausch-receipt-section')).toBeInTheDocument();
        await user.upload(screen.getByLabelText('Beleg auswählen'), file);
        expect(screen.getByTestId('ea-leistungstausch-receipt-preview').querySelector('iframe'))
            .toHaveAttribute('src', 'blob:ea-preview');
        const receipt = screen.getByLabelText('Belegnummer');
        await user.clear(receipt);
        await user.type(receipt, 'LT-202605-001');
        await fillComplete(user);
        await user.click(saveButton());

        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({
            file, year: 2026, month: 5, receipt_no: 'LT-202605-001',
            expected_amount_cents: 25000, expected_date: '2026-05-01', draft_kind: null,
        }));
        expect(createEaLeistungstausch).toHaveBeenCalledTimes(1);
    });

    it('legt keine der beiden Buchungen an, wenn der Beleg-Upload scheitert (#298)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'tausch.pdf', {type: 'application/pdf'});
        vi.mocked(uploadEaDocument).mockRejectedValue(new Error('upload failed'));
        renderDialog();

        await user.upload(screen.getByLabelText('Beleg auswählen'), file);
        await fillComplete(user);
        await user.click(saveButton());

        expect(screen.getByRole('alert'))
            .toHaveTextContent('Der Beleg konnte nicht hochgeladen werden.');
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(createEaLeistungstausch).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Tausch Fotoshooting');
    });
});

describe('EaLeistungstauschDialog · Schließen-Konvention (#176)', () => {
    it('bietet genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderDialog(onClose);
        const dialog = screen.getByRole('dialog', {name: 'Neuer Leistungstausch'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
        // D-114/D-115 bleiben unberührt: der Leistungstausch behält seinen Fußweg.
        expect(within(dialog).getAllByRole('button', {name: 'Abbrechen'})).toHaveLength(1);
    });
});

// #404: Datumsfeld mit `max`=heute; die deutsche 422-Feldmeldung wird
// unverändert gezeigt statt des allgemeinen Fallbacks.
describe('EaLeistungstauschDialog · Zukunftsdatum (#404)', () => {
    const localTodayIso = (): string => {
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        return `${now.getFullYear()}-${month}-${day}`;
    };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaLeistungstausch).mockResolvedValue({
            income: resultEntry('income'),
            expense: resultEntry('expense'),
        });
    });

    it('setzt max auf das lokale Heute', () => {
        renderDialog();

        expect(screen.getByLabelText('Datum')).toHaveAttribute('max', localTodayIso());
    });

    it('zeigt die deutsche 422-Feldmeldung unverändert', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onCreated = vi.fn();
        vi.mocked(createEaLeistungstausch).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {day: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        renderDialog(onClose, onCreated);

        await fillComplete(user);
        await user.click(saveButton());

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Das Datum darf nicht in der Zukunft liegen.');
        expect(onCreated).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();
    });
});
