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

    return renderWithProviders(<EaWarehousePanel year={2026} month={5}/>);
}

async function fillBasics(user: ReturnType<typeof userEvent.setup>, receiptNo: string) {
    await user.type(screen.getByLabelText('Tag'), '6');
    await user.type(screen.getByLabelText('Beschreibung'), 'Druckerpapier');
    await user.type(screen.getByLabelText('Lieferant'), 'Bürobedarf GmbH');
    await user.type(screen.getByLabelText('Betrag (€)'), '12,50');
    await user.type(screen.getByLabelText('Belegnummer'), receiptNo);
}

describe('EaWarehousePanel (D-109, #131)', () => {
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

    it('verlangt bei WE-Belegen eine Art und schaltet den Button erst frei, wenn sie gesetzt ist', async () => {
        const user = userEvent.setup();
        renderPanel();

        await fillBasics(user, 'WE-2026-0002');

        expect(await screen.findByText('Bei WE-Belegen ist die Ausgaben-Art erforderlich.')).toBeVisible();
        const save = screen.getByRole('button', {name: 'Wareneingang speichern'});
        expect(save).toBeDisabled();

        await user.selectOptions(screen.getByRole('combobox'), 'Klimaticket');

        await waitFor(() => expect(save).toBeEnabled());
        expect(screen.queryByText('Bei WE-Belegen ist die Ausgaben-Art erforderlich.')).not.toBeInTheDocument();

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

    it('verlangt ohne passende A-Buchung eine Art, auch ohne WE-Präfix', async () => {
        const user = userEvent.setup();
        renderPanel([], [
            expense({receipt_no: 'R-2026-0099', month: 6}),
            expense({receipt_no: 'R-2026-0100', direction: 'income'}),
        ]);

        await fillBasics(user, 'R-404');

        expect(await screen.findByText('Ohne passende A-Buchung ist die Ausgaben-Art erforderlich.')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Wareneingang speichern'})).toBeDisabled();
        expect(createEaWarehouse).not.toHaveBeenCalled();
    });

    it('erbt die Art aus der verknüpften A-Buchung und lässt sie leer', async () => {
        const user = userEvent.setup();
        renderPanel([warehouseEntry({expense_kind: 'Klimaticket'})], [expense()]);

        await fillBasics(user, 'R-2026-0077');

        expect(screen.getByLabelText('Ausgaben-Art')).toHaveValue('Wareneinkäufe');
        const save = screen.getByRole('button', {name: 'Wareneingang speichern'});
        await waitFor(() => expect(save).toBeEnabled());
        expect(screen.queryByText('Ohne passende A-Buchung ist die Ausgaben-Art erforderlich.')).not.toBeInTheDocument();

        // Die Art darf bewusst leer bleiben: die A-Buchung dokumentiert den
        // betrieblichen Anteil, die WEB-Zeile trägt keine eigene Klassifikation.
        await user.selectOptions(screen.getByLabelText('Ausgaben-Art'), '');
        await waitFor(() => expect(save).toBeEnabled());
        await user.click(save);

        await waitFor(() => expect(createEaWarehouse).toHaveBeenCalledWith(expect.objectContaining({
            receipt_no: 'R-2026-0077',
            expense_kind: null,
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
});
