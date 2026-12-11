import {beforeEach, describe, expect, it, vi} from 'vitest';
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    createEaWarehouse,
    useEaEntries,
    useEaReference,
    useEaWarehouse,
    type EaEntry,
    type EaKind,
    type EaWarehouseEntry,
} from '../../../../logic/useEa';
import {renderWithProviders} from '../../../../test-setup';
import EaWarehousePanel from '../EaWarehousePanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        createEaWarehouse: vi.fn(),
        useEaWarehouse: vi.fn(),
        useEaReference: vi.fn(),
        useEaEntries: vi.fn(),
    };
});

function swrResult<R>(data: unknown, mutate: () => Promise<unknown> = vi.fn()): R {
    return {data, error: undefined, isLoading: false, mutate} as unknown as R;
}

const kinds: EaKind[] = [
    {type: 'Wareneinkäufe', e1a: '9100 - Waren', share_percent: null},
    {type: 'Klimaticket', e1a: '9230 - Übrige Betriebsausgaben', share_percent: 50},
];

const warehouseEntry = (overrides: Partial<EaWarehouseEntry> = {}): EaWarehouseEntry => ({
    id: 1,
    year: 2026,
    month: 5,
    day: 5,
    description: 'Druckerpapier',
    supplier: 'Bürobedarf GmbH',
    expense_kind: 'Klimaticket',
    business_share: 50,
    amount_cents: 1250,
    receipt_no: 'WE-2026-0001',
    ...overrides,
});

const expense = (overrides: Partial<EaEntry> = {}): EaEntry => ({
    id: 11,
    year: 2026,
    month: 5,
    day: 5,
    direction: 'expense',
    kind_type: 'Wareneinkäufe',
    e1a_code: '9100',
    business_share: 60,
    amount_cents: 1250,
    business_amount_cents: 750,
    vat_kind: null,
    payment_method: null,
    project: null,
    customer: null,
    receipt_no: 'R-2026-0077',
    category: null,
    description: 'A-Buchung',
    note: null,
    ...overrides,
});

function renderPanel(
    warehouseEntries: EaWarehouseEntry[] = [],
    aEntries: EaEntry[] = [],
    expenseKinds: EaKind[] = kinds,
    year = 2026,
    month = 5,
) {
    vi.mocked(useEaWarehouse).mockReturnValue(swrResult<ReturnType<typeof useEaWarehouse>>({
        entries: warehouseEntries,
        total_cents: warehouseEntries.reduce((sum, entry) => sum + entry.amount_cents, 0),
    }));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
        expense_kinds: expenseKinds,
    }));
    vi.mocked(useEaEntries).mockReturnValue(swrResult<ReturnType<typeof useEaEntries>>({
        entries: aEntries,
        totals: {income_cents: 0, expense_cents: 0},
    }));

    return renderWithProviders(<EaWarehousePanel year={year} month={month}/>);
}

async function fillBasics(user: ReturnType<typeof userEvent.setup>, receiptNo: string) {
    await user.type(screen.getByLabelText('Tag'), '6');
    await user.type(screen.getByLabelText('Beschreibung'), 'Druckerpapier');
    await user.type(screen.getByLabelText('Lieferant'), 'Bürobedarf GmbH');
    await user.type(screen.getByLabelText('Betrag (€)'), '12,50');
    await user.type(screen.getByLabelText('Belegnummer'), receiptNo);
}

