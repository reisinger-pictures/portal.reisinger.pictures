import { describe, expect, it, vi, beforeEach } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaEntry, uploadEaDocument, type EaDocument, type EaEntry, type EaReference } from '../../../../logic/useEa';
import {EA_DOCUMENT_MAX_BYTES} from '../../../../logic/useEaDocumentIntake';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import { UIContext } from '../../../components/UIContext';
import EaEntryDialog, {type EaEntryDraft} from '../EaEntryDialog';
import {stubPreviewUrls} from './previewUrlStub';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaEntry: vi.fn(), uploadEaDocument: vi.fn()};
});

const reference = {
    expense_kinds: [
        {type: 'Privatanteil', e1a: null, share_percent: 0},
        {type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100},
        // D-107/D-108: die Kategorie „Wareneinkäufe" trägt KZ 9100.
        {type: 'Wareneinkäufe', e1a: '9100 - Waren', share_percent: 100},
        // D-110: ohne Kataloganteil gilt 100 % als Vorgabe.
        {type: 'Ohne Vorgabe', e1a: null, share_percent: null},
    ],
    income_kinds: [],
    payment_methods: [
        {kind: 'Bankkonto', opening_balance_cents: null},
        {kind: 'Bar', opening_balance_cents: 10000},
    ],
    ea_projects: [{id: 7, name: 'Projekt A'}],
    vat_kinds: ['Reverse Charge 20 %', 'IG-Erwerb 20 %'],
} as unknown as EaReference;

const incomeReference = {
    ...reference,
    income_kinds: [
        {type: 'Honorar', e1a: '9040 - Honorare', share_percent: 100},
        // EUE-034: E1B muss als E1B ankommen, nicht als 9040/E1A.
        {type: 'Vermietung Einnahmen', e1a: 'E1B 9460 - Mieteinnahmen', share_percent: 100},
    ],
} as unknown as EaReference;

const entry = (month: number, receiptNo: string | null): EaEntry =>
    ({year: 2026, month, receipt_no: receiptNo} as unknown as EaEntry);

function renderDialog(
    direction: 'income' | 'expense' = 'expense',
    entries: EaEntry[] = [],
    referenceData: EaReference = reference,
    month?: number,
    year = 2026,
) {
    return renderWithProviders(
        <EaEntryDialog
            year={year}
            month={month}
            direction={direction}
            entries={entries}
            reference={referenceData}
            onClose={() => {}}
            onCreated={() => {}}
        />,
    );
}

const saveButton = () => screen.getByRole('button', {name: 'Buchung speichern'});
const categorySelect = () => screen.getByLabelText('Kategorie');

/** D-104: die Beschreibung ist Pflicht, jeder gültige Save-Fall füllt sie aus. */
const fillDescription = async (user: ReturnType<typeof userEvent.setup>, text = 'E2E Buchung') => {
    await user.type(screen.getByLabelText('Beschreibung'), text);
};

