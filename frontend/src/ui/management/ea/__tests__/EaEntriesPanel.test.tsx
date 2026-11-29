import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    deleteEaEntry,
    revalidateEa,
    updateEaEntry,
    useEaReference,
    type EaEntriesResponse,
    type EaEntry,
    type EaReference,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaEntriesPanel from '../EaEntriesPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaReference: vi.fn(),
        updateEaEntry: vi.fn(),
        deleteEaEntry: vi.fn(),
        revalidateEa: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

/** Minimal pinned reference: only the lists the edit dialog reads. */
const reference: EaReference = {
    business_year: 2026,
    units: {money: 'EUR', time: 'Minuten', share: '%', rate: '%'},
    expense_kinds: [{type: 'Software', e1a: '9190 - Provisionen', share_percent: 100}],
    income_kinds: [{type: 'Dienstleistung', e1a: '9040 - Erlöse', share_percent: 100}],
    vat_kinds: ['IG-Erwerb 20 %'],
    vehicle_types: [],
    payment_methods: [{kind: 'Bar', opening_balance_cents: null}],
    projects: [],
    ea_projects: [{id: 5, name: 'Projekt A'}],
    travel: {countries: [], domestic: {day_cents: 3000, night_cents: 1700}},
    holidays: [],
    income_tax: {
        stages: [],
        tax_free_threshold_cents: 0,
        basic_allowance: {limit_cents: 0, rate_per_10000: 0, maximum_cents: 0},
    },
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
};

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
});

const data: EaEntriesResponse = {
    entries: [
        {
            id: 1, year: 2026, month: 5, direction: 'expense', kind_type: 'Software',
            e1a_code: '9190', business_share: 60, amount_cents: 10000, business_amount_cents: 6000,
            vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: null, note: null,
            checks: [{code: 'BE-ART', ok: false, message: 'Beleg fehlt', hint: 'Ergänzen Sie den Beleg im Tab Belege.'}],
        },
        {
            id: 2, year: 2026, month: 6, direction: 'income', kind_type: 'Dienstleistung',
            e1a_code: '9040', business_share: 100, amount_cents: 25000, business_amount_cents: 25000,
            vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'R-1',
            external_id: 'invoice:R-1', correctable: true, note: null,
            checks: [],
        },
    ],
    totals: {income_cents: 25000, expense_cents: 10000},
};

function renderPanel(response: EaEntriesResponse = data) {
    return renderWithProviders(
        <EaEntriesPanel
            data={response}
            isLoading={false}
            error={undefined}
            onRetry={() => {}}
            onCreateExpense={() => {}}
            onCreateIncome={() => {}}
            onCreateLeistungstausch={() => {}}
            onCreateInvoice={() => {}}
            onCorrect={() => {}}
        />,
    );
}

/** #88: one income booking with a receipt, the base for the correction cases. */
const incomeEntry = (overrides: Partial<EaEntry> = {}): EaEntry => ({
    id: 10, year: 2026, month: 6, direction: 'income', kind_type: 'Dienstleistung',
    e1a_code: '9040', business_share: 100, amount_cents: 25000, business_amount_cents: 25000,
    vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'R-9',
    note: null, checks: [],
    ...overrides,
});

function renderIncomePanel(overrides: Partial<EaEntry>) {
    return renderPanel({
        entries: [incomeEntry(overrides)],
        totals: {income_cents: 25000, expense_cents: 0},
    });
}

const correctionButtons = () => screen.queryAllByRole('button', {name: 'Korrektur'});