describe('EaWarehousePanel (D-121, #131)', () => {
    beforeEach(() => {
        vi.mocked(createEaWarehouse).mockReset();
        vi.mocked(createEaWarehouse).mockResolvedValue(undefined);
        vi.mocked(useEaWarehouse).mockReset();
        vi.mocked(useEaReference).mockReset();
        vi.mocked(useEaEntries).mockReset();
    });

    it('übernimmt Art und Lieferant aus dem letzten Wareneingang', () => {
        renderPanel([warehouseEntry()]);

        expect(screen.getByLabelText('Ausgaben-Art')).toHaveValue('Klimaticket');
        expect(screen.getByLabelText('Lieferant')).toHaveValue('Bürobedarf GmbH');
        expect(screen.getAllByText(/12,50/).length).toBeGreaterThan(0);
    });

    it('verlangt bei jeder Zeile eine Art und schaltet den Button erst frei, wenn sie gesetzt ist', async () => {
        const user = userEvent.setup();
        renderPanel();

        await fillBasics(user, 'WE-2026-0002');

        const save = screen.getByRole('button', {name: 'Wareneingang speichern'});
        expect(save).toBeDisabled();

        // Die Meldung erscheint, sobald das Feld berührt wurde.
        const kind = screen.getByRole('combobox');
        await user.selectOptions(kind, 'Klimaticket');
        await user.selectOptions(kind, '');
        expect(await screen.findByText('Bitte eine Ausgaben-Art angeben.')).toBeVisible();
        expect(save).toBeDisabled();

        await user.selectOptions(kind, 'Klimaticket');

        await waitFor(() => expect(save).toBeEnabled());
        expect(screen.queryByText('Bitte eine Ausgaben-Art angeben.')).not.toBeInTheDocument();

        await user.click(save);

        await waitFor(() => expect(createEaWarehouse).toHaveBeenCalledWith({
            year: 2026,
            month: 5,
            day: 6,
            description: 'Druckerpapier',
            supplier: 'Bürobedarf GmbH',
            expense_kind: 'Klimaticket',
            amount_cents: 1250,
            receipt_no: 'WE-2026-0002',
        }));
    });

    it('verlangt die Art auch bei einer passenden A-Buchung (D-121)', async () => {
        const user = userEvent.setup();
        renderPanel([], [expense()]);

        await fillBasics(user, 'R-2026-0077');

        expect(screen.getByRole('button', {name: 'Wareneingang speichern'})).toBeDisabled();
        expect(createEaWarehouse).not.toHaveBeenCalled();
    });

    it('speichert die gewählte Art und erbt sie nicht von der A-Buchung (D-121)', async () => {
        const user = userEvent.setup();
        renderPanel([warehouseEntry({expense_kind: 'Klimaticket'})], [expense()]);

        await fillBasics(user, 'R-2026-0077');

        // Die Vorbelegung kommt aus dem letzten Wareneingang, nicht aus der
        // A-Buchung; zurücksetzen sperrt den Button wieder.
        const kind = screen.getByLabelText('Ausgaben-Art');
        expect(kind).toHaveValue('Klimaticket');
        const save = screen.getByRole('button', {name: 'Wareneingang speichern'});
        await waitFor(() => expect(save).toBeEnabled());

        await user.selectOptions(kind, '');
        await waitFor(() => expect(save).toBeDisabled());
        expect(screen.getByText('Bitte eine Ausgaben-Art angeben.')).toBeVisible();

        await user.selectOptions(kind, 'Wareneinkäufe');
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        await waitFor(() => expect(createEaWarehouse).toHaveBeenCalledWith(expect.objectContaining({
            receipt_no: 'R-2026-0077',
            expense_kind: 'Wareneinkäufe',
        })));
    });

    it('zeigt inline Meldungen für Tag und Betrag an', async () => {
        const user = userEvent.setup();
        renderPanel();

        const day = screen.getByLabelText('Tag');
        await user.type(day, '32');
        expect(await screen.findByText('Bitte einen Tag zwischen 1 und 31 angeben.')).toBeVisible();

        await user.clear(day);
        await user.type(day, '5');
        await user.type(screen.getByLabelText('Betrag (€)'), '0');
        expect(await screen.findByText('Bitte einen positiven Betrag angeben.')).toBeVisible();
    });
});

/** #173: the warehouse table keeps a long receipt number on one line. */
describe('EaWarehousePanel Belegnummer (#173)', () => {
    it('rendert die Belegnummer der Wareneingangszeile ohne Umbruch im Token', () => {
        renderPanel([warehouseEntry({receipt_no: 'KERSCHI-2026-05-ABCDEF'})]);

        const cell = screen.getByTestId('ea-warehouse-receipt');
        expect(cell).toHaveTextContent('KERSCHI-2026-05-ABCDEF');
        expect(cell).toHaveClass('whitespace-nowrap');
    });

    it('zeigt auf schmalen Viewports Karten anstelle der breiten Tabelle (SB-17)', () => {
        renderPanel([warehouseEntry({receipt_no: 'KERSCHI-2026-05-ABCDEF'})]);

        const cards = screen.getByTestId('ea-warehouse-cards');
        expect(cards).toHaveClass('md:hidden');
        expect(cards).toHaveTextContent('Druckerpapier');
        expect(cards).toHaveTextContent('12,50 €');
        expect(cards).toHaveTextContent('50 %');
        expect(screen.getByTestId('ea-warehouse-receipt').closest('div')).toHaveClass('hidden', 'md:block');
    });
});