describe('EaEntryDialog', () => {
    stubPreviewUrls();
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaEntry).mockResolvedValue(undefined);
    });

    // #235: every multi-option reference select is sorted with localeCompare('de')
    // on a render copy, so values/IDs stay untouched while labels read alphabetically.
    it('sorts kinds, payment methods, projects and VAT kinds alphabetically (#235)', () => {
        const unsortedReference = {
            expense_kinds: [
                {type: 'Wareneinkäufe', e1a: null, share_percent: 100},
                {type: 'Andere Anlagegüter', e1a: null, share_percent: 100},
                {type: 'Freelancer', e1a: null, share_percent: 100},
            ],
            income_kinds: [],
            payment_methods: [
                {kind: 'Überweisung', opening_balance_cents: null},
                {kind: 'Bar', opening_balance_cents: null},
                {kind: 'Kreditkarte', opening_balance_cents: null},
            ],
            ea_projects: [
                {id: 3, name: 'Zeta'},
                {id: 1, name: 'Alpha'},
                {id: 2, name: 'Beta'},
            ],
            vat_kinds: ['Reverse Charge 20 %', 'IG-Erwerb 20 %', 'Kein Ausweis'],
        } as unknown as EaReference;
        renderDialog('expense', [], unsortedReference);

        const optionsOf = (select: HTMLElement) => Array.from(select.querySelectorAll('option'))
            .filter((option) => option.value !== '')
            .map((option) => ({label: option.textContent ?? '', value: option.value}));
        const expectGermanOrder = (options: {label: string}[], expected: string[]) => {
            expect(options.map((option) => option.label))
                .toEqual([...expected].sort((left, right) => left.localeCompare(right, 'de')));
        };

        const kinds = optionsOf(categorySelect());
        expectGermanOrder(kinds, ['Wareneinkäufe', 'Andere Anlagegüter', 'Freelancer']);
        expect(kinds.map((option) => option.value).sort())
            .toEqual(['Andere Anlagegüter', 'Freelancer', 'Wareneinkäufe']);

        const paymentMethods = optionsOf(screen.getByLabelText('Zahlungsart'));
        expectGermanOrder(paymentMethods, ['Überweisung', 'Bar', 'Kreditkarte']);
        expect(paymentMethods.map((option) => option.value).sort())
            .toEqual(['Bar', 'Kreditkarte', 'Überweisung']);

        const projects = optionsOf(screen.getByLabelText('EA-Projekt'));
        expectGermanOrder(projects, ['Zeta', 'Alpha', 'Beta']);
        expect(projects.map((option) => option.value).sort()).toEqual(['1', '2', '3']);

        const vatKinds = optionsOf(screen.getByLabelText('USt-Behandlung'));
        expectGermanOrder(vatKinds, ['Reverse Charge 20 %', 'IG-Erwerb 20 %', 'Kein Ausweis']);
        expect(vatKinds.map((option) => option.value).sort())
            .toEqual(['IG-Erwerb 20 %', 'Kein Ausweis', 'Reverse Charge 20 %']);
    });

    const svDraft = {
        month: 6,
        kindType: 'Bürobedarf',
        amountCents: 48192,
        businessShare: 100,
        description: 'Sozialversicherung Q2 2026',
        draftKind: 'sv' as const,
    };

    function renderSvDialog() {
        return renderWithProviders(
            <EaEntryDialog
                year={2026}
                month={3}
                direction="expense"
                entries={[]}
                reference={reference}
                draft={svDraft}
                onClose={() => {}}
                onCreated={() => {}}
            />,
        );
    }

    function renderIntakeDialog(draft: EaEntryDraft) {
        return renderWithProviders(
            <EaEntryDialog
                year={2026}
                month={3}
                direction="expense"
                entries={[]}
                reference={reference}
                draft={draft}
                onClose={() => {}}
                onCreated={() => {}}
            />,
        );
    }

    async function uploadSvReceipt(user: ReturnType<typeof userEvent.setup>) {
        const file = new File(['%PDF-1.4 sv'], 'sv-abbuchung.pdf', {type: 'application/pdf'});
        await user.upload(screen.getByLabelText('Beleg auswählen'), file);
        await user.click(screen.getByRole('button', {name: 'Beleg prüfen'}));

        return file;
    }

    const analysis = (overrides: Record<string, unknown> = {}) => ({
        status: 'deviation',
        reason_code: null,
        reason: null,
        text: 'Gutschrift der SV-Beiträge / Gesamt 99,00 €',
        external_receipt_no: 'SV-2026-6',
        date: '2026-06-02',
        amount_cents: 9900,
        expected_amount_cents: 48192,
        expected_date: null,
        candidates: [],
        checked_at: '2026-11-29T10:00:00+00:00',
        ...overrides,
    });

    it('takes the business share from the selected reference kind (EUE-033/048)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Privatanteil');
        expect(screen.getByLabelText('Betriebsanteil (%)')).toHaveValue(0);

        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            business_share: 0,
            e1a_code: null,
        }));
    });

    // #170: der Vorgabewert der Kategorie gilt nur beim ersten Setzen. Ein
    // selbst eingetragener Anteil bleibt bei einem Kategoriewechsel stehen.
    it('überschreibt einen selbst eingetragenen Anteil beim Kategoriewechsel nicht (#170)', async () => {
        const user = userEvent.setup();
        renderDialog();
        const share = screen.getByLabelText('Betriebsanteil (%)');

        await user.clear(share);
        await user.type(share, '40');
        expect(share).toHaveValue(40);

        await user.selectOptions(categorySelect(), 'Privatanteil');
        expect(share).toHaveValue(40);

        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Privatanteil',
            business_share: 40,
        }));
    });

    // D-110: kein Anteil in der Katalogzeile → 100 % Vorgabe, überschreibbar.
    it('defaults to 100 % when the catalog row has no share (D-110)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Ohne Vorgabe');
        const share = screen.getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveValue(100);
        await user.clear(share);
        await user.type(share, '60');
        expect(share).toHaveValue(60);

        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Ohne Vorgabe',
            category: 'Ohne Vorgabe',
            business_share: 60,
        }));
    });

    it('sends payment method and project id from the reference lists (EUE-005/006)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.selectOptions(screen.getByLabelText('Zahlungsart'), 'Bar');
        await user.selectOptions(screen.getByLabelText('EA-Projekt'), '7');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            payment_method: 'Bar',
            ea_project_id: 7,
        }));
    });

    it('sends null when no payment method or project is selected (EUE-005/006)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            payment_method: null,
            ea_project_id: null,
        }));
    });

    it('rejects an invalid amount and keeps the save button disabled', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), 'abc');
        await user.tab();

        expect(screen.getByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    // #240: der Anlegen-Dialog akzeptierte zu große (unsichere) Cent-Werte,
    // der Bearbeiten-Dialog nicht. Beide nutzen jetzt dieselbe Grenze.
    it('rejects an amount outside safe whole cents', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '10000000000000000');
        await user.tab();

        expect(screen.getByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    // #221/#239: Escape verwirft getippte Werte nicht still; erst die
    // Bestätigung schließt den Dialog.
    it('asks before Escape discards typed input', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderWithProviders(
            <ModalConfirmContext.Provider value={{confirm}}>
                <EaEntryDialog
                    year={2026}
                    direction="expense"
                    entries={[]}
                    reference={reference}
                    onClose={onClose}
                    onCreated={() => {}}
                />
            </ModalConfirmContext.Provider>,
        );

        await user.type(screen.getByLabelText('Beschreibung'), 'Angefangene Buchung');
        await user.keyboard('{Escape}');

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Angefangene Buchung');

        confirm.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await expect.poll(() => onClose.mock.calls.length).toBe(1);
    });

    it('rejects an unparseable amount and a fractional-share value', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '-5x');
        const share = screen.getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '7');
        await user.tab();

        expect(screen.getByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(screen.getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();
    });

    // BE-01: manuell getipptes deutsches Format mit Tausenderpunkt wird als
    // ganze Cent gesendet — kein NaN, kein Float-Runden.
    it('liest einen manuell getippten Betrag mit Tausenderpunkt als ganze Cent (BE-01)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '1.234,56');
        await fillDescription(user);
        expect(saveButton()).toBeEnabled();

        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            amount_cents: 123456,
        }));
    });

    it('lehnt einen Betrag mit drei Nachkommastellen mit deutscher Meldung ab (BE-01)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '1.234,567');
        await fillDescription(user);
        await user.tab();

        expect(screen.getByText('Bitte einen gültigen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    // #105: Korrekturbuchungen sind negativ (−70,00 € R-2026-005, −5,00 € A1-GUT).
    it('akzeptiert einen negativen Betrag und sendet die negativen Cent (#105)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '-70,00');
        await fillDescription(user);
        expect(screen.getByText('Negative Beträge kennzeichnen eine Korrektur.')).toBeVisible();
        expect(saveButton()).toBeEnabled();

        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            amount_cents: -7000,
            business_share: 100,
        }));
    });

    it('rundet einen negativen Betrag ohne Nachkommastellen auf ganze Cent (#105)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '-5');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            amount_cents: -500,
        }));
    });

    // D-107: category ist der Katalogname, identisch mit kind_type — kein Freitext.
    it('sendet den gewählten Katalognamen als Kategorie und Art (D-107)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Bürobedarf',
            category: 'Bürobedarf',
            e1a_code: '9230',
        }));
    });

    it('zeigt Kennzahl und Bezeichnung aus derselben Katalogzeile (D-107)', async () => {
        const user = userEvent.setup();
        renderDialog();

        expect(screen.getByTestId('ea-kind-details')).toHaveTextContent('Kennzahl und Bezeichnung');
        await user.selectOptions(categorySelect(), 'Wareneinkäufe');

        expect(screen.getByTestId('ea-kind-details')).toHaveTextContent('→ 9100 · Waren');
        expect(screen.getByLabelText('Betriebsanteil (%)')).toHaveValue(100);
    });

    it('blockiert den Save bei leerer Pflicht-Kategorie (D-107)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.type(screen.getByLabelText('Betrag (€)'), '10');
        await user.selectOptions(categorySelect(), '');

        expect(screen.getByText('Bitte eine Kategorie auswählen')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    // D-117: kein 9100-Bestätigungsdialog mehr. Der offene WEB-Posten ist ein
    // Monats-Check (D-118), keine Speicher-Sperre.
    it('speichert KZ 9100 ohne Bestätigungsdialog (D-117)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Wareneinkäufe');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);

        expect(screen.queryByTestId('ea-web-confirmation')).not.toBeInTheDocument();
        expect(saveButton()).toBeEnabled();

        await user.click(saveButton());
        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Wareneinkäufe',
            category: 'Wareneinkäufe',
            e1a_code: '9100',
        }));
    });

    it('lässt einen Kategoriewechsel ohne WEB-Rückfrage zu (D-117)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Wareneinkäufe');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        expect(saveButton()).toBeEnabled();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        expect(screen.queryByTestId('ea-web-confirmation')).not.toBeInTheDocument();
        expect(saveButton()).toBeEnabled();
    });

    // EUE-034: E1B darf nicht zu 9040/E1A werden.
    it('sendet bei Vermietung E1B 9460 statt 9040 (EUE-034)', async () => {
        const user = userEvent.setup();
        renderDialog('income', [], incomeReference);

        await user.selectOptions(categorySelect(), 'Vermietung Einnahmen');
        expect(screen.getByTestId('ea-kind-details')).toHaveTextContent('→ E1B 9460 · Mieteinnahmen');
        await user.type(screen.getByLabelText('Betrag (€)'), '500');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Vermietung Einnahmen',
            category: 'Vermietung Einnahmen',
            e1a_code: 'E1B 9460',
        }));
    });

    it('lässt eine normale Einnahme unverändert bei 9040 (EUE-034)', async () => {
        const user = userEvent.setup();
        renderDialog('income', [], incomeReference);

        await user.selectOptions(categorySelect(), 'Honorar');
        await user.type(screen.getByLabelText('Betrag (€)'), '120');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            e1a_code: '9040',
        }));
    });

    it('sendet die getrimmte Beschreibung im Payload (#106)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user, 'Papier und Toner');
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            description: 'Papier und Toner',
        }));
    });

    // D-104: unvollständige Buchungen werden im Formular blockiert, nicht erst per 422.
    it('verlangt eine Beschreibung, bevor gespeichert wird (D-104)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        const description = screen.getByLabelText('Beschreibung');
        await user.type(description, 'x');
        await user.clear(description);

        expect(screen.getByText('Bitte eine Beschreibung angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    it('lehnt eine Beschreibung über 190 Zeichen ab (#106)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        fireEvent.change(screen.getByLabelText('Beschreibung'), {target: {value: 'B'.repeat(191)}});
        await user.tab();

        expect(screen.getByText('Beschreibung darf höchstens 190 Zeichen lang sein')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    it('rejects a month outside 1..12', async () => {
        const user = userEvent.setup();
        renderDialog();

        const month = screen.getByLabelText('Monat');
        const invalid = document.createElement('option');
        invalid.value = '13';
        invalid.textContent = '13';
        month.append(invalid);
        await user.selectOptions(month, '13');
        await user.tab();

        expect(screen.getByText('Monat zwischen 1 und 12 wählen')).toBeVisible();
        expect(saveButton()).toBeDisabled();
    });

    it('accepts a zero amount with a comma separator and rounds fractional cents', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '0,00');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            amount_cents: 0,
            business_share: 100,
            e1a_code: '9230',
        }));
    });

    it('fixiert die Richtung über die Props und zeigt keinen Richtung-Select (#79)', async () => {
        const user = userEvent.setup();
        renderDialog('income', [], incomeReference);

        expect(screen.getByRole('heading', {name: 'Neue Einnahme'})).toBeVisible();
        expect(screen.queryByLabelText('Richtung')).toBeNull();
        expect(screen.queryByRole('option', {name: 'Bürobedarf'})).toBeNull();
        expect(screen.getByRole('option', {name: 'Honorar'})).toBeInTheDocument();

        await user.selectOptions(categorySelect(), 'Honorar');
        await user.type(screen.getByLabelText('Betrag (€)'), '120');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            direction: 'income',
            kind_type: 'Honorar',
        }));
    });

    it('zeigt den Privatanteil live zum Betriebsanteil (#79)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const share = screen.getByLabelText('Betriebsanteil (%)');
        expect(share.tagName).toBe('INPUT');
        expect(share).toHaveAttribute('type', 'number');
        expect(share).toHaveAttribute('min', '0');
        expect(share).toHaveAttribute('max', '100');
        expect(share).toHaveAttribute('step', '5');
        expect(screen.getByText('Privatanteil: 0 %')).toBeVisible();

        await user.clear(share);
        await user.type(share, '25');
        expect(screen.getByText('Privatanteil: 75 %')).toBeVisible();
    });

    it('verlangt ein Datum und meldet ein fehlendes Datum auf Deutsch (#80)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const date = screen.getByLabelText('Datum');
        expect(date).toBeRequired();
        expect(date).toHaveValue('2026-01-01');
        expect(screen.getByLabelText('Monat')).toHaveValue('1');

        date.focus();
        fireEvent.change(date, {target: {value: ''}});
        await user.tab();

        expect(screen.getByText('Bitte ein gültiges Datum (JJJJ-MM-TT) angeben')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    it('schlägt die Belegnummer aus den vorhandenen Buchungen vor und zieht mit dem Monat mit (#79)', async () => {
        const user = userEvent.setup();
        renderDialog('expense', [entry(1, 'B-202601-001'), entry(1, 'B-202601-004'), entry(2, 'B-202602-009')]);

        const receipt = screen.getByLabelText('Belegnummer');
        expect(receipt).toHaveValue('B-202601-005');

        await user.selectOptions(screen.getByLabelText('Monat'), '2');
        expect(receipt).toHaveValue('B-202602-010');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-02-01');
    });

    // BE-03: eine selbst getippte Belegnummer wird vom Monatswechsel nicht
    // still vom neuen Vorschlag überschrieben.
    it('behält eine getippte Belegnummer beim Monatswechsel (BE-03)', async () => {
        const user = userEvent.setup();
        renderDialog('expense', [entry(1, 'B-202601-001'), entry(1, 'B-202601-004'), entry(2, 'B-202602-009')]);

        const receipt = screen.getByLabelText('Belegnummer');
        await user.clear(receipt);
        await user.type(receipt, 'PAPIER-42');
        expect(receipt).toHaveValue('PAPIER-42');

        await user.selectOptions(screen.getByLabelText('Monat'), '2');
        expect(receipt).toHaveValue('PAPIER-42');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-02-01');
    });

    // BE-02: nach dem Speichern nennt ein Erfolgs-Toast Betrag und den
    // Buchungsmonat — auch wenn dieser Monat nicht der sichtbare Cockpit-Monat ist.
    it('meldet den Speichererfolg mit Betrag und Buchungsmonat (BE-02)', async () => {
        const user = userEvent.setup();
        const showToast = vi.fn();
        renderWithProviders(
            <UIContext.Provider value={{
                confirm: vi.fn().mockResolvedValue(true),
                showToast,
                hasUnsavedChanges: false,
                setUnsavedChanges: vi.fn(),
            }}>
                <EaEntryDialog
                    year={2026}
                    month={1}
                    direction="expense"
                    entries={[]}
                    reference={reference}
                    onClose={() => {}}
                    onCreated={() => {}}
                />
            </UIContext.Provider>,
        );

        await user.selectOptions(screen.getByLabelText('Monat'), '2');
        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({month: 2, amount_cents: 5000}));
        await waitFor(() => expect(showToast).toHaveBeenCalledWith(
            'success',
            expect.stringContaining('50,00 €'),
        ));
        expect(showToast).toHaveBeenCalledWith(
            'success',
            expect.stringContaining('Februar 2026'),
        );
    });

    // F18: die 2026-Ausnahme (D-122) ist eine bewusste Entscheidung. Der
    // Hinweis erklärt sie, ohne den Vorschlag oder die Nummernlogik zu ändern.
    it('erklärt die bewusst beibehaltene B-Nummer im 2026-Buchungsdialog (#203)', () => {
        renderDialog('expense', [], reference, 11);

        const hint = screen.getByTestId('ea-receipt-number-hint');
        expect(hint).toBeVisible();
        expect(hint).toHaveTextContent(/Für 2026 bleibt „B-…“ bewusst die Vorgabe/);
        expect(hint).toHaveTextContent('E/A-Präfixe gelten ab 2027');
        expect(hint).toHaveTextContent('Eigene Nr.');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('B-202611-001');
    });

    it('zeigt den 2026-Hinweis ab 2027 nicht und lässt den E/A-Vorschlag unverändert (#203)', () => {
        renderDialog('expense', [], reference, 11, 2027);

        expect(screen.queryByTestId('ea-receipt-number-hint')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('A-2027-001');
    });

    it('sendet Tag und vorgeschlagene Belegnummer im Payload (#79/#80)', async () => {
        const user = userEvent.setup();
        renderDialog('expense', [entry(3, 'B-202603-002')]);

        await user.selectOptions(screen.getByLabelText('Monat'), '3');
        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-03-15'}});
        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            month: 3,
            day: 15,
            receipt_no: 'B-202603-003',
        }));
    });

    it('startet im im Cockpit gewählten Monat statt im Januar (#88)', () => {
        renderDialog('expense', [], reference, 5);

        expect(screen.getByLabelText('Monat')).toHaveValue('5');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-05-01');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('B-202605-001');
    });

    it('zieht Datum und Belegnummer vom gewählten Startmonat aus mit (#88)', async () => {
        const user = userEvent.setup();
        renderDialog('expense', [entry(5, 'B-202605-003'), entry(6, 'B-202606-002')], reference, 5);

        const month = screen.getByLabelText('Monat');
        expect(month).toHaveValue('5');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-05-01');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('B-202605-004');

        await user.selectOptions(month, '6');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-06-01');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('B-202606-003');
    });

    it('zieht das Datum beim Monatswechsel mit und klemmt den Tag auf den Monatsletzten (#80)', async () => {
        const user = userEvent.setup();
        renderDialog();

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-03-31'}});
        expect(screen.getByLabelText('Monat')).toHaveValue('3');

        await user.selectOptions(screen.getByLabelText('Monat'), '2');

        expect(screen.getByLabelText('Datum')).toHaveValue('2026-02-28');
        expect(screen.getByLabelText('Monat')).toHaveValue('2');
    });

    it('zieht den Monats-Select beim Ändern des Datums mit (#80)', () => {
        renderDialog();

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-09-12'}});

        expect(screen.getByLabelText('Monat')).toHaveValue('9');
    });

    it('sendet als Monat den Monat des Datums, nicht den stehengebliebenen Select-Wert (#80)', async () => {
        const user = userEvent.setup();
        renderDialog();

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-07-04'}});
        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            month: 7,
            day: 4,
        }));
    });

    it('sendet die gewählte USt-Behandlung als vat_kind, sonst null (EUE-039/040)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.selectOptions(screen.getByLabelText('USt-Behandlung'), 'IG-Erwerb 20 %');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            vat_kind: 'IG-Erwerb 20 %',
        }));
    });

    it('sendet vat_kind null ohne Auswahl (EUE-039/040)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            vat_kind: null,
        }));
    });

    it('füllt den SV-Entwurf vor und sendet erst nach dem Speichern (#179)', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <EaEntryDialog
                year={2026}
                month={3}
                direction="expense"
                entries={[]}
                reference={reference}
                draft={{
                    month: 6,
                    kindType: 'Bürobedarf',
                    amountCents: 48192,
                    businessShare: 100,
                    description: 'Sozialversicherung Q2 2026',
                }}
                onClose={() => {}}
                onCreated={() => {}}
            />,
        );

        // Der Entwurf hat noch nichts gebucht.
        expect(createEaEntry).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Monat')).toHaveValue('6');
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-06-01');
        expect(categorySelect()).toHaveValue('Bürobedarf');
        expect(screen.getByLabelText('Betrag (€)')).toHaveValue('481,92');
        expect(screen.getByLabelText('Betriebsanteil (%)')).toHaveValue(100);
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Sozialversicherung Q2 2026');

        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            month: 6,
            day: 1,
            direction: 'expense',
            amount_cents: 48192,
            business_share: 100,
        }));
    });

    it('füllt den Upload-Vorschlag vor, lässt alle Werte ändern und bucht erst nach dem Speichern (#296)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'beleg-2026-04-14.png', {type: 'image/png'});
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 88} as EaDocument,
            ocr: analysis() as never,
        });

        renderWithProviders(
            <EaEntryDialog
                year={2026}
                month={3}
                direction="expense"
                entries={[]}
                reference={reference}
                draft={{
                    kind: 'intake',
                    kindType: '',
                    amountCents: 123456,
                    businessShare: 100,
                    description: 'beleg-2026-04-14',
                    receiptNo: 'R-42',
                    sourceFileName: 'beleg-2026-04-14.png',
                    file,
                    date: '2026-04-14',
                    month: 4,
                }}
                onClose={() => {}}
                onCreated={() => {}}
            />,
        );

        // Der Vorschlag ist nur ein Formularwert: nichts ist gebucht oder hochgeladen.
        expect(createEaEntry).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Datum')).toHaveValue('2026-04-14');
        expect(screen.getByLabelText('Betrag (€)')).toHaveValue('1.234,56');
        expect(screen.getByLabelText('Belegnummer')).toHaveValue('R-42');
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('beleg-2026-04-14');
        // #298: der mitgebrachte Beleg ist vor dem Speichern sichtbar.
        expect(screen.getByTestId('ea-entry-receipt-preview').querySelector('img'))
            .toHaveAttribute('src', 'blob:ea-preview');

        // #402/Item 12: der Entwurf startet ohne Kategorie (`kindType: ''`) —
        // trotz vollständigem Betrag/Datum/Belegnummer bleibt Speichern zu.
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.clear(screen.getByLabelText('Betrag (€)'));
        await user.type(screen.getByLabelText('Betrag (€)'), '99,99');
        // Nach dem Leeren erscheint die Pflichtmeldung im Label; der Regex
        // bleibt auf das Feld statt auf den vollständigen Labeltext angewiesen.
        await user.clear(screen.getByLabelText(/Belegnummer/));
        await user.type(screen.getByLabelText(/Belegnummer/), 'EIGEN-1');
        await user.clear(screen.getByLabelText(/Beschreibung/));
        await user.type(screen.getByLabelText(/Beschreibung/), 'Neue Beschreibung');

        expect(createEaEntry).not.toHaveBeenCalled();
        await user.click(saveButton());

        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({
            file, draft_kind: 'intake', receipt_no: 'EIGEN-1', year: 2026, month: 4,
        }));
        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            month: 4, day: 14, amount_cents: 9999, receipt_no: 'EIGEN-1', description: 'Neue Beschreibung',
        }));
    });

    // BE-01: der Intake-Entwurf ab 1.000 € bleibt ohne Betrag-Editierung
    // speicherbar — die Vorbelegung `1.234,56` parst zurück zu 123456 Cent.
    it('speichert einen Intake-Entwurf ab 1.000 € ohne Betrag-Editierung (BE-01)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'beleg-2026-04-14.png', {type: 'image/png'});
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 88} as EaDocument,
            ocr: analysis() as never,
        });

        renderIntakeDialog({
            kind: 'intake',
            kindType: 'Bürobedarf',
            amountCents: 123456,
            businessShare: 100,
            description: 'beleg-2026-04-14',
            receiptNo: 'R-42',
            sourceFileName: 'beleg-2026-04-14.png',
            file,
            date: '2026-04-14',
            month: 4,
        });

        expect(screen.getByLabelText('Betrag (€)')).toHaveValue('1.234,56');
        // Der Betrag selbst bleibt unberührt; erst eine Formularvalidierung
        // schaltet den Speichern-Knopf frei.
        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await waitFor(() => expect(saveButton()).toBeEnabled());

        await user.click(saveButton());

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            month: 4, day: 14, amount_cents: 123456, receipt_no: 'R-42',
        }));
    });

    it('schützt einen Upload-Entwurf auch ohne Tippen vor dem Verwerfen (#296)', async () => {
        const user = userEvent.setup();
        const confirm = vi.fn().mockResolvedValue(false);
        const onClose = vi.fn();
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});

        renderWithProviders(
            <ModalConfirmContext.Provider value={{confirm}}>
                <EaEntryDialog
                    year={2026}
                    direction="expense"
                    entries={[]}
                    reference={reference}
                    draft={{
                        kind: 'intake', kindType: '', amountCents: 500, businessShare: 100,
                        description: 'beleg', file,
                    }}
                    onClose={onClose}
                    onCreated={() => {}}
                />
            </ModalConfirmContext.Provider>,
        );

        await user.click(screen.getByRole('button', {name: 'Schließen'}));

        expect(confirm).toHaveBeenCalledTimes(1);
        expect(onClose).not.toHaveBeenCalled();
    });

    it('lädt die SV-Abbuchung im selben Flow hoch und vergleicht den Betrag (#180)', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 77} as EaDocument,
            ocr: analysis() as never,
        });
        renderSvDialog();

        const file = await uploadSvReceipt(user);

        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({
            file,
            year: 2026,
            month: 6,
            receipt_no: expect.stringMatching(/\S/),
            expected_amount_cents: 48192,
            draft_kind: 'sv',
        }));

        const result = screen.getByTestId('ea-document-ocr-77');
        expect(result).toHaveTextContent('Abweichung zum Entwurf');
        expect(result).toHaveTextContent('Belegnummer im Beleg: SV-2026-6');
        expect(result).toHaveTextContent('Erkannt: 99,00');
        expect(result).toHaveTextContent('Erwartet: 481,92');
        // Der Text kommt mit Markierungen, ohne innerHTML.
        expect(screen.getByTestId('ea-ocr-text')).toHaveTextContent('Gesamt 99,00 €');
    });

    it('blockiert das Speichern bei Abweichung bis zur ausdrücklichen Bestätigung (#180)', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 78} as EaDocument,
            ocr: analysis() as never,
        });
        renderSvDialog();

        await uploadSvReceipt(user);

        expect(saveButton()).toBeDisabled();
        await user.click(screen.getByRole('checkbox', {name: 'Abweichung geprüft — Buchung trotzdem speichern'}));
        expect(saveButton()).toBeEnabled();

        await user.click(saveButton());
        expect(createEaEntry).toHaveBeenCalledTimes(1);
    });

    it('bestätigt einen passenden Betrag ohne zusätzliche Bestätigung (#180)', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 79} as EaDocument,
            ocr: analysis({status: 'ok', amount_cents: 48192}) as never,
        });
        renderSvDialog();

        await uploadSvReceipt(user);

        expect(screen.getByTestId('ea-document-ocr-79')).toHaveTextContent('Betrag bestätigt');
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(saveButton()).toBeEnabled();
    });

    it('vergleicht nur den Betrag und sendet kein expected_date (#298)', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 80} as EaDocument,
            ocr: analysis({status: 'ok', amount_cents: 48192, date: '2026-05-31'}) as never,
        });
        renderSvDialog();

        await uploadSvReceipt(user);

        const payload = vi.mocked(uploadEaDocument).mock.calls[0][0];
        expect(payload).not.toHaveProperty('expected_date');
        expect(payload).toMatchObject({expected_amount_cents: 48192, draft_kind: 'sv', month: 6});
        expect(screen.getByTestId('ea-document-ocr-80')).toHaveTextContent('Betrag bestätigt');
        expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
        expect(saveButton()).toBeEnabled();
    });

    // BE-17: scheitert „Beleg prüfen", steht die deutsche Servermeldung als
    // Alert im Dialog und das Formular bleibt erhalten.
    it('zeigt den deutschen Servergrund, wenn „Beleg prüfen“ abgelehnt wird (BE-17)', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockRejectedValue(Object.assign(new Error('422'), {
            status: 422,
            info: {error: 'Die Datei ist größer als 10 MB.'},
        }));
        renderSvDialog();

        await uploadSvReceipt(user);

        expect(await screen.findByRole('alert')).toHaveTextContent('Die Datei ist größer als 10 MB.');
        expect(screen.getByRole('dialog', {name: /Neue Ausgabe/})).toBeVisible();
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Sozialversicherung Q2 2026');
    });

    it('zeigt den Beleg-Abschnitt in jedem Modus (normal, Intake, SV)', () => {
        renderDialog();
        expect(screen.getByTestId('ea-entry-receipt-section')).toBeInTheDocument();
        expect(screen.getByLabelText('Beleg auswählen')).toBeInTheDocument();
        expect(screen.getByTestId('ea-sv-receipt-dropzone')).toBeInTheDocument();
        expect(screen.queryByTestId('ea-sv-receipt')).not.toBeInTheDocument();
        cleanup();

        renderIntakeDialog({
            kind: 'intake', kindType: '', amountCents: 500, businessShare: 100,
            description: 'vorschlag', file: new File(['%PDF-1.4'], 'vorschlag.pdf', {type: 'application/pdf'}),
        });
        expect(screen.getByTestId('ea-entry-receipt-section')).toBeInTheDocument();
        expect(screen.getByLabelText('Beleg auswählen')).toBeInTheDocument();
        expect(screen.getByTestId('ea-entry-receipt-preview')).toBeInTheDocument();
        cleanup();

        renderSvDialog();
        expect(screen.getByTestId('ea-entry-receipt-section')).toBeInTheDocument();
        expect(screen.getByLabelText('Beleg auswählen')).toBeInTheDocument();
        expect(screen.getByTestId('ea-sv-receipt')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Beleg prüfen'})).toBeInTheDocument();
    });

    it('lädt einen im normalen Dialog gewählten Beleg genau einmal hoch und bucht danach', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 91} as EaDocument,
            ocr: analysis({status: 'ok'}) as never,
        });
        renderDialog();

        await user.upload(screen.getByLabelText('Beleg auswählen'), file);
        expect(screen.getByTestId('ea-entry-receipt-preview').querySelector('iframe'))
            .toHaveAttribute('src', 'blob:ea-preview');
        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).toHaveBeenCalledWith(expect.objectContaining({
            file, year: 2026, month: 1, draft_kind: null, receipt_no: expect.stringMatching(/\S/),
        }));
        expect(createEaEntry).toHaveBeenCalledTimes(1);
    });

    it('verhindert die Buchung bei einem Upload-Fehler und lässt alle Werte stehen (#298)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'fehlerhaft.pdf', {type: 'application/pdf'});
        vi.mocked(uploadEaDocument).mockRejectedValue(new Error('upload failed'));
        renderDialog();

        await user.upload(screen.getByLabelText('Beleg auswählen'), file);
        await user.selectOptions(categorySelect(), 'Bürobedarf');
        const amount = screen.getByLabelText('Betrag (€)');
        await user.type(amount, '50');
        await fillDescription(user, 'Beleg bleibt erhalten');
        await user.click(saveButton());

        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(createEaEntry).not.toHaveBeenCalled();
        expect(screen.getByRole('alert')).toHaveTextContent('Der Beleg konnte nicht hochgeladen werden.');
        expect(amount).toHaveValue('50');
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Beleg bleibt erhalten');
        expect(screen.getByText('fehlerhaft.pdf')).toBeInTheDocument();
    });

    it('lehnt eine über 10 MiB große Belegdatei am Picker ab (#298)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.upload(screen.getByLabelText('Beleg auswählen'), new File(
            [new Uint8Array(EA_DOCUMENT_MAX_BYTES + 1)], 'gross.pdf', {type: 'application/pdf'},
        ));

        expect(screen.getByRole('alert'))
            .toHaveTextContent('Die Datei ist zu groß. Maximal 10 MB erlaubt.');
        expect(screen.queryByTestId('ea-entry-receipt-preview')).not.toBeInTheDocument();
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('zeigt die Datei eines Intake-Entwurfs als Vorschau, ohne vorher hochzuladen (#298)', () => {
        const file = new File(['%PDF-1.4'], 'vorschlag.pdf', {type: 'application/pdf'});
        renderIntakeDialog({
            kind: 'intake', kindType: '', amountCents: 500, businessShare: 100,
            description: 'vorschlag', file, date: '2026-04-14', month: 4,
        });

        expect(screen.getByTestId('ea-entry-receipt-preview').querySelector('iframe'))
            .toHaveAttribute('src', 'blob:ea-preview');
        expect(screen.getByText('vorschlag.pdf')).toBeInTheDocument();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });
});