describe('EaEntriesPanel', () => {
    it('renders one mobile card per entry with the same values and labels as the table', () => {
        renderPanel();

        expect(document.getElementById('ea-buchungen')).toBeInTheDocument();
        const cards = screen.getAllByRole('article');
        expect(cards).toHaveLength(2);

        const first = within(cards[0]!);
        expect(first.getByRole('heading', {name: 'Mai'})).toBeVisible();
        expect(first.getByText('Ausgabe')).toBeVisible();
        expect(first.getByText('Software')).toBeVisible();
        expect(first.getByText(/100,00/)).toBeVisible();
        expect(first.getByText('60 %')).toBeVisible();
        expect(first.getByText(/60,00/)).toBeVisible();
        expect(first.getByText('Beleg fehlt')).toBeVisible();

        const second = within(cards[1]!);
        expect(second.getByRole('heading', {name: 'Juni'})).toBeVisible();
        expect(second.getByText('Einnahme')).toBeVisible();
        expect(second.getByText('Dienstleistung')).toBeVisible();

        const table = within(screen.getByRole('table'));
        expect(table.getByText('Mai')).toBeVisible();
        expect(table.getByText('Juni')).toBeVisible();
        expect(table.getByText('60 %')).toBeVisible();
        expect(table.getByText(/100,00/)).toBeVisible();
        expect(table.getByText('Beleg fehlt')).toBeVisible();
        expect(table.getByText('R-1')).toBeVisible();
    });

    // #159: the Art cell carries both facts; the category gets a visible label
    // instead of a new column (a new column would squeeze the table again).
    it('zeigt die Kategorie mit sichtbarem Label in der bestehenden Art-Zelle (#159)', () => {
        renderPanel({
            entries: [{
                id: 1, year: 2026, month: 5, direction: 'expense', kind_type: 'Software',
                category: 'Büro', e1a_code: '9190', business_share: 60, amount_cents: 10000,
                business_amount_cents: 6000, vat_kind: null, payment_method: null, project: null,
                customer: null, receipt_no: null, note: null, checks: [],
            }],
            totals: {income_cents: 0, expense_cents: 10000},
        });

        const card = screen.getAllByRole('article')[0]!;
        expect(within(card).getByText('Kategorie')).toBeVisible();
        expect(within(card).getByTestId('ea-entry-category')).toHaveTextContent('Büro');
        expect(within(card).getByText('Software')).toBeVisible();

        const table = within(screen.getByRole('table'));
        expect(table.getByText('Kategorie')).toBeVisible();
        expect(table.getByTestId('ea-entry-category')).toHaveTextContent('Büro');
        expect(table.getByText('Software')).toBeVisible();
        expect(table.getAllByRole('columnheader')).toHaveLength(8);
    });

    it('kennzeichnet eine fehlende Kategorie in Karte und Tabelle als Strich (#159)', () => {
        renderIncomePanel({});

        const card = screen.getAllByRole('article')[0]!;
        expect(within(card).getByTestId('ea-entry-category')).toHaveTextContent('—');
        expect(within(screen.getByRole('table')).getByTestId('ea-entry-category')).toHaveTextContent('—');
    });

    // Leere oder reine Leerzeichen-Werte sind fachlich keine Kategorie; sie
    // dürfen keine leere Zeile statt des Strichs erzeugen.
    it('behandelt eine leere Kategorie wie eine fehlende (#159)', () => {
        renderIncomePanel({category: '  '});

        const card = screen.getAllByRole('article')[0]!;
        expect(within(card).getByTestId('ea-entry-category')).toHaveTextContent('—');
        expect(within(screen.getByRole('table')).getByTestId('ea-entry-category')).toHaveTextContent('—');
    });

    it('offers one button per booking type and no generic booking button', () => {
        renderPanel();
        expect(screen.getByRole('button', {name: '+ Ausgabe'})).toBeVisible();
        expect(screen.getByRole('button', {name: '+ Einnahme'})).toBeVisible();
        expect(screen.getByRole('button', {name: '+ Leistungstausch'})).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnung erstellen'})).toBeVisible();
        expect(screen.queryByRole('button', {name: '+ Buchung'})).not.toBeInTheDocument();
    });

    it('öffnet über + Leistungstausch den eigenen Buchungsdialog (D-115)', async () => {
        const user = userEvent.setup();
        const onCreateLeistungstausch = vi.fn();
        renderWithProviders(
            <EaEntriesPanel
                data={data}
                isLoading={false}
                error={undefined}
                onRetry={() => {}}
                onCreateExpense={() => {}}
                onCreateIncome={() => {}}
                onCreateLeistungstausch={onCreateLeistungstausch}
                onCreateInvoice={() => {}}
                onCorrect={() => {}}
            />,
        );

        await user.click(screen.getByRole('button', {name: '+ Leistungstausch'}));

        expect(onCreateLeistungstausch).toHaveBeenCalledTimes(1);
    });

    it('offers a contextual correction only for an income booking with a receipt', () => {
        renderPanel();
        const corrections = screen.getAllByRole('button', {name: 'Korrektur'});
        // One action in the mobile card and one in the desktop table of entry 2.
        expect(corrections).toHaveLength(2);
    });

    it('shows no correction for a manual income even with a receipt (#88)', () => {
        // No invoice external id and the server says not correctable: the
        // shared receipt text alone must not offer a correction.
        renderIncomePanel({receipt_no: 'R-9', correctable: false});

        expect(correctionButtons()).toHaveLength(0);
    });

    it('shows the correction for a taken-over invoice from the server flag (#88)', () => {
        renderIncomePanel({receipt_no: 'R-2', external_id: 'invoice:R-2', correctable: true});

        // One action in the mobile card and one in the desktop table.
        expect(correctionButtons()).toHaveLength(2);
    });

    it('falls back to the invoice external id for a legacy response without the flag (#88)', () => {
        renderIncomePanel({receipt_no: 'R-3', external_id: 'invoice:R-3'});

        expect(correctionButtons()).toHaveLength(2);
    });

    it('prefers the server-derived flag over the external id prefix (#88)', () => {
        // A server answer that marks a non-`invoice:` row correctable wins over
        // the fallback heuristic.
        renderIncomePanel({receipt_no: 'R-4', external_id: 'manual:R-4', correctable: true});

        expect(correctionButtons()).toHaveLength(2);
    });

    it('shows the cards only on mobile and the table only from md upwards', () => {
        const {container} = renderPanel();

        const mobile = container.querySelector('.md\\:hidden');
        const desktop = container.querySelector('.hidden.md\\:block');
        expect(mobile).not.toBeNull();
        expect(desktop).not.toBeNull();
        expect(mobile).toContainElement(screen.getAllByRole('article')[0]!);
        expect(desktop).toContainElement(screen.getByRole('table'));
    });

    // D-108: die Bestätigung im Dialog ändert nichts an der datengetriebenen
    // Prüfungsspalte — der offene WEB-Posten bleibt für Altdaten/Import sichtbar.
    it('zeigt den offenen WEB-Posten einer 9100-Buchung in der Prüfungsspalte (D-108)', () => {
        renderPanel({
            entries: [{
                id: 3, year: 2026, month: 5, direction: 'expense', kind_type: 'Wareneinkäufe',
                e1a_code: '9100', business_share: 100, amount_cents: 5000, business_amount_cents: 5000,
                vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'WE-1',
                note: null,
                checks: [{
                    code: 'WEB', ok: false,
                    message: '⚠ Wareneingang ohne zugeordneten Lieferschein.',
                    hint: 'Bitte den Wareneingang im WEB-Panel erfassen und zuordnen.',
                }],
            }],
            totals: {income_cents: 0, expense_cents: 5000},
        });

        const card = screen.getAllByRole('article')[0]!;
        expect(within(card).getByText('⚠ Wareneingang ohne zugeordneten Lieferschein.')).toBeVisible();
        const table = within(screen.getByRole('table'));
        expect(table.getByText('⚠ Wareneingang ohne zugeordneten Lieferschein.')).toBeVisible();
    });

    // #156: daisyUI badges are fixed-height pills without nowrap; a 30-50
    // character check message used to wrap out of the pill and overlap the
    // next table row. Card and table keep the full text in the title.
    it('hält lange Prüfmeldungen in der Pill und nennt sie vollständig im title (#156)', () => {
        const message = '⚠ Wareneingang ohne zugeordneten Lieferschein.';
        renderPanel({
            entries: [{
                id: 3, year: 2026, month: 5, direction: 'expense', kind_type: 'Wareneinkäufe',
                e1a_code: '9100', business_share: 100, amount_cents: 5000, business_amount_cents: 5000,
                vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'WE-1',
                note: null,
                checks: [{
                    code: 'WEB', ok: false, message,
                    hint: 'Bitte den Wareneingang im WEB-Panel erfassen und zuordnen.',
                }],
            }],
            totals: {income_cents: 0, expense_cents: 5000},
        });

        const card = screen.getAllByRole('article')[0]!;
        const badges = [
            within(card).getByText(message).parentElement as HTMLElement,
            within(screen.getByRole('table')).getByText(message).parentElement as HTMLElement,
        ];
        for (const badge of badges) {
            expect(badge).toHaveClass('whitespace-nowrap', 'max-w-40');
            expect(badge).toHaveAttribute('title', expect.stringContaining(message));
            expect(badge).toHaveAttribute('title', expect.stringContaining('WEB-Panel'));
            expect(within(badge).getByText(message)).toHaveClass('truncate');
        }
    });

    it('keeps the loading and error states unchanged', () => {
        const {unmount} = renderWithProviders(
            <EaEntriesPanel data={undefined} isLoading error={undefined} onRetry={() => {}}
                onCreateExpense={() => {}} onCreateIncome={() => {}}
                onCreateLeistungstausch={() => {}} onCreateInvoice={() => {}} onCorrect={() => {}} />,
        );
        expect(screen.getByRole('status')).toHaveTextContent('Buchungen werden geladen …');
        unmount();

        renderWithProviders(
            <EaEntriesPanel data={undefined} isLoading={false} error={new Error('boom')}
                onRetry={vi.fn()} onCreateExpense={() => {}} onCreateIncome={() => {}}
                onCreateLeistungstausch={() => {}} onCreateInvoice={() => {}} onCorrect={() => {}} />,
        );
        expect(screen.getByRole('alert')).toHaveTextContent('Die Buchungen konnten nicht geladen werden.');
    });
});

