import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaLeistungstausch, uploadEaDocument, type EaDocument, type EaEntry, type EaReference,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import type { ConfirmOptions } from '../../../components/UIContext';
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

function renderDialog(
    onClose = vi.fn(),
    onCreated = vi.fn(),
    confirm?: (options: ConfirmOptions) => Promise<boolean>,
) {
    const dialog = (
        <EaLeistungstauschDialog
            year={2026}
            month={5}
            entries={[]}
            reference={reference}
            onClose={onClose}
            onCreated={onCreated}
        />
    );
    return renderWithProviders(
        confirm === undefined ? dialog : (
            <ModalConfirmContext.Provider value={{confirm}}>{dialog}</ModalConfirmContext.Provider>
        ),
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

    // #402/Item 11: deutscher Tausenderbetrag im gemeinsamen Feld.
    it('liest „1.234,56“ als 123456 Cent auf beiden Seiten (#402)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await fillComplete(user, '1.234,56');
        await user.click(saveButton());

        const [payload] = vi.mocked(createEaLeistungstausch).mock.calls[0]!;
        expect(payload.income.amount_cents).toBe(123456);
        expect(payload.expense.amount_cents).toBe(123456);
    });

    // #402/Item 11: Null und negativ sind kein Tauschbetrag.
    it('blockiert „0,00“ und „-5,00“ als Betrag (#402)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.type(screen.getByLabelText('Beschreibung'), 'Tausch Fotoshooting');
        const amount = screen.getByLabelText('Betrag (€)');
        await user.type(amount, '0,00');

        expect(screen.getByText('Bitte einen positiven Betrag angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();

        await user.clear(amount);
        await user.type(amount, '-5,00');
        expect(saveButton()).toBeDisabled();
        expect(createEaLeistungstausch).not.toHaveBeenCalled();
    });

    // #393-LOW5/#402/Item 3: Escape verwirft Getipptes nicht still.
    it('fragt vor Escape, wenn Eingaben geändert wurden (#393-LOW5)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderDialog(onClose, vi.fn(), confirm);

        await user.type(screen.getByLabelText('Beschreibung'), 'Tausch Fotoshooting');
        await user.keyboard('{Escape}');

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Tausch Fotoshooting');

        confirm.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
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

    // SB-08: eine selbst getippte Belegnummer überlebt Monats- und
    // Datumswechsel — der Vorschlag folgt nur dem unberührten Feld.
    it('behält eine getippte Belegnummer beim Monats- und Datumswechsel (SB-08)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const receipt = screen.getByLabelText('Belegnummer');
        await user.clear(receipt);
        await user.type(receipt, 'EIGENE-1');

        await user.selectOptions(screen.getByLabelText('Monat'), '2');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('EIGENE-1');

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-08-10'}});
        expect(screen.getByLabelText('Monat')).toHaveValue('8');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('EIGENE-1');
    });

    // SB-09: Upload ok + Buchung schlägt fehl → der Retry verwendet die
    // gespeicherte Dokument-ID statt dieselbe Datei erneut hochzuladen, und
    // die Meldung benennt den bereits gespeicherten Beleg.
    it('verwendet den hochgeladenen Beleg beim Retry wieder und sagt es (SB-09)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'tausch.pdf', {type: 'application/pdf'});
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 12} as EaDocument, ocr: {} as never,
        });
        vi.mocked(createEaLeistungstausch)
            .mockRejectedValueOnce(new Error('422'))
            .mockResolvedValue({
                income: resultEntry('income'),
                expense: resultEntry('expense'),
            });
        renderDialog();

        await user.upload(screen.getByLabelText('Beleg auswählen'), file);
        await fillComplete(user);
        await user.click(saveButton());

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Der Beleg wurde bereits gespeichert und wird beim erneuten Speichern wiederverwendet.');
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);

        await user.click(saveButton());

        await waitFor(() => expect(createEaLeistungstausch).toHaveBeenCalledTimes(2));
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
    });

    // SB-05/SB-07: Tausenderbetrag parst deutsch; Enter im Feld speichert.
    it('liest 1.250,00 als ganze Cent und speichert per Enter im Formular (SB-05/SB-07)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await fillComplete(user, '1.250,00');
        await user.keyboard('{Enter}');

        await waitFor(() => expect(createEaLeistungstausch).toHaveBeenCalledWith(expect.objectContaining({
            income: expect.objectContaining({amount_cents: 125000}),
            expense: expect.objectContaining({amount_cents: 125000}),
        })));
    });

    // SB-10: ohne geladenen Katalog steht ein erklärender Hinweis am Select.
    it('erklärt den leeren Kategorie-Katalog statt nur „—“ zu zeigen (SB-10)', () => {
        renderWithProviders(
            <EaLeistungstauschDialog
                year={2026} month={5} entries={[]} onClose={vi.fn()} onCreated={vi.fn()}/>,
        );

        expect(screen.getAllByText('Kategorien werden geladen …')).toHaveLength(2);
    });
});

describe('EaLeistungstauschDialog · Schließen-Konvention (#176)', () => {
    it('bietet genau eine Icon-only-Schließen-Aktion im Kopf (#176, #293, #468)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderDialog(onClose);
        const dialog = screen.getByRole('dialog', {name: 'Neuer Leistungstausch'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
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
