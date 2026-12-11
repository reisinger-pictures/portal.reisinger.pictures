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
import {EA_DOCUMENT_MAX_BYTES} from '../../../../logic/useEaDocumentIntake';
import {UIContext, type UIContextType} from '../../../components/UIContext';
import EaEntriesPanel from '../EaEntriesPanel';

/** #231: the edit dialog confirms receipt removal through the UI context. */
const uiValue: UIContextType = {
    confirm: vi.fn().mockResolvedValue(true),
    showToast: vi.fn(),
    hasUnsavedChanges: false,
    setUnsavedChanges: vi.fn(),
};
const EaPanel = (props: React.ComponentProps<typeof EaEntriesPanel>) => (
    <UIContext.Provider value={uiValue}><EaEntriesPanel {...props} /></UIContext.Provider>
);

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

/** #181: the panel renders one `<section>` per direction. */
const entrySection = (direction: 'expense' | 'income'): HTMLElement =>
    screen.getByTestId(`ea-entries-section-${direction}`);

const sectionTable = (direction: 'expense' | 'income') =>
    within(entrySection(direction)).getByRole('table');

function renderPanel(response: EaEntriesResponse = data) {
    return renderWithProviders(
        <EaPanel
            data={response}
            isLoading={false}
            error={undefined}
            onRetry={() => {}}
            onCreateExpense={() => {}}
            onCreateIncome={() => {}}
            onCreateLeistungstausch={() => {}}
            onIntakeFile={() => {}}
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

// BE-07: die Namen nennen ihre Buchung („Korrektur: Art, Nummer, Betrag“).
const correctionButtons = () => screen.queryAllByRole('button', {name: /^Korrektur:/});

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

        const expenseTable = within(sectionTable('expense'));
        expect(expenseTable.getByText('Mai')).toBeVisible();
        expect(expenseTable.getByText('60 %')).toBeVisible();
        expect(expenseTable.getByText(/100,00/)).toBeVisible();
        expect(expenseTable.getByText('Beleg fehlt')).toBeVisible();

        const incomeTable = within(sectionTable('income'));
        expect(incomeTable.getByText('Juni')).toBeVisible();
        expect(incomeTable.getByText('R-1')).toBeVisible();
    });

    // #164: the direction pill used `badge-outline`, which paints the pale
    // success/error fill token as the label colour (1.99:1 / 2.82:1 on white).
    it('zeigt die Richtungs-Chips gefüllt statt als Outline-Chips (#164)', () => {
        renderPanel();

        const chips = [...screen.getAllByText('Einnahme'), ...screen.getAllByText('Ausgabe')]
            .filter((node) => node.classList.contains('badge'));
        expect(chips).toHaveLength(4);

        for (const chip of chips) {
            expect(chip).toHaveClass('badge');
            expect(chip).toHaveClass(chip.textContent === 'Einnahme' ? 'badge-success' : 'badge-error');
            expect(chip).not.toHaveClass('badge-outline');
        }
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

        const table = within(sectionTable('expense'));
        expect(table.getByText('Kategorie')).toBeVisible();
        expect(table.getByTestId('ea-entry-category')).toHaveTextContent('Büro');
        expect(table.getByText('Software')).toBeVisible();
        // #263: "Eigene Nr." and "Prüfung" are collapsed when no row has data.
        expect(table.getAllByRole('columnheader')).toHaveLength(7);
    });

    it('kennzeichnet eine fehlende Kategorie in Karte und Tabelle als Strich (#159)', () => {
        renderIncomePanel({});

        const card = screen.getAllByRole('article')[0]!;
        expect(within(card).getByTestId('ea-entry-category')).toHaveTextContent('—');
        expect(within(sectionTable('income')).getByTestId('ea-entry-category')).toHaveTextContent('—');
    });

    // Leere oder reine Leerzeichen-Werte sind fachlich keine Kategorie; sie
    // dürfen keine leere Zeile statt des Strichs erzeugen.
    it('behandelt eine leere Kategorie wie eine fehlende (#159)', () => {
        renderIncomePanel({category: '  '});

        const card = screen.getAllByRole('article')[0]!;
        expect(within(card).getByTestId('ea-entry-category')).toHaveTextContent('—');
        expect(within(sectionTable('income')).getByTestId('ea-entry-category')).toHaveTextContent('—');
    });

    it('offers one button per booking type and no generic booking button', () => {
        renderPanel();
        expect(screen.getByRole('button', {name: '+ Ausgabe'})).toBeVisible();
        expect(screen.getByRole('button', {name: '+ Einnahme'})).toBeVisible();
        expect(screen.getByRole('button', {name: '+ Leistungstausch'})).toBeVisible();
        // #290: the invoice launcher is gone; the upload picker and drop zone
        // are the only intake entry points and the latter is always visible.
        expect(screen.getByRole('button', {name: 'Datei hochladen'})).toBeVisible();
        expect(screen.getByTestId('ea-upload-dropzone')).toBeVisible();
        expect(screen.queryByRole('button', {name: 'Rechnung vorbereiten'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Rechnung erstellen'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: '+ Buchung'})).not.toBeInTheDocument();
    });

    it('öffnet über + Leistungstausch den eigenen Buchungsdialog (D-115)', async () => {
        const user = userEvent.setup();
        const onCreateLeistungstausch = vi.fn();
        renderWithProviders(
            <EaPanel
                data={data}
                isLoading={false}
                error={undefined}
                onRetry={() => {}}
                onCreateExpense={() => {}}
                onCreateIncome={() => {}}
                onCreateLeistungstausch={onCreateLeistungstausch}
                onIntakeFile={() => {}}
                onCorrect={() => {}}
            />,
        );

        await user.click(screen.getByRole('button', {name: '+ Leistungstausch'}));

        expect(onCreateLeistungstausch).toHaveBeenCalledTimes(1);
    });

    it('offers a contextual correction only for an income booking with a receipt', () => {
        renderPanel();
        const corrections = screen.getAllByRole('button', {name: /^Korrektur:/});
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

    it('falls back to the preparation external id for a #384 response without the flag (#384)', () => {
        // Since #384 a paid preparation books with `invoice-preparation:<id>`;
        // without the server flag the fallback must still offer the correction.
        renderIncomePanel({receipt_no: 'R-2026-005', external_id: 'invoice-preparation:5'});

        expect(correctionButtons()).toHaveLength(2);
    });

    // RE-02: eine bezahlte Vorbereitung ohne Nummer (#384) ist noch nicht
    // korrigierbar — die Zeile sagt warum (Badge), statt kommentarlos ohne
    // Korrektur-Knopf dazustehen; eine manuelle Einnahme ohne Nummer bekommt
    // kein solches Badge.
    it('zeigt bei einer nummerlosen Vorbereitungs-Buchung das Badge „Nummer folgt“ statt Korrektur (RE-02)', () => {
        renderIncomePanel({receipt_no: null, external_id: 'invoice-preparation:5'});

        const badges = screen.getAllByTestId('ea-entry-invoice-number-pending');
        // Mobile Karte und Desktop-Tabelle.
        expect(badges).toHaveLength(2);
        for (const badge of badges) {
            expect(badge).toHaveTextContent('Nummer folgt mit der Abschlussvorbereitung');
            expect(badge).toHaveAttribute('title', expect.stringContaining('Eine Korrektur ist erst möglich'));
        }
        expect(correctionButtons()).toHaveLength(0);
    });

    it('zeigt kein Nummern-Badge für eine manuelle Einnahme ohne Nummer (RE-02)', () => {
        renderIncomePanel({receipt_no: null});

        expect(screen.queryAllByTestId('ea-entry-invoice-number-pending')).toHaveLength(0);
        expect(correctionButtons()).toHaveLength(0);
    });

    // RE-01 (#312): offene Vorbereitungen haben keine UI-Ansicht — die
    // Buchhaltung erklärt das selbst, statt eine fehlende Liste zu suchen.
    it('erklärt in der Buchhaltung, dass offene Vorbereitungen nicht sichtbar sind (RE-01)', () => {
        renderPanel();

        const note = screen.getByTestId('ea-entries-invoice-preparation-note');
        expect(note).toBeVisible();
        expect(note).toHaveTextContent(
            'Offene Vorbereitungen sind in der Buchhaltung nicht sichtbar; eine vorbereitete Rechnung wird erst mit dem Zahlungsdatum zur Buchung.',
        );
    });

    it('prefers the server-derived flag over the external id prefix (#88)', () => {
        // A server answer that marks a non-`invoice:` row correctable wins over
        // the fallback heuristic.
        renderIncomePanel({receipt_no: 'R-4', external_id: 'manual:R-4', correctable: true});

        expect(correctionButtons()).toHaveLength(2);
    });

    // BE-12: Karten bis `lg`, Tabelle erst ab `lg` — im Tablet-Band lag die
    // Aktions-Spalte außerhalb des ersten Sichtbereichs.
    it('shows the cards up to lg and the table only from lg upwards (BE-12)', () => {
        const {container} = renderPanel();

        const mobile = container.querySelectorAll('.lg\\:hidden');
        const desktop = container.querySelectorAll('.hidden.lg\\:block');
        // #181: both sections keep the same card/table split.
        expect(mobile).toHaveLength(2);
        expect(desktop).toHaveLength(2);
        expect(mobile[0]).toContainElement(within(entrySection('expense')).getAllByRole('article')[0]!);
        expect(mobile[1]).toContainElement(within(entrySection('income')).getAllByRole('article')[0]!);
        expect(desktop[0]).toContainElement(sectionTable('expense'));
        expect(desktop[1]).toContainElement(sectionTable('income'));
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
        const table = within(sectionTable('expense'));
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
            within(sectionTable('expense')).getByText(message).parentElement as HTMLElement,
        ];
        for (const badge of badges) {
            expect(badge).toHaveClass('whitespace-nowrap', 'max-w-40');
            expect(badge).toHaveAttribute('title', expect.stringContaining(message));
            expect(badge).toHaveAttribute('title', expect.stringContaining('WEB-Panel'));
            expect(within(badge).getByText(message)).toHaveClass('truncate');
            // BE-08: ohne Maus erreichbar — fokussierbar mit vollem Namen.
            expect(badge).toHaveAttribute('tabindex', '0');
            expect(badge).toHaveAttribute('aria-label', expect.stringContaining('WEB-Panel'));
        }
    });

    // BE-07/BE-06/BE-14: Zeilenaktionen nennen ihre Buchung, Kartenaktionen
    // haben 44-px-Mindesthöhe, das versteckte Intake-Input ist kein Tab-Stopp.
    it('benennt Zeilenaktionen mit Art, Belegnummer und Betrag (BE-07)', () => {
        renderPanel({
            entries: [{
                ...data.entries[1]!,
                receipt_no: 'R-9',
            }],
            totals: {income_cents: 25000, expense_cents: 0},
        });

        const editNames = screen.getAllByRole('button', {name: /^Bearbeiten:/})
            .map((button) => button.getAttribute('aria-label'));
        // Karte und Tabelle: beide nennen dieselbe Buchung.
        expect(editNames).toHaveLength(2);
        for (const name of editNames) {
            expect(name).toContain('Dienstleistung');
            expect(name).toContain('R-9');
            expect(name).toContain('250,00');
        }
        expect(screen.getAllByRole('button', {name: /^Löschen: Dienstleistung, R-9,/})).toHaveLength(2);
        expect(correctionButtons()).toHaveLength(2);
        expect(correctionButtons()[0]!).toHaveAttribute('aria-label', expect.stringContaining('R-9'));
    });

    it('gibt Kartenaktionen und Kopf-Knöpfen 44-px-Mindesthöhe (BE-06)', () => {
        renderPanel();
        const card = screen.getAllByRole('article')[0]!;
        for (const button of within(card).getAllByRole('button')) {
            expect(button).toHaveClass('min-h-11');
        }
        expect(screen.getByRole('button', {name: /\+ Ausgabe/})).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByRole('button', {name: /\+ Einnahme/})).toHaveClass('min-h-11', 'md:min-h-0');
        expect(screen.getByRole('button', {name: '+ Leistungstausch'})).toHaveClass('min-h-11');
        expect(screen.getByRole('button', {name: 'Datei hochladen'})).toHaveClass('min-h-11');
        expect(screen.getByTestId('ea-entries-sum-expense')).toBeVisible();
        // Die Summenbeschriftung nennt den betrieblichen Geltungsbereich (BE-13).
        expect(screen.getAllByText('Summe betrieblich')).toHaveLength(2);
    });

    it('nimmt das versteckte Intake-Input aus der Tab-Reihenfolge (BE-14)', () => {
        renderPanel();
        const input = screen.getByLabelText('Datei auswählen');
        expect(input).toHaveAttribute('tabindex', '-1');
        expect(screen.getByRole('button', {name: 'Datei hochladen'})).toBeVisible();
    });

    it('keeps the loading and error states unchanged', () => {
        const {unmount} = renderWithProviders(
            <EaPanel data={undefined} isLoading error={undefined} onRetry={() => {}}
                onCreateExpense={() => {}} onCreateIncome={() => {}}
                onCreateLeistungstausch={() => {}} onIntakeFile={() => {}} onCorrect={() => {}} />,
        );
        expect(screen.getByRole('status')).toHaveTextContent('Buchungen werden geladen …');
        unmount();

        renderWithProviders(
            <EaPanel data={undefined} isLoading={false} error={new Error('boom')}
                onRetry={vi.fn()} onCreateExpense={() => {}} onCreateIncome={() => {}}
                onCreateLeistungstausch={() => {}} onIntakeFile={() => {}} onCorrect={() => {}} />,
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

/** The desktop table's action cell of the expense section; the mobile card carries a second copy. */
function tableAction(name: string) {
    // BE-07: kontextreiche Namen („Bearbeiten: Software, …, 100,00 €“).
    return within(sectionTable('expense')).getByRole('button', {name: new RegExp(`^${name}:`)});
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
        expect(within(dialog).getByLabelText('EA-Projekt')).toHaveValue('5');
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
            own_receipt_no: null,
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
        // BE-02: der Lösch-Erfolg meldet sich mit Betrag und Monat.
        // (`formatEuro` trennt Zahl und € mit NBSP — daher das Zeichen hier.)
        await waitFor(() => expect(uiValue.showToast).toHaveBeenCalledWith(
            'success',
            expect.stringContaining('100,00\u00A0€'),
        ));
        expect(uiValue.showToast).toHaveBeenCalledWith(
            'success',
            expect.stringContaining('Mai 2026'),
        );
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
        onIntakeFile: () => {},
        onCorrect: () => {},
    };

    it('ersetzt vorhandene Buchungen nicht durch einen veralteten Fehler-Banner', () => {
        renderWithProviders(<EaPanel {...panelProps} error={new Error('alter Fehler')}/>);

        expect(screen.queryByRole('heading', {name: 'Buchungen nicht verfügbar'})).not.toBeInTheDocument();
        expect(screen.getAllByRole('article')).toHaveLength(2);
        expect(screen.getByTestId('ea-entries-refresh-error')).toBeVisible();
    });

    it('entfernt den Hinweis, sobald der nächste Abruf erfolgreich war', () => {
        const {rerender} = renderWithProviders(
            <EaPanel {...panelProps} error={new Error('alter Fehler')}/>,
        );
        expect(screen.getByTestId('ea-entries-refresh-error')).toBeVisible();

        rerender(<EaPanel {...panelProps} error={undefined}/>);

        expect(screen.queryByTestId('ea-entries-refresh-error')).not.toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
        expect(screen.getAllByRole('article')).toHaveLength(2);
    });
});

/** #181/D-115: one barter is exactly one income and one expense, shared receipt. */
const barterPair = (receiptNo: string): EaEntry[] => (['expense', 'income'] as const).map((direction, index) => ({
    id: 30 + index, year: 2026, month: 7, direction, kind_type: 'Leistungstausch',
    category: 'Leistungstausch', e1a_code: '9040', business_share: 100,
    amount_cents: 25000, business_amount_cents: 25000,
    vat_kind: null, payment_method: null, project: null, customer: null,
    receipt_no: receiptNo, note: null, checks: [],
}));

describe('EaEntriesPanel Ausgaben und Einnahmen (#181)', () => {
    it('trennt die Liste in zwei Abschnitte und summiert je Richtung aus business_amount_cents', () => {
        renderPanel();

        const expenseSection = entrySection('expense');
        const incomeSection = entrySection('income');

        expect(within(expenseSection).getByRole('heading', {name: 'Ausgaben'})).toBeVisible();
        expect(within(incomeSection).getByRole('heading', {name: 'Einnahmen'})).toBeVisible();

        // 60 % von 100,00 € betrieblich, nicht der Bruttobetrag.
        const expenseSum = within(expenseSection).getByTestId('ea-entries-sum-expense');
        expect(expenseSum).toHaveTextContent(/60,00\s€/);
        expect(expenseSum).toHaveAttribute('data-cents', '6000');

        const incomeSum = within(incomeSection).getByTestId('ea-entries-sum-income');
        expect(incomeSum).toHaveTextContent(/250,00\s€/);
        expect(incomeSum).toHaveAttribute('data-cents', '25000');

        // Jede Buchung steht nur in ihrem Abschnitt, in Karte und Tabelle.
        expect(within(expenseSection).getAllByRole('article')).toHaveLength(1);
        expect(within(incomeSection).getAllByRole('article')).toHaveLength(1);
        expect(within(sectionTable('expense')).getByText('Mai')).toBeVisible();
        expect(within(sectionTable('income')).getByText('Juni')).toBeVisible();
        expect(within(expenseSection).queryByText('R-1')).not.toBeInTheDocument();
        expect(within(incomeSection).queryByText('Beleg fehlt')).not.toBeInTheDocument();
    });

    it('zählt einen Leistungstausch je Richtung genau einmal (D-114/D-115)', () => {
        renderPanel({
            entries: barterPair('LT-1'),
            totals: {income_cents: 25000, expense_cents: 25000},
        });

        const expenseSum = within(entrySection('expense')).getByTestId('ea-entries-sum-expense');
        const incomeSum = within(entrySection('income')).getByTestId('ea-entries-sum-income');

        // Beide Richtungen tragen die 250,00 € genau einmal — nicht 500,00 € und
        // nicht 0,00 €. Der Saldo (Einnahmen − Ausgaben) bleibt damit 0.
        expect(expenseSum).toHaveAttribute('data-cents', '25000');
        expect(incomeSum).toHaveAttribute('data-cents', '25000');
        expect(within(entrySection('expense')).getAllByRole('article')).toHaveLength(1);
        expect(within(entrySection('income')).getAllByRole('article')).toHaveLength(1);

        // Der Hinweis erklärt die Doppelerscheinung, statt sie stillschweigend zu tun.
        expect(screen.getByTestId('ea-entries-barter-note')).toHaveTextContent('Jede Summe zählt nur die Buchungen ihrer Richtung');
    });

    it('hält alle Buchungsdialoge und Zeilenaktionen in beiden Abschnitten erreichbar (D-95)', async () => {
        const user = userEvent.setup();
        const onCreateExpense = vi.fn();
        const onCreateIncome = vi.fn();
        const onCreateLeistungstausch = vi.fn();
        const onIntakeFile = vi.fn();

        renderWithProviders(
            <EaPanel
                data={{entries: [...barterPair('LT-2'), incomeEntry({id: 40, receipt_no: 'R-4', correctable: true})], totals: {income_cents: 50000, expense_cents: 25000}}}
                isLoading={false}
                error={undefined}
                onRetry={() => {}}
                onCreateExpense={onCreateExpense}
                onCreateIncome={onCreateIncome}
                onCreateLeistungstausch={onCreateLeistungstausch}
                onIntakeFile={onIntakeFile}
                onCorrect={() => {}}
            />,
        );

        // Je Abschnitt der eigene Dialog-Knopf, beide richtungsübergreifenden
        // Dialoge einmal in der gemeinsamen Kopfzeile.
        await user.click(within(entrySection('expense')).getByRole('button', {name: '+ Ausgabe'}));
        await user.click(within(entrySection('income')).getByRole('button', {name: '+ Einnahme'}));
        await user.click(screen.getByRole('button', {name: '+ Leistungstausch'}));
        expect(screen.getByRole('button', {name: 'Datei hochladen'})).toBeVisible();
        await user.upload(screen.getByLabelText('Datei auswählen'), new File(['%PDF-1.4'], 'rechnung.pdf', {type: 'application/pdf'}));

        expect(onCreateExpense).toHaveBeenCalledTimes(1);
        expect(onCreateIncome).toHaveBeenCalledTimes(1);
        expect(onCreateLeistungstausch).toHaveBeenCalledTimes(1);
        expect(onIntakeFile).toHaveBeenCalledTimes(1);

        // Bearbeiten und Löschen stehen an jeder Zeile, in Karte und Tabelle, in
        // beiden Abschnitten.
        for (const direction of ['expense', 'income'] as const) {
            expect(within(entrySection(direction)).getAllByRole('button', {name: /^Bearbeiten:/}).length)
                .toBeGreaterThan(0);
            expect(within(entrySection(direction)).getAllByRole('button', {name: /^Löschen:/}).length)
                .toBeGreaterThan(0);
        }
        // Berichtigen (Korrektur) nur an einer übernommenen Rechnung — im
        // Einnahmen-Abschnitt der Buchung mit Beleg R-4.
        expect(within(entrySection('income')).getAllByRole('button', {name: /^Korrektur:/}).length)
            .toBeGreaterThan(0);
        expect(within(entrySection('expense')).queryAllByRole('button', {name: /^Korrektur:/})).toHaveLength(0);
    });

    it('reicht eine über 10 MiB große Datei an den Intake-Hook weiter (#399/R4: eine Prüfung dort)', async () => {
        const user = userEvent.setup();
        const onIntakeFile = vi.fn();
        vi.mocked(uiValue.showToast).mockClear();
        renderWithProviders(
            <EaPanel
                data={data}
                isLoading={false}
                error={undefined}
                onRetry={() => {}}
                onCreateExpense={() => {}}
                onCreateIncome={() => {}}
                onCreateLeistungstausch={() => {}}
                onIntakeFile={onIntakeFile}
                onCorrect={() => {}}
            />,
        );

        const tooLarge = new File(
            [new Uint8Array(EA_DOCUMENT_MAX_BYTES + 1)], 'gross.pdf', {type: 'application/pdf'},
        );
        await user.upload(screen.getByLabelText('Datei auswählen'), tooLarge);

        // #399/R4: das Panel prüft nicht mehr selbst; `useEaDocumentIntake`
        // weist die Datei mit derselben deutschen Meldung ohne Request ab
        // (Pin in useEaDocumentIntake.test.ts).
        expect(onIntakeFile).toHaveBeenCalledWith(tooLarge);
    });

    it('zeigt jeden Abschnitt auch ohne Buchungen mit Summe Null', () => {
        renderPanel({entries: [], totals: {income_cents: 0, expense_cents: 0}});

        expect(within(entrySection('expense')).getByRole('heading', {name: 'Ausgaben'})).toBeVisible();
        expect(within(entrySection('expense')).getByTestId('ea-entries-sum-expense')).toHaveAttribute('data-cents', '0');
        expect(within(entrySection('expense')).getByText('Noch keine Ausgaben erfasst.')).toBeVisible();
        expect(within(entrySection('income')).getByText('Noch keine Einnahmen erfasst.')).toBeVisible();
        expect(within(entrySection('income')).getByTestId('ea-entries-sum-income')).toHaveAttribute('data-cents', '0');
    });
});

/** #173: a receipt number is a single token; the cell must not wrap it. */
describe('EaEntriesPanel Belegnummer (#173)', () => {
    it('rendert die Belegnummer ohne Umbruch im Token', () => {
        renderPanel({
            entries: [{
                ...data.entries[1],
                receipt_no: 'KERSCHI-2026-05-ABCDEF',
            }],
            totals: {income_cents: 25000, expense_cents: 0},
        });

        const cell = within(entrySection('income')).getByTestId('ea-entry-receipt');
        expect(cell).toHaveTextContent('KERSCHI-2026-05-ABCDEF');
        expect(cell).toHaveClass('whitespace-nowrap');
        // BE-12: auch die mobile Karte hält das Token einzeilig (`nowrap`).
        const cardReceipt = within(screen.getAllByRole('article')[0]!).getByTestId('ea-entry-receipt-card');
        expect(cardReceipt).toHaveTextContent('KERSCHI-2026-05-ABCDEF');
        expect(cardReceipt).toHaveClass('whitespace-nowrap');
    });
});

/** #172: the own receipt number is its own column next to the booking receipt. */
describe('EaEntriesPanel eigene Belegnummer (#172)', () => {
    it('zeigt die eigene Nummer getrennt von der Belegnummer', () => {
        renderPanel({
            entries: [{
                ...data.entries[1],
                receipt_no: 'EB-2026-007',
                own_receipt_no: 'PAP-2026-7',
            }],
            totals: {income_cents: 25000, expense_cents: 0},
        });

        const section = entrySection('income');
        expect(within(section).getByTestId('ea-entry-receipt')).toHaveTextContent('EB-2026-007');
        expect(within(section).getByTestId('ea-entry-own-receipt')).toHaveTextContent('PAP-2026-7');
        expect(within(section).getByRole('columnheader', {name: 'Eigene Nr.'})).toBeVisible();
    });
});

/** #262: identical receipt numbers get a display-only marker on every booking. */
describe('EaEntriesPanel mehrfach verwendete Belegnummer (#262)', () => {
    const receiptEntry = (
        id: number, direction: 'expense' | 'income', receipt_no: string, amount_cents: number,
    ): EaEntry => ({
        id, year: 2026, month: 1, direction, kind_type: 'Dienstleistung',
        e1a_code: direction === 'income' ? '9040' : '9190', business_share: 100,
        amount_cents, business_amount_cents: amount_cents,
        vat_kind: null, payment_method: null, project: null, customer: null,
        receipt_no, note: null, checks: [],
    });

    it('kennzeichnet alle drei Buchungen mit R-2026-001, aber keine eindeutige Nummer', () => {
        renderPanel({
            entries: [
                receiptEntry(1, 'expense', 'R-2026-001', 24000),
                receiptEntry(2, 'expense', 'R-2026-001', 2000),
                receiptEntry(3, 'income', 'R-2026-001', 24000),
                receiptEntry(4, 'expense', 'R-UNIQUE', 10000),
            ],
            totals: {income_cents: 24000, expense_cents: 36000},
        });

        const expenseBadges = within(sectionTable('expense')).getAllByTestId('ea-entry-receipt-multiple');
        const incomeBadges = within(sectionTable('income')).getAllByTestId('ea-entry-receipt-multiple');
        expect(expenseBadges).toHaveLength(2);
        expect(incomeBadges).toHaveLength(1);
        for (const badge of [...expenseBadges, ...incomeBadges]) {
            expect(badge).toHaveTextContent('mehrfach (3)');
            expect(badge).toHaveAttribute('title', 'Beleg R-2026-001 ist auf 3 Buchungen verwendet.');
        }
        // Kompakte Ansicht und Tabelle tragen dieselbe Kennzeichnung.
        expect(screen.getAllByTestId('ea-entry-receipt-multiple')).toHaveLength(6);

        const uniqueCard = screen.getAllByRole('article').find((card) => within(card).queryByText('R-UNIQUE'));
        expect(uniqueCard).toBeDefined();
        expect(within(uniqueCard!).queryByTestId('ea-entry-receipt-multiple')).not.toBeInTheDocument();
        const uniqueRow = within(sectionTable('expense')).getAllByRole('row')
            .find((row) => within(row).queryByText('R-UNIQUE'));
        expect(within(uniqueRow!).queryByTestId('ea-entry-receipt-multiple')).not.toBeInTheDocument();
    });

    it('zählt über beide Richtungen, auch beim Leistungstausch (D-115)', () => {
        renderPanel({entries: barterPair('LT-7'), totals: {income_cents: 25000, expense_cents: 25000}});

        const badges = screen.getAllByTestId('ea-entry-receipt-multiple');
        expect(badges).toHaveLength(4); // zwei Buchungen × Karte und Tabelle
        expect(badges[0]).toHaveTextContent('mehrfach (2)');
    });
});

/** #263: the two always-empty columns collapse; actions stay on one line. */
describe('EaEntriesPanel Tabellenbreite (#263)', () => {
    it('blendet beide leeren Spalten aus und hält Bearbeiten/Löschen in einer Zeile', () => {
        renderPanel({
            entries: [{...data.entries[1]!, checks: []}],
            totals: {income_cents: 25000, expense_cents: 0},
        });

        const table = within(sectionTable('income'));
        expect(table.queryByRole('columnheader', {name: 'Eigene Nr.'})).not.toBeInTheDocument();
        expect(table.queryByRole('columnheader', {name: 'Prüfung'})).not.toBeInTheDocument();
        expect(table.getAllByRole('columnheader')).toHaveLength(7);
        expect(table.queryByTestId('ea-entry-own-receipt')).not.toBeInTheDocument();

        const edit = table.getByRole('button', {name: /^Bearbeiten:/});
        const del = table.getByRole('button', {name: /^Löschen:/});
        expect(edit.parentElement).toBe(del.parentElement);
        expect(edit.parentElement).toHaveClass('flex-nowrap');
        expect(edit.parentElement).not.toHaveClass('flex-wrap');
        expect(screen.getAllByRole('article')[0]).not.toHaveTextContent('Eigene Nr.');
    });

    it('zeigt die Spalten wieder, sobald Wert oder fehlgeschlagener Check vorliegen', () => {
        renderPanel({
            entries: [{
                ...data.entries[1]!,
                own_receipt_no: 'EIGEN-1',
                checks: [{code: 'X', ok: false, message: 'Hinweis', hint: 'Hilfe'}],
            }],
            totals: {income_cents: 25000, expense_cents: 0},
        });

        const table = within(sectionTable('income'));
        expect(table.getByRole('columnheader', {name: 'Eigene Nr.'})).toBeVisible();
        expect(table.getByRole('columnheader', {name: 'Prüfung'})).toBeVisible();
        expect(table.getByTestId('ea-entry-own-receipt')).toHaveTextContent('EIGEN-1');
        expect(table.getByText('Hinweis')).toBeVisible();
        expect(table.getAllByRole('columnheader')).toHaveLength(9);
    });
});

/** #264: the cockpit filters the year list and hands down the active scope. */
describe('EaEntriesPanel Monats- und Jahresumfang (#264)', () => {
    const scopedData: EaEntriesResponse = {
        entries: [{...data.entries[0]!, month: 9}],
        totals: {income_cents: 0, expense_cents: 6000},
    };

    function renderScoped(
        response: EaEntriesResponse,
        scopeLabel: string,
        isYearScope: boolean,
        onScopeChange: (isYear: boolean) => void,
    ) {
        return renderWithProviders(
            <EaPanel
                data={response}
                isLoading={false}
                error={undefined}
                onRetry={() => {}}
                onCreateExpense={() => {}}
                onCreateIncome={() => {}}
                onCreateLeistungstausch={() => {}}
                onIntakeFile={() => {}}
                onCorrect={() => {}}
                scopeLabel={scopeLabel}
                isYearScope={isYearScope}
                onScopeChange={onScopeChange}
            />,
        );
    }

    it('nennt den Monat in beiden Überschriften und zählt und summiert nur die übergebenen Zeilen', () => {
        renderScoped(scopedData, 'September 2026', false, () => {});

        expect(within(entrySection('expense')).getByRole('heading', {name: 'Ausgaben · September 2026'})).toBeVisible();
        expect(within(entrySection('income')).getByRole('heading', {name: 'Einnahmen · September 2026'})).toBeVisible();
        expect(within(entrySection('expense')).getByText('1 Buchung')).toBeVisible();
        expect(within(entrySection('expense')).getByTestId('ea-entries-sum-expense')).toHaveAttribute('data-cents', '6000');
        expect(within(entrySection('income')).getByText('0 Buchungen')).toBeVisible();
        expect(within(sectionTable('expense')).getAllByRole('row')).toHaveLength(2);
    });

    it('nennt im Jahresumfang das Jahr und zeigt alle übergebenen Buchungen', () => {
        renderScoped(data, 'Jahr 2026', true, () => {});

        expect(within(entrySection('expense')).getByRole('heading', {name: 'Ausgaben · Jahr 2026'})).toBeVisible();
        expect(within(entrySection('income')).getByRole('heading', {name: 'Einnahmen · Jahr 2026'})).toBeVisible();
        expect(within(entrySection('expense')).getByTestId('ea-entries-sum-expense')).toHaveAttribute('data-cents', '6000');
        expect(within(entrySection('income')).getByTestId('ea-entries-sum-income')).toHaveAttribute('data-cents', '25000');
        expect(within(sectionTable('expense')).getByText('Mai')).toBeVisible();
        expect(within(sectionTable('income')).getByText('Juni')).toBeVisible();
    });

    it('bietet einen beschrifteten „Ganzes Jahr“-Schalter und meldet den Wechsel', async () => {
        const onScopeChange = vi.fn();
        renderScoped(scopedData, 'September 2026', false, onScopeChange);

        const toggle = screen.getByRole('checkbox', {name: 'Ganzes Jahr'});
        expect(toggle).not.toBeChecked();
        await userEvent.click(toggle);
        expect(onScopeChange).toHaveBeenCalledWith(true);
    });

    it('springt nicht zurück, während der Router die neue Adresse noch nicht geliefert hat (#264)', async () => {
        const onScopeChange = vi.fn();
        renderScoped(scopedData, 'September 2026', false, onScopeChange);

        const toggle = screen.getByRole('checkbox', {name: 'Ganzes Jahr'});
        await userEvent.click(toggle);

        // The router commits `zeitraum=jahr` in a transition; until it lands the
        // prop is still `false`. A controlled input would undo the click here.
        expect(onScopeChange).toHaveBeenCalledWith(true);
        expect(toggle).toBeChecked();
    });
});