/** #93: one complete expense entry, the base for edit and delete. */
const editableEntry: EaEntry = {
    id: 5, year: 2026, month: 5, day: 12, direction: 'expense', kind_type: 'Software',
    e1a_code: '9190', business_share: 60, amount_cents: 10000, business_amount_cents: 6000,
    vat_kind: 'IG-Erwerb 20 %', payment_method: 'Bar', project: 'Projekt A', customer: null,
    // D-107: die Kategorie ist der Katalogname und identisch mit der Art.
    receipt_no: 'R-7', category: 'Software', description: 'Abo Software', note: 'Belegnotiz', checks: [],
};

function renderEditablePanel(entry: EaEntry = editableEntry) {
    return renderPanel({entries: [entry], totals: {income_cents: 0, expense_cents: entry.amount_cents}});
}

/** The desktop table's action cell; the mobile card carries a second copy. */
function tableAction(name: string) {
    return within(screen.getByRole('table')).getByRole('button', {name});
}

function editDialog() {
    return screen.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
}

describe('EaEntriesPanel Buchung bearbeiten (#93)', () => {
    it('öffnet den Bearbeiten-Dialog mit allen vorhandenen Werten vorbelegt', async () => {
        const user = userEvent.setup();
        renderEditablePanel();

        await user.click(tableAction('Bearbeiten'));

        const dialog = editDialog();
        expect(within(dialog).getByLabelText('Datum')).toHaveValue('2026-05-12');
        expect(within(dialog).getByLabelText('Betrag (€)')).toHaveValue('100,00');
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(60);
        expect(within(dialog).getByLabelText('Belegnummer')).toHaveValue('R-7');
        expect(within(dialog).getByLabelText('Kategorie')).toHaveValue('Software');
        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ 9190 · Provisionen');
        expect(within(dialog).getByLabelText('Beschreibung')).toHaveValue('Abo Software');
        expect(within(dialog).getByLabelText('Zahlungsart')).toHaveValue('Bar');
        expect(within(dialog).getByLabelText('Projekt')).toHaveValue('5');
        expect(within(dialog).getByLabelText('USt-Behandlung')).toHaveValue('IG-Erwerb 20 %');
        expect(within(dialog).getByLabelText('Notiz')).toHaveValue('Belegnotiz');
        // D-95: the direction is fixed by the entry, not a field of the dialog.
        expect(dialog).toHaveTextContent('Die Richtung ist durch die Buchung festgelegt: Ausgabe.');
    });

    it('speichert die Änderung als vollständigen PUT und revalidiert das Journal', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockResolvedValue({entry: editableEntry});
        renderEditablePanel();

        await user.click(tableAction('Bearbeiten'));
        const dialog = editDialog();
        const amount = within(dialog).getByLabelText('Betrag (€)');
        const receipt = within(dialog).getByLabelText('Belegnummer');
        await user.clear(amount);
        await user.type(amount, '42,50');
        await user.clear(receipt);
        await user.type(receipt, 'R-9');
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, {
            year: 2026,
            month: 5,
            day: 12,
            direction: 'expense',
            kind_type: 'Software',
            category: 'Software',
            description: 'Abo Software',
            e1a_code: '9190',
            business_share: 60,
            amount_cents: 4250,
            receipt_no: 'R-9',
            payment_method: 'Bar',
            ea_project_id: 5,
            vat_kind: 'IG-Erwerb 20 %',
            note: 'Belegnotiz',
        });
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    // D-107: eine abweichende Altkategorie wird nicht still umgeschrieben.
    it('bietet bei abweichender Altkategorie die Übernahme aus der Art an', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockResolvedValue({entry: editableEntry});
        renderEditablePanel({...editableEntry, category: 'Büro'});

        await user.click(tableAction('Bearbeiten'));
        const dialog = editDialog();
        const hint = within(dialog).getByTestId('ea-entry-category-mismatch');
        expect(hint).toHaveTextContent('Büro');
        const takeOver = within(hint).getByRole('button', {name: 'Kategorie aus der Art übernehmen'});
        expect(takeOver).toBeVisible();

        await user.click(takeOver);
        expect(within(dialog).queryByTestId('ea-entry-category-mismatch')).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            category: 'Software',
        }));
    });

    it('behält eine abweichende Altkategorie ohne ausdrückliche Übernahme (D-107)', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockResolvedValue({entry: editableEntry});
        renderEditablePanel({...editableEntry, category: 'Büro'});

        await user.click(tableAction('Bearbeiten'));
        const dialog = editDialog();
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            category: 'Büro',
        }));
    });

    it('blockiert den Save bei leerer Pflicht-Kategorie und verlangt die Beschreibung (D-107)', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockResolvedValue({entry: editableEntry});
        renderEditablePanel({...editableEntry, description: null});

        await user.click(tableAction('Bearbeiten'));
        const dialog = editDialog();
        const description = within(dialog).getByLabelText('Beschreibung');
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});
        expect(description).toHaveValue('');
        expect(save).toBeDisabled();

        await user.type(description, 'Abo Software');
        expect(save).toBeEnabled();
        const category = within(dialog).getByLabelText('Kategorie');
        await user.selectOptions(category, '');
        expect(within(dialog).getByText('Bitte eine Kategorie auswählen')).toBeVisible();
        expect(save).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();

        await user.selectOptions(category, 'Software');
        await user.click(save);
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            category: 'Software',
            description: 'Abo Software',
        }));
    });

    it('räumt den Fehlerzustand nach erfolgreichem Speichern ab', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry)
            .mockRejectedValueOnce(Object.assign(new Error('422'), {
                status: 422,
                info: {error: 'Kurzzeitig nicht möglich.'},
            }))
            .mockResolvedValueOnce({entry: editableEntry});
        renderEditablePanel();

        await user.click(tableAction('Bearbeiten'));
        const dialog = editDialog();
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(await within(dialog).findByRole('alert')).toHaveTextContent('Kurzzeitig nicht möglich.');

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(screen.queryByText('Kurzzeitig nicht möglich.')).not.toBeInTheDocument();
    });

    it('zeigt den Serverfehler und lässt den Dialog offen, wenn der Monat gesperrt ist', async () => {
        const user = userEvent.setup();
        vi.mocked(updateEaEntry).mockRejectedValue(Object.assign(new Error('422'), {
            status: 422,
            info: {error: 'Der Monat ist abgeschlossen und kann nicht geändert werden.'},
        }));
        renderEditablePanel();

        await user.click(tableAction('Bearbeiten'));
        await user.click(within(editDialog()).getByRole('button', {name: 'Buchung speichern'}));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Der Monat ist abgeschlossen und kann nicht geändert werden.');
        expect(editDialog()).toBeVisible();
        expect(revalidateEa).not.toHaveBeenCalled();
    });
});

