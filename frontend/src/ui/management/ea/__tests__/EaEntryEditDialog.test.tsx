import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    revalidateEa,
    updateEaEntry,
    useEaReference,
    type EaEntry,
    type EaReference,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaEntryEditDialog from '../EaEntryEditDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaReference: vi.fn(),
        updateEaEntry: vi.fn(),
        revalidateEa: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const reference: EaReference = {
    business_year: 2026,
    units: {money: 'EUR', time: 'Minuten', share: '%', rate: '%'},
    expense_kinds: [
        {type: 'Software', e1a: '9190 - Provisionen', share_percent: 100},
        {type: 'Wareneinkäufe', e1a: '9100 - Waren', share_percent: 100},
        {type: 'Ohne Vorgabe', e1a: null, share_percent: null},
    ],
    income_kinds: [
        {type: 'Honorar', e1a: '9040 - Honorare', share_percent: 100},
        {type: 'Vermietung Einnahmen', e1a: 'E1B 9460 - Mieteinnahmen', share_percent: 100},
    ],
    vat_kinds: [],
    vehicle_types: [],
    payment_methods: [],
    projects: [],
    travel: {countries: [], domestic: {day_cents: 3000, night_cents: 1700}},
    holidays: [],
    income_tax: {
        stages: [],
        tax_free_threshold_cents: 0,
        basic_allowance: {limit_cents: 0, rate_per_10000: 0, maximum_cents: 0},
    },
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
};

const baseEntry: EaEntry = {
    id: 5, year: 2026, month: 5, day: 12, direction: 'expense', kind_type: 'Software',
    e1a_code: '9190', business_share: 100, amount_cents: 10000, business_amount_cents: 10000,
    vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'R-7',
    category: 'Software', description: 'Abo Software', note: null, checks: [],
};

function renderEdit(entry: EaEntry = baseEntry, referenceData: EaReference = reference) {
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(referenceData));
    renderWithProviders(<EaEntryEditDialog entry={entry} onClose={() => {}}/>);
    return screen.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
    vi.mocked(updateEaEntry).mockResolvedValue({entry: baseEntry});
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
});

describe('EaEntryEditDialog · Kategorie und Anteil (D-107/D-110)', () => {
    // #170: der Kategoriewechsel setzte den Anteil still auf den Vorgabewert
    // der neuen Art und überschrieb damit einen gespeicherten Wert (real:
    // N-2026-001/002, business_amount_cents hätte sich verdoppelt).
    it('behält den gespeicherten Betriebsanteil beim Kategoriewechsel (#170)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, business_share: 20, business_amount_cents: 2000});
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveValue(20);

        // „Software" hat 100 % Katalogvorgabe, „Ohne Vorgabe" gar keine.
        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Ohne Vorgabe');
        expect(share).toHaveValue(20);
        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Software');
        expect(share).toHaveValue(20);

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            business_share: 20,
        }));
    });

    it('übernimmt beim Wählen den Vorgabewert aus der Katalogzeile, überschreibt ihn aber nicht (D-110)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();

        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ 9190 · Provisionen');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveValue(100);

        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Ohne Vorgabe');
        expect(share).toHaveValue(100);
        await user.clear(share);
        await user.type(share, '60');
        expect(share).toHaveValue(60);

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            kind_type: 'Ohne Vorgabe',
            category: 'Ohne Vorgabe',
            business_share: 60,
            e1a_code: null,
        }));
    });

    // #105: die Reparatur von amountCentsOrNull darf negative Cent nicht ablehnen.
    it('akzeptiert einen negativen Betrag als Korrektur (#105)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const amount = within(dialog).getByLabelText('Betrag (€)');
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});

        await user.clear(amount);
        await user.type(amount, '-70,00');
        expect(save).toBeEnabled();
        expect(within(dialog).queryByText('Bitte einen gültigen Betrag angeben')).not.toBeInTheDocument();

        await user.click(save);
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({amount_cents: -7000}));
    });

    it('blockiert den Save bei leerer Kategorie und bei leerer Belegnummer', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit();
        const category = within(dialog).getByLabelText('Kategorie');
        const receipt = within(dialog).getByLabelText('Belegnummer');
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});

        await user.selectOptions(category, '');
        expect(within(dialog).getByText('Bitte eine Kategorie auswählen')).toBeVisible();
        expect(save).toBeDisabled();

        await user.selectOptions(category, 'Software');
        expect(save).toBeEnabled();

        await user.clear(receipt);
        expect(save).toBeDisabled();
        expect(updateEaEntry).not.toHaveBeenCalled();
    });

    it('zeigt eine abweichende Altkategorie und übernimmt sie nur auf ausdrücklichen Klick (D-107)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, category: 'Büro'});
        const hint = within(dialog).getByTestId('ea-entry-category-mismatch');
        expect(hint).toHaveTextContent('Büro');

        await user.click(within(hint).getByRole('button', {name: 'Kategorie aus der Art übernehmen'}));
        expect(within(dialog).queryByTestId('ea-entry-category-mismatch')).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({category: 'Software'}));
    });
});