describe('EaEntryDialog · Schließen-Konvention (#176)', () => {
    // #176/#293/#468: die Ecke trägt in jedem EA-Dialog dasselbe Icon-only-✕;
    // die Fußzeile behält ihren eigenen Ausweg („Abbrechen").
    it('bietet genau eine Icon-only-Schließen-Aktion im Kopf (#176, #293, #468)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(
            <EaEntryDialog year={2026} direction="expense" entries={[]} reference={reference}
                onClose={onClose} onCreated={() => {}}/>,
        );
        const dialog = screen.getByRole('dialog', {name: 'Neue Ausgabe'});

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).queryByText('Schließen')).not.toBeInTheDocument();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(within(dialog).getAllByRole('button', {name: 'Abbrechen'})).toHaveLength(1);

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});

// #404: Datumsfeld mit `max`=heute; die deutsche 422-Feldmeldung wird
// unverändert gezeigt statt des allgemeinen Fallbacks.
describe('EaEntryDialog · Zukunftsdatum (#404)', () => {
    stubPreviewUrls();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaEntry).mockResolvedValue(undefined);
    });

    const localTodayIso = (): string => {
        const now = new Date();
        const month = String(now.getMonth() + 1).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        return `${now.getFullYear()}-${month}-${day}`;
    };

    it('setzt max auf das lokale Heute', () => {
        renderDialog();

        expect(screen.getByLabelText('Datum')).toHaveAttribute('max', localTodayIso());
    });

    it('zeigt die deutsche 422-Feldmeldung unverändert', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaEntry).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {day: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        await user.click(saveButton());

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Das Datum darf nicht in der Zukunft liegen.');
    });

    // #453: die Schema-Regel (nicht nur das HTML-`max`) sperrt Zukunftsdaten
    // im Formular, bevor überhaupt ein Request entsteht.
    it('lehnt ein zukünftiges Datum im Formular mit deutschem Hinweis ab', async () => {
        renderDialog();

        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2999-01-01'}});

        expect(await screen.findByText('Das Datum darf nicht in der Zukunft liegen.')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });
});