describe('EaEntriesPanel Buchung löschen (#93)', () => {
    it('fragt mit Belegnummer, Betrag und Monat nach und löscht nicht beim ersten Klick', async () => {
        const user = userEvent.setup();
        renderEditablePanel();

        await user.click(tableAction('Löschen'));

        const dialog = screen.getByRole('dialog', {name: 'Buchung löschen?'});
        expect(within(dialog).getByText('Belegnummer')).toBeVisible();
        expect(within(dialog).getByText('R-7')).toBeVisible();
        expect(within(dialog).getByText('Betrag')).toBeVisible();
        expect(within(dialog).getByText('100,00 €')).toBeVisible();
        expect(within(dialog).getByText('Monat')).toBeVisible();
        expect(within(dialog).getByText('Mai 2026')).toBeVisible();
        expect(deleteEaEntry).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', {name: 'Abbrechen'}));

        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(deleteEaEntry).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
    });

    it('löscht erst nach Bestätigung und revalidiert das Journal', async () => {
        const user = userEvent.setup();
        vi.mocked(deleteEaEntry).mockResolvedValue(undefined);
        renderEditablePanel();

        await user.click(tableAction('Löschen'));
        await user.click(within(screen.getByRole('dialog', {name: 'Buchung löschen?'}))
            .getByRole('button', {name: 'Buchung löschen'}));

        await waitFor(() => expect(deleteEaEntry).toHaveBeenCalledWith(5));
        expect(deleteEaEntry).toHaveBeenCalledTimes(1);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('zeigt den Serverfehler an und lässt den Dialog offen', async () => {
        const user = userEvent.setup();
        vi.mocked(deleteEaEntry).mockRejectedValue(Object.assign(new Error('422'), {
            status: 422,
            info: {error: 'Ein signierter Monat kann nicht gelöscht werden.'},
        }));
        renderEditablePanel();

        await user.click(tableAction('Löschen'));
        await user.click(within(screen.getByRole('dialog', {name: 'Buchung löschen?'}))
            .getByRole('button', {name: 'Buchung löschen'}));

        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('Ein signierter Monat kann nicht gelöscht werden.');
        expect(screen.getByRole('dialog', {name: 'Buchung löschen?'})).toBeVisible();
        expect(revalidateEa).not.toHaveBeenCalled();
    });
});

describe('EaEntriesPanel Fehlerzustand', () => {
    const panelProps = {
        data,
        isLoading: false,
        onRetry: () => {},
        onCreateExpense: () => {},
        onCreateIncome: () => {},
        onCreateLeistungstausch: () => {},
        onCreateInvoice: () => {},
        onCorrect: () => {},
    };

    it('ersetzt vorhandene Buchungen nicht durch einen veralteten Fehler-Banner', () => {
        renderWithProviders(<EaEntriesPanel {...panelProps} error={new Error('alter Fehler')}/>);

        expect(screen.queryByRole('heading', {name: 'Buchungen nicht verfügbar'})).not.toBeInTheDocument();
        expect(screen.getAllByRole('article')).toHaveLength(2);
        expect(screen.getByTestId('ea-entries-refresh-error')).toBeVisible();
    });

    it('entfernt den Hinweis, sobald der nächste Abruf erfolgreich war', () => {
        const {rerender} = renderWithProviders(
            <EaEntriesPanel {...panelProps} error={new Error('alter Fehler')}/>,
        );
        expect(screen.getByTestId('ea-entries-refresh-error')).toBeVisible();

        rerender(<EaEntriesPanel {...panelProps} error={undefined}/>);

        expect(screen.queryByTestId('ea-entries-refresh-error')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getAllByRole('article')).toHaveLength(2);
    });
});