describe('EaEntryEditDialog · Kennzahl (D-117/EUE-034)', () => {
    // D-117: 9100 speichert direkt; der offene WEB-Posten ist ein Monats-Check.
    it('speichert KZ 9100 ohne Bestätigungsdialog (D-117)', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({
            ...baseEntry, kind_type: 'Wareneinkäufe', e1a_code: '9100', category: 'Wareneinkäufe',
        });
        const save = within(dialog).getByRole('button', {name: 'Buchung speichern'});

        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ 9100 · Waren');
        expect(within(dialog).queryByTestId('ea-web-confirmation')).not.toBeInTheDocument();
        // `isValid` wird von React Hook Form erst nach der ersten Validierung
        // gesetzt; der Speichern-Knopf folgt asynchron.
        await waitFor(() => expect(save).toBeEnabled());

        await user.click(save);
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            kind_type: 'Wareneinkäufe',
            category: 'Wareneinkäufe',
            e1a_code: '9100',
        }));
    });

    // Regression: sobald ein Brand seine Artenliste gespeichert hat, normalisiert
    // EaKindService::canonicalKz `e1a` auf den bare Code; `catalogName()` liefert
    // dann keinen Namen. Die Zeile darf keinen hängenden Trenner "→ 9190 · " zeigen.
    it('zeigt bei gespeicherter Artenliste ohne Namen nur die KZ, ohne hängenden Trenner', async () => {
        const user = userEvent.setup();
        const bareKzReference: EaReference = {
            ...reference,
            expense_kinds: [{type: 'Software', e1a: '9190', share_percent: 100}],
        };
        const dialog = renderEdit(baseEntry, bareKzReference);

        await user.selectOptions(within(dialog).getByLabelText('Kategorie'), 'Software');

        const details = within(dialog).getByTestId('ea-kind-details');
        expect(details).toHaveTextContent('→ 9190');
        // `toHaveTextContent` normalisiert Whitespace: die exakte Form schließt "· " aus.
        expect(details).toHaveTextContent(/^→ 9190$/);
    });

    it('sendet bei Vermietung E1B 9460 statt 9040 (EUE-034)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaEntryEditDialog
            entry={{
                ...baseEntry, direction: 'income', kind_type: 'Vermietung Einnahmen',
                e1a_code: 'E1B 9460', category: 'Vermietung Einnahmen',
            }}
            onClose={() => {}}
        />);
        const dialog = screen.getByRole('dialog', {name: 'Einnahme bearbeiten'});

        expect(within(dialog).getByTestId('ea-kind-details')).toHaveTextContent('→ E1B 9460 · Mieteinnahmen');
        expect(within(dialog).queryByTestId('ea-web-confirmation')).not.toBeInTheDocument();

        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));
        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            e1a_code: 'E1B 9460',
            category: 'Vermietung Einnahmen',
        }));
    });
});

describe('EaEntryEditDialog · Dialog-Rahmen (#157)', () => {
    // #157: die Ecke und die Fußzeile boten zwei gleichwertig beschriftete
    // Verwerfen-Aktionen mit demselben `onClose`. Jetzt trägt nur die Fußzeile
    // eine Beschriftung; die Ecke ist ein reines Icon (Name für Screenreader).
    it('bietet genau eine beschriftete Verwerfen-Aktion und schließt oben über ein reines Icon (#157)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(<EaEntryEditDialog entry={baseEntry} onClose={onClose}/>);

        const dialog = screen.getByTestId('ea-entry-edit-dialog');
        const dismissals = within(dialog).getAllByRole('button', {name: /^(?:Abbrechen|Schließen)$/});
        expect(dismissals).toHaveLength(2);
        expect(dismissals
            .filter((button) => button.textContent?.trim() !== '✕')
            .map((button) => button.textContent?.trim()))
            .toEqual(['Abbrechen']);

        await user.click(within(dialog).getByRole('button', {name: 'Abbrechen'}));
        expect(onClose).toHaveBeenCalledTimes(1);
        await user.click(within(dialog).getByRole('button', {name: 'Schließen'}));
        expect(onClose).toHaveBeenCalledTimes(2);
    });
});

/** #172: the own receipt number is a separate, optional field. */
describe('EaEntryEditDialog · eigene Belegnummer (#172)', () => {
    it('zeigt die gespeicherte eigene Nummer und speichert sie getrennt von der Belegnummer', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, own_receipt_no: 'PAP-77'});

        const own = within(dialog).getByLabelText('Eigene Belegnummer');
        expect(own).toHaveValue('PAP-77');
        expect(within(dialog).getByLabelText('Belegnummer')).toHaveValue('R-7');

        await user.clear(own);
        await user.type(own, 'PAP-88');
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            receipt_no: 'R-7',
            own_receipt_no: 'PAP-88',
        }));
    });

    it('schickt ein leeres Feld als null und lässt die Belegnummer unverändert', async () => {
        const user = userEvent.setup();
        const dialog = renderEdit({...baseEntry, own_receipt_no: 'PAP-77'});

        await user.clear(within(dialog).getByLabelText('Eigene Belegnummer'));
        await user.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(updateEaEntry).toHaveBeenCalledWith(5, expect.objectContaining({
            receipt_no: 'R-7',
            own_receipt_no: null,
        }));
    });
});