// #404: Tagfeld im laufenden Monat auf heute begrenzt; die deutsche
// 422-Feldmeldung wird unverändert gezeigt.
describe('EaWarehousePanel · Zukunftsdatum (#404)', () => {
    beforeEach(() => {
        vi.mocked(createEaWarehouse).mockReset();
        vi.mocked(createEaWarehouse).mockResolvedValue(undefined);
        vi.mocked(useEaWarehouse).mockReset();
        vi.mocked(useEaReference).mockReset();
        vi.mocked(useEaEntries).mockReset();
    });

    it('begrenzt den Tag im laufenden Monat auf heute', () => {
        const now = new Date();
        renderPanel([], [], kinds, now.getFullYear(), now.getMonth() + 1);

        expect(screen.getByLabelText('Tag')).toHaveAttribute('max', String(now.getDate()));
    });

    it('zeigt die deutsche 422-Feldmeldung unverändert', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaWarehouse).mockRejectedValueOnce(Object.assign(
            new Error('Die angegebenen Daten sind ungültig.'),
            {info: {message: 'Die angegebenen Daten sind ungültig.', errors: {day: ['Das Datum darf nicht in der Zukunft liegen.']}}},
        ));
        renderPanel();

        await fillBasics(user, 'WE-404-0001');
        await user.selectOptions(screen.getByRole('combobox'), 'Klimaticket');
        const save = screen.getByRole('button', {name: 'Wareneingang speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        expect(await screen.findByRole('alert'))
            .toHaveTextContent('Das Datum darf nicht in der Zukunft liegen.');
    });
});

// SB-Reste: deutscher Betrag, Erfolgsmeldung, Anteilsspalte, Monatswechsel-Reset.
describe('EaWarehousePanel · Sonderbuchungen-Reste (SB-05/16/18/19)', () => {
    beforeEach(() => {
        vi.mocked(createEaWarehouse).mockReset();
        vi.mocked(createEaWarehouse).mockResolvedValue(undefined);
        vi.mocked(useEaWarehouse).mockReset();
        vi.mocked(useEaReference).mockReset();
        vi.mocked(useEaEntries).mockReset();
    });

    // SB-05: 1.250,00 wird als deutsche Euro-Eingabe zu ganzen Cent.
    it('speichert 1.250,00 als 125000 Cent (SB-05)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await user.type(screen.getByLabelText('Tag'), '6');
        await user.type(screen.getByLabelText('Beschreibung'), 'Druckerpapier');
        await user.type(screen.getByLabelText('Lieferant'), 'Bürobedarf GmbH');
        await user.type(screen.getByLabelText('Betrag (€)'), '1.250,00');
        await user.type(screen.getByLabelText('Belegnummer'), 'WE-2026-0003');
        await user.selectOptions(screen.getByRole('combobox'), 'Klimaticket');

        await user.click(screen.getByRole('button', {name: 'Wareneingang speichern'}));

        await waitFor(() => expect(createEaWarehouse).toHaveBeenCalledWith(
            expect.objectContaining({amount_cents: 125000}),
        ));
    });

    // SB-16: nach dem Speichern steht die Erfolgsmeldung im Formular.
    it('zeigt nach dem Speichern „Wareneingang gespeichert.“ (SB-16)', async () => {
        const user = userEvent.setup();
        renderPanel();

        await fillBasics(user, 'WE-2026-0004');
        await user.selectOptions(screen.getByRole('combobox'), 'Klimaticket');
        await user.click(screen.getByRole('button', {name: 'Wareneingang speichern'}));

        expect(await screen.findByTestId('ea-warehouse-saved')).toBeVisible();
    });

    // SB-18: die Tabelle zeigt den Betriebsanteil je Zeile.
    it('zeigt den Betriebsanteil je Wareneingangszeile (SB-18)', () => {
        renderPanel([warehouseEntry()]);

        expect(screen.getAllByText('50 %')).toHaveLength(2);
    });

    // SB-19: ein Monatswechsel setzt begonnene Eingaben zurück.
    it('setzt das Formular beim Monatswechsel zurück (SB-19)', async () => {
        const user = userEvent.setup();
        const {rerender} = renderPanel([], [], kinds, 2026, 5);

        await user.type(screen.getByLabelText('Beschreibung'), 'Nicht speichern');

        // Der Mock liefert für jeden Aufruf dieselbe (leere) Liste; entscheidend
        // ist allein, dass die Eingabe des alten Monats nicht stehen bleibt.
        vi.mocked(useEaWarehouse).mockReturnValue(swrResult<ReturnType<typeof useEaWarehouse>>({
            entries: [warehouseEntry({month: 6})],
            total_cents: 1250,
        }));
        rerender(<EaWarehousePanel year={2026} month={6}/>);

        expect(screen.getByLabelText('Beschreibung')).toHaveValue('');
    });
});
