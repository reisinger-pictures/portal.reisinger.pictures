import { describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createEaEntry, type EaEntry, type EaReference } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaEntryDialog from '../EaEntryDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, createEaEntry: vi.fn()};
});

const reference = {
    expense_kinds: [
        {type: 'Privatanteil', e1a: null, share_percent: 0},
        {type: 'Bürobedarf', e1a: '9230 - Bürobedarf', share_percent: 100},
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
    income_kinds: [{type: 'Honorar', e1a: '9040 - Honorare', share_percent: 100}],
} as unknown as EaReference;

const entry = (month: number, receiptNo: string | null): EaEntry =>
    ({year: 2026, month, receipt_no: receiptNo} as unknown as EaEntry);

function renderDialog(
    direction: 'income' | 'expense' = 'expense',
    entries: EaEntry[] = [],
    referenceData: EaReference = reference,
    month?: number,
) {
    return renderWithProviders(
        <EaEntryDialog
            year={2026}
            month={month}
            direction={direction}
            entries={entries}
            reference={referenceData}
            onClose={() => {}}
            onCreated={() => {}}
        />,
    );
}

describe('EaEntryDialog', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(createEaEntry).mockResolvedValue(undefined);
    });

    it('takes the business share from the selected reference kind (EUE-033/048)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Privatanteil');
        expect(screen.getByLabelText('Betriebsanteil (%)')).toHaveValue(0);

        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            business_share: 0,
            e1a_code: null,
        }));
    });

    it('sends payment method and project id from the reference lists (EUE-005/006)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.selectOptions(screen.getByLabelText('Zahlungsart'), 'Bar');
        await user.selectOptions(screen.getByLabelText('Projekt'), '7');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            payment_method: 'Bar',
            ea_project_id: 7,
        }));
    });

    it('sends null when no payment method or project is selected (EUE-005/006)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            payment_method: null,
            ea_project_id: null,
        }));
    });

    it('rejects an invalid amount and keeps the save button disabled', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), 'abc');
        await user.tab();

        expect(screen.getByText('Bitte einen gültigen Betrag angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    it('rejects a negative amount and a fractional-share value', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '-5');
        const share = screen.getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '7');
        await user.tab();

        expect(screen.getByText('Bitte einen gültigen Betrag angeben')).toBeVisible();
        expect(screen.getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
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
        expect(screen.getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
    });

    it('accepts a zero amount with a comma separator and rounds fractional cents', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '0,00');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            amount_cents: 0,
            business_share: 100,
            e1a_code: '9230',
        }));
    });

    it('requires a kind and shows a German error when none is selected', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.type(screen.getByLabelText('Betrag (€)'), '10');
        const art = screen.getByLabelText('Art');
        art.focus();
        await user.tab();

        expect(screen.getByText('Bitte eine Art auswählen')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
    });

    it('sendet die gewählte USt-Behandlung als vat_kind, sonst null (EUE-039/040)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.selectOptions(screen.getByLabelText('USt-Behandlung'), 'IG-Erwerb 20 %');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            vat_kind: 'IG-Erwerb 20 %',
        }));
    });

    it('sendet vat_kind null ohne Auswahl (EUE-039/040)', async () => {
        const user = userEvent.setup();
        renderDialog();

        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            vat_kind: null,
        }));
    });

    it('sendet den Katalog-Typ unverändert als kind_type (EUE-029-Vertragskette)', async () => {
        // Echter Typ aus tables.json/ausgaben_arten — die Usage-Counts des
        // Referenz-Endpunkts werden genau über diesen Wert gematcht.
        const realCatalog = {
            ...reference,
            expense_kinds: [{type: 'Wareneinkäufe', e1a: '9100 - Waren', share_percent: 100}],
        } as unknown as EaReference;
        renderDialog('expense', [], realCatalog);
        const user = userEvent.setup();

        await user.selectOptions(screen.getByLabelText('Art'), 'Wareneinkäufe');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Wareneinkäufe',
            e1a_code: '9100',
        }));
    });

    it('fixiert die Richtung über die Props und zeigt keinen Richtung-Select (#79)', async () => {
        const user = userEvent.setup();
        renderDialog('income', [], incomeReference);

        expect(screen.getByRole('heading', {name: 'Neue Einnahme'})).toBeVisible();
        expect(screen.queryByLabelText('Richtung')).toBeNull();
        expect(screen.queryByRole('option', {name: 'Bürobedarf'})).toBeNull();
        expect(screen.getByRole('option', {name: 'Honorar'})).toBeInTheDocument();

        await user.selectOptions(screen.getByLabelText('Art'), 'Honorar');
        await user.type(screen.getByLabelText('Betrag (€)'), '120');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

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
        expect(screen.getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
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

    it('sendet Tag und vorgeschlagene Belegnummer im Payload (#79/#80)', async () => {
        const user = userEvent.setup();
        renderDialog('expense', [entry(3, 'B-202603-002')]);

        await user.selectOptions(screen.getByLabelText('Monat'), '3');
        fireEvent.change(screen.getByLabelText('Datum'), {target: {value: '2026-03-15'}});
        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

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
        // Receipt suggestion follows the initial month, not January.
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
        await user.selectOptions(screen.getByLabelText('Art'), 'Bürobedarf');
        await user.type(screen.getByLabelText('Betrag (€)'), '50');
        await user.click(screen.getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            month: 7,
            day: 4,
        }));
    });
});