// #459: der reservierte ANG-Kreis (Anlagegüter, #211) ist im Anlege-Schema
// gesperrt — Spiegel von `EaReceiptNumberGuard`, bevor ein Request entsteht.
describe('EaEntryDialog · reserviertes ANG-Präfix (#459)', () => {
    stubPreviewUrls();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaEntry).mockResolvedValue(undefined);
    });

    it('lehnt eine ANG-Belegnummer mit der deutschen Guard-Meldung ab', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        const receiptNo = screen.getByLabelText('Belegnummer');
        await user.clear(receiptNo);
        await user.type(receiptNo, 'ANG-2026-001');

        expect(await screen.findByText('Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.')).toBeVisible();
        expect(saveButton()).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });
});

// BE-09/BE-10/BE-11/BE-14: echtes Formular mit verknüpften Fehlern, ehrlicher
// Servergrund auch beim Anlegen, Input-Rücksetzung im Beleg-Picker und
// Anfangsfokus auf dem ersten Feld statt auf dem Schließen-Knopf.
describe('EaEntryDialog · Formular, Fehlerverknüpfung und Servergrund (BE-09/BE-10/BE-11/BE-14)', () => {
    stubPreviewUrls();

    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaEntry).mockResolvedValue(undefined);
    });

    it('fokussiert beim Öffnen den Monat statt den Schließen-Knopf (BE-14)', () => {
        renderDialog();

        expect(document.activeElement).toBe(screen.getByLabelText('Monat'));
    });

    it('verknüpft den Betrag-Fehler per aria-describedby mit dem Feld (BE-09)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const amount = screen.getByLabelText('Betrag (€)');
        await user.type(amount, 'abc');
        expect(await screen.findByText(/gültigen Betrag/)).toBeVisible();

        expect(amount).toHaveAttribute('aria-invalid', 'true');
        const describedBy = amount.getAttribute('aria-describedby');
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(describedBy as string))
            .toHaveTextContent(/gültigen Betrag/);
        // Der deaktivierte Speicher-Knopf verweist auf den Feldgruppen-Hinweis.
        const hintId = saveButton().getAttribute('aria-describedby');
        expect(hintId).toBeTruthy();
        expect(document.getElementById(hintId as string)).toHaveTextContent(/Betrag/);
    });

    it('speichert über das Formular ab — Enter im Betragsfeld (BE-09)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await fillDescription(user);
        expect(saveButton()).toHaveAttribute('type', 'submit');

        const form = saveButton().closest('form');
        expect(form).not.toBeNull();
        fireEvent.submit(form as HTMLFormElement);

        await waitFor(() => expect(createEaEntry).toHaveBeenCalledTimes(1));
    });

    it('zeigt den deutschen Servergrund beim Anlegen und behält die Werte (BE-10)', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaEntry).mockRejectedValueOnce(Object.assign(
            new Error('422'),
            {status: 422, info: {error: 'Der Monat Mai 2026 ist abgeschlossen und gesperrt.'}},
        ));
        renderDialog();

        await user.selectOptions(categorySelect(), 'Bürobedarf');
        const amount = screen.getByLabelText('Betrag (€)');
        await user.type(amount, '50');
        await fillDescription(user, 'Wert bleibt stehen');
        await user.click(saveButton());

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Der Monat Mai 2026 ist abgeschlossen und gesperrt.');
        expect(screen.getByRole('dialog', {name: 'Neue Ausgabe'})).toBeVisible();
        expect(amount).toHaveValue('50');
        expect(screen.getByLabelText('Beschreibung')).toHaveValue('Wert bleibt stehen');
    });

    it('setzt das Picker-Input beim Entfernen zurück, sodass dieselbe Datei erneut wählbar ist (BE-11)', async () => {
        const user = userEvent.setup();
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        renderDialog();

        const input = screen.getByLabelText('Beleg auswählen') as HTMLInputElement;
        await user.upload(input, file);
        expect(screen.getByText('beleg.pdf')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: 'Auswahl entfernen'}));
        expect(screen.queryByText('beleg.pdf')).not.toBeInTheDocument();
        expect(input.value).toBe('');

        await user.upload(input, file);
        expect(screen.getByText('beleg.pdf')).toBeInTheDocument();
    });
});
