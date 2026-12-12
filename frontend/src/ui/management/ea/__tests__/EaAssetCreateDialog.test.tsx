import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import {
    attachEaAssetDocument,
    createEaAsset,
    fetchEaComparison,
    uploadEaDocument,
    useEaKinds,
    type EaAssetComparison,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import EaAssetCreateDialog, { type EaAssetCreateDialogProps } from '../EaAssetCreateDialog';

// The dialog reports an intake-attachment failure through a toast; the plain
// render helper does not mount a UI provider, so supply the same context the
// enclosing panel mocks (see EaAssetsPanel.test.tsx).
vi.mock('../../../components/UIContext', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../components/UIContext')>();
    return {
        ...actual,
        useUI: () => ({
            confirm: vi.fn(),
            showToast: vi.fn(),
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        }),
    };
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        createEaAsset: vi.fn(),
        uploadEaDocument: vi.fn(),
        attachEaAssetDocument: vi.fn(),
        fetchEaComparison: vi.fn(),
        useEaKinds: vi.fn(),
    };
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

/** #210: bewusst unsortiert, damit die Sortierung der Auswahl geprüft werden kann. */
const afaCatalogueKinds = [
    {type: 'Andere Anlagegüter', e1a: '9130', default_life_years: null},
    {type: 'Laptop', e1a: '9130 - Andere Anlagegüter', default_life_years: null},
    {type: 'Firmenwebsite', e1a: '9134', default_life_years: null},
    {type: 'Geringwertige Wirtschaftsgüter', e1a: '9500', default_life_years: null},
    {type: 'Wareneinkäufe', e1a: '9100', default_life_years: null},
    {type: 'Vermietung Ausgaben', e1a: 'E1B 9530 - Sonstige Kosten Vermietung', default_life_years: null},
];

/** Die Art-Liste des Brands; nur Ausgaben-Arten tragen eine Vorgabe-Nutzungsdauer. */
const expenseKinds = (rows: Array<{type: string; e1a: string; default_life_years: number | null}>) => {
    vi.mocked(useEaKinds).mockReturnValue(swrResult<ReturnType<typeof useEaKinds>>({
        expense: rows.map((row) => ({...row, share_percent: null})),
        income: [],
    }));
};

const comparison: EaAssetComparison = {
    linear: [
        {year: 2026, method: 'linear', depreciation_cents: 200000, book_value_cents: 1800000},
        {year: 2035, method: 'linear', depreciation_cents: 200000, book_value_cents: 0},
    ],
    degressive: [
        {year: 2026, method: 'degressive', depreciation_cents: 600000, book_value_cents: 1400000},
    ],
    first_year: {
        linear_cents: 200000,
        degressive_cents: 600000,
        linear_business_cents: 200000,
        degressive_business_cents: 600000,
    },
    suggested_category: {type: 'Laptop', e1a: '9130 - Andere Anlagegüter', share_percent: null},
    switch_recommended_year: 3,
    switch_advantage_cents: 12000,
};

function renderDialog(props: Partial<EaAssetCreateDialogProps> = {}) {
    return renderWithProviders(
        <SWRConfig value={{provider: () => new Map(), dedupingInterval: 0}}>
            <EaAssetCreateDialog
                year={2026}
                scope="business"
                onClose={vi.fn()}
                onCreated={vi.fn()}
                {...props}
            />
        </SWRConfig>,
    );
}

async function fillIdentity(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText('Bezeichnung'), 'Laptop');
    await user.type(screen.getByLabelText('Rechnungsnummer des Lieferanten'), 'R-1');
    await user.type(screen.getByLabelText('Lieferant'), 'Händler');
}

describe('EaAssetCreateDialog (D-95, #82, #85, #90)', () => {
    beforeEach(() => {
        vi.mocked(createEaAsset).mockReset();
        vi.mocked(uploadEaDocument).mockReset();
        vi.mocked(attachEaAssetDocument).mockReset();
        vi.mocked(fetchEaComparison).mockReset();
        vi.mocked(useEaKinds).mockReset();
        // Ohne Art-Vorgabe bleibt die Nutzungsdauer beim Standardwert 10.
        expenseKinds(afaCatalogueKinds);
        vi.mocked(createEaAsset).mockResolvedValue({asset: {id: 1} as never});
        vi.mocked(fetchEaComparison).mockResolvedValue(comparison);
    });

    // #211: der Nutzer tippt keine interne Belegnummer; der Server vergibt sie.
    it('zeigt den Vergabehinweis und sendet keine invoice_no (#211)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByTestId('ea-asset-number-hint'))
            .toHaveTextContent('Die Belegnummer wird mit der Abschlussvorbereitung vergeben');
        expect(within(dialog).queryByLabelText('Belegnummer')).not.toBeInTheDocument();

        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledTimes(1));
        const payload = vi.mocked(createEaAsset).mock.calls[0][0];
        expect(payload).not.toHaveProperty('invoice_no');
        expect(payload.supplier_invoice_no).toBe('R-1');
    });

    it('hält die Icon-only-Schließen-Aktion oben rechts und bietet nur eine Verwerfen-Aktion (#157, #243, #468)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderDialog({onClose});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(dialog).toHaveAttribute('role', 'dialog');
        expect(dialog).toHaveAttribute('aria-modal', 'true');
        expect(within(dialog).getByRole('heading', {name: 'Anlagegut anlegen'})).toBeVisible();

        // #243/#468: wave-C-#234-Muster — der Kopf bricht nicht um, das ✕ ist
        // Icon-only sichtbar und die Aktion bleibt per aria-label „Schließen".
        const header = within(dialog).getByTestId('ea-asset-create-header');
        expect(header).not.toHaveClass('flex-wrap');
        const close = within(header).getByRole('button', {name: 'Schließen'});
        expect(close).toHaveClass('shrink-0');
        expect(close).toHaveAttribute('aria-label', 'Schließen');
        expect(within(close).queryByText('Schließen')).not.toBeInTheDocument();
        expect(close.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(within(close).queryByText('✕')).not.toBeInTheDocument();

        // Dieselbe Wirkung wie das frühere „Abbrechen": es gibt nur noch diese eine Aktion.
        expect(within(dialog).getAllByRole('button', {name: 'Schließen'})).toHaveLength(1);
        expect(within(dialog).queryByRole('button', {name: 'Abbrechen'})).not.toBeInTheDocument();

        await user.click(close);
        expect(onClose).toHaveBeenCalledTimes(1);

        await user.keyboard('{Escape}');
        expect(onClose).toHaveBeenCalledTimes(2);
    });

    // #221/#239: Escape und ✕ fragen, sobald das Formular geändert wurde.
    it('asks before Escape discards typed input (#239)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderWithProviders(
            <ModalConfirmContext.Provider value={{confirm}}>
                <EaAssetCreateDialog year={2026} scope="business" onClose={onClose} onCreated={vi.fn()}/>
            </ModalConfirmContext.Provider>,
        );

        await user.type(screen.getByLabelText('Bezeichnung'), 'Angefangenes Gut');
        await user.keyboard('{Escape}');

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Bezeichnung')).toHaveValue('Angefangenes Gut');

        confirm.mockResolvedValue(true);
        await user.click(screen.getByRole('button', {name: 'Schließen'}));
        await expect.poll(() => onClose.mock.calls.length).toBe(1);
    });

    // UX-A02 (#216): derselbe Hinweis wie im Bearbeiten-Dialog, aus einer
    // gemeinsamen Komponente — keine pauschale Sofortabschreibung beweglicher Güter.
    it('nennt bei beweglichen Gütern die echte GWG-Bedingung und keine pauschale Sofortabschreibung (#216)', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByText('Die Abschreibung richtet sich nach der Nutzungsdauer; eine sofortige Abschreibung als geringwertiges Wirtschaftsgut ist nur möglich, wenn die Anschaffungskosten unter der festgelegten Grenze liegen und das Gut im betrachteten Jahr angeschafft wurde – Privatanlagen (Nutzungseinlagen) sind ausgeschlossen.')).toBeVisible();
        expect(within(dialog).queryByText('Bewegliche Güter werden über die Nutzungsdauer abgeschrieben, als geringwertige Wirtschaftsgüter sofort.')).not.toBeInTheDocument();
    });

    it('übernimmt die Stammdaten eines Entwurfs aus dem anderen Verzeichnis', () => {
        renderDialog({
            scope: 'nutzungseinlage',
            prefill: {
                name: 'Canon 16mm',
                supplier_invoice_no: 'R-77',
                supplier: 'Händler',
                purchase_date: '2022-03-09',
                cost_cents: 149560,
                useful_life_years: 7,
                business_share: 30,
                category: 'Kamera',
            },
        });

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Canon 16mm');
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).toHaveValue('R-77');
        expect(within(dialog).getByLabelText('Lieferant')).toHaveValue('Händler');
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toHaveValue('2022-03-09');
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toHaveValue('1.495,60');
        expect(within(dialog).getByLabelText('Nutzungsdauer (Jahre)')).toHaveValue(7);
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(30);
        expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Kamera');
    });

    // #158: Die Vorbelegung nutzt das deutsche Dezimalkomma (wie die gerenderte
    // Geldspalte); derselbe Text muss beim Anlegen wieder exakt die ganzen Cent
    // ergeben, aus denen er entstanden ist (299,12 € ↔ 29912 Cent).
    it('belegt Anschaffungskosten mit deutschem Dezimalkomma vor und liest sie ganzzahlig zurück (#158)', async () => {
        const user = userEvent.setup();
        renderDialog({prefill: {cost_cents: 29912}});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const cost = within(dialog).getByLabelText('Anschaffungskosten (€)');
        expect(cost).toHaveValue('299,12');

        // Auch ein frisch getippter Komma-Betrag ergibt dieselben ganzen Cent.
        await user.clear(cost);
        await user.type(cost, '299,12');
        expect(cost).toHaveValue('299,12');

        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            cost_cents: 29912,
        })));
    });

    it('legt ein rein privates Gut mit 0 % linear an (#82)', async () => {
        const user = userEvent.setup();
        const onCreated = vi.fn();
        renderDialog({scope: 'nutzungseinlage', onCreated});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveAttribute('min', '0');
        expect(share).toHaveAttribute('step', '5');
        expect(share).toHaveValue(0);
        // #394/M4: at 0 % the intro must not promise an automatic Beleg.
        expect(within(dialog).getByText(/Rein privat – keine Buchung/)).toBeVisible();
        expect(within(dialog).queryByText(/erzeugt das System automatisch im Hintergrund/)).not.toBeInTheDocument();
        // Nutzungseinlagen: kein degressiver Weg.
        expect(within(dialog).queryByRole('button', {name: 'Degressiv anlegen'})).not.toBeInTheDocument();
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();

        await fillIdentity(user);
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            name: 'Laptop',
            method: 'linear',
            degressive_rate: null,
            business_share: 0,
            is_nutzungseinlage: true,
            purchase_date: '2026-01-01',
            is_used: false,
        })));
        expect(onCreated).toHaveBeenCalled();
    });

    // AN-13 + AN-12: die mitgebrachte Intake-Datei ist im Dialog sichtbar
    // (Zuordnung erst nach dem Anlegen), und die NE-Projektion steht
    // linear-only im Create-Dialog.
    it('zeigt Intake-Datei-Chip und lineare Projektion im NE-Create (AN-12, AN-13)', async () => {
        const user = userEvent.setup();
        renderDialog({
            scope: 'nutzungseinlage',
            intakeFile: new File(['%PDF-1.4'], 'kamera-rechnung.pdf', {type: 'application/pdf'}),
        });

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByTestId('ea-asset-create-intake-file')).toBeVisible();
        expect(within(dialog).getByTestId('ea-asset-create-intake-file'))
            .toHaveTextContent('kamera-rechnung.pdf wird nach dem Anlegen zugeordnet');

        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '30');

        const projection = await within(dialog).findByTestId('ea-depreciation-projection');
        const table = await within(projection).findByRole('table');
        const headers = within(table).getAllByRole('columnheader').map((header) => header.textContent);
        expect(headers).toContain('Linear');
        expect(headers).not.toContain('Degressiv');
    });

    // #468: Tippen in der Bezeichnung darf die (name-lose) Vorschau nicht pro
    // Tastenschlag neu anfragen und den Abschreibungsverlauf nicht verschwinden
    // lassen — nur die Kategorie-Vorschlag folgt weiterhin dem Namen.
    it('löst beim Tippen in die Bezeichnung keinen Vorschau-Request aus und hält die Tabelle sichtbar (#468)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await within(dialog).findByTestId('ea-depreciation-scroll');
        const namelessCallsBefore = vi.mocked(fetchEaComparison).mock.calls
            .filter(([params]) => !params.name).length;
        expect(namelessCallsBefore).toBeGreaterThan(0);

        const name = within(dialog).getByLabelText('Bezeichnung');
        await user.type(name, 'Laptop');
        expect(name).toHaveValue('Laptop');

        // Die Kategorie-Vorschlag folgt dem getippten Namen weiterhin …
        await waitFor(() => expect(
            vi.mocked(fetchEaComparison).mock.calls.some(([params]) => params.name === 'Laptop'),
        ).toBe(true));
        // … aber die name-lose Vorschau wurde beim Tippen nicht neu angefragt.
        expect(vi.mocked(fetchEaComparison).mock.calls
            .filter(([params]) => !params.name).length).toBe(namelessCallsBefore);
        expect(within(dialog).getByTestId('ea-depreciation-scroll')).toBeVisible();
    });

    it('akzeptiert im privaten Verzeichnis ein beliebiges Anschaffungsdatum (#85)', async () => {
        const user = userEvent.setup();
        renderDialog({scope: 'nutzungseinlage'});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const date = within(dialog).getByLabelText('Anschaffungsdatum');
        fireEvent.change(date, {target: {value: '1998-05-17'}});
        expect(date).toHaveValue('1998-05-17');

        await fillIdentity(user);
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            purchase_date: '1998-05-17',
        })));
        expect(fetchEaComparison).toHaveBeenLastCalledWith(expect.objectContaining({
            acquisition_month: 5,
        }));
    });

    it('legt ein betriebliches Gut linear mit dem vollständigen Payload an', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        // #121: the catalogue suggestion is the prefilled AfA category.
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith({
            name: 'Laptop',
            supplier_invoice_no: 'R-1',
            supplier: 'Händler',
            purchase_date: '2026-01-01',
            cost_cents: 200000,
            useful_life_years: 10,
            asset_kind: 'movable',
            building_rate_per_10000: null,
            business_share: 100,
            method: 'linear',
            degressive_rate: null,
            category: 'Laptop',
            is_nutzungseinlage: false,
            is_used: false,
        }));
    });

    it('übernimmt die Vorgabe-Nutzungsdauer der gewählten AfA-Kategorie', async () => {
        const user = userEvent.setup();
        expenseKinds([{type: 'Laptop', e1a: '9130', default_life_years: 3}]);
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const life = within(dialog).getByLabelText('Nutzungsdauer (Jahre)');
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        // Die Vorgabe der Kategorie ersetzt den Standardwert 10.
        await waitFor(() => expect(life).toHaveValue(3));

        await fillIdentity(user);
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            category: 'Laptop',
            useful_life_years: 3,
        })));
    });

    it('lässt eine manuell gepflegte Nutzungsdauer gegenüber der Kategorie-Vorgabe stehen', async () => {
        const user = userEvent.setup();
        expenseKinds([{type: 'Laptop', e1a: '9130', default_life_years: 3}]);
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const life = within(dialog).getByLabelText('Nutzungsdauer (Jahre)');
        await user.clear(life);
        await user.type(life, '7');
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        expect(life).toHaveValue(7);

        await fillIdentity(user);
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            useful_life_years: 7,
        })));
    });

    it('behält eine Nutzungsdauer aus dem übernommenen Entwurf', () => {
        expenseKinds([
            {type: 'Kamera', e1a: '9130', default_life_years: 3},
            {type: 'Laptop', e1a: '9130', default_life_years: 4},
        ]);
        renderDialog({prefill: {category: 'Kamera', useful_life_years: 12}});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Kamera');
        expect(within(dialog).getByLabelText('Nutzungsdauer (Jahre)')).toHaveValue(12);
    });

    it('bietet den degressiven Satz als Pflichtfeld von 1 % bis 30 % an (DEG-002, #90)', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const rate = within(dialog).getByLabelText('Degressiver Satz (%)');
        expect(rate).toHaveAttribute('type', 'number');
        expect(rate).toHaveAttribute('min', '1');
        expect(rate).toHaveAttribute('max', '30');
        expect(rate).toHaveAttribute('step', '1');
        expect(rate).toBeRequired();
        expect(rate).toHaveValue(30);
    });

    it('legt degressiv mit dem eingegebenen Satz in Basispunkten an (#90)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        const rate = within(dialog).getByLabelText('Degressiver Satz (%)');
        await user.clear(rate);
        await user.type(rate, '12');

        // Die Projektion zieht live mit dem gewählten Satz mit (100 … 3000).
        await waitFor(() => expect(fetchEaComparison).toHaveBeenLastCalledWith(expect.objectContaining({
            degressive_rate: 1200,
        })));

        await user.click(within(dialog).getByRole('button', {name: 'Degressiv anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            method: 'degressive',
            degressive_rate: 1200,
        })));
    });

    it('lehnt einen degressiven Satz außerhalb von 1 bis 30 ab', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        const rate = within(dialog).getByLabelText('Degressiver Satz (%)');
        await user.clear(rate);
        await user.type(rate, '31');
        await user.tab();

        expect(within(dialog).getByText('Degressiven Satz zwischen 1 und 30 Prozent angeben')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Degressiv anlegen'})).toBeDisabled();
        expect(createEaAsset).not.toHaveBeenCalled();
    });

    it('bietet degressiv nur für Neuware an (D-93)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).getByRole('button', {name: 'Degressiv anlegen'})).toBeVisible();

        await user.click(within(dialog).getByLabelText('Gebraucht gekauft'));

        expect(within(dialog).queryByRole('button', {name: 'Degressiv anlegen'})).not.toBeInTheDocument();
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
        expect(within(dialog).getByText(/Gebrauchte Güter werden linear abgeschrieben/)).toBeVisible();
    });

    it('übergibt einen unzulässigen Anteil mit allen Eingaben an das andere Verzeichnis', async () => {
        const user = userEvent.setup();
        const onSwitchScope = vi.fn();
        renderDialog({onSwitchScope});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '10');

        expect(within(dialog).getByTestId('ea-scope-hint')).toHaveTextContent(/Nutzungseinlagen/);
        // AN-17: unter 50 % gehört in die Nutzungseinlagen; genau 50 % passt beiden.
        expect(within(dialog).getByTestId('ea-scope-hint')).toHaveTextContent(/unter 50 %/);
        expect(within(dialog).getByTestId('ea-scope-hint')).not.toHaveTextContent(/höchstens 50 %/);
        await user.clear(share);
        await user.type(share, '50');
        expect(within(dialog).queryByTestId('ea-scope-hint')).not.toBeInTheDocument();

        await user.clear(share);
        await user.type(share, '10');
        await user.click(within(dialog).getByTestId('ea-switch-scope'));

        expect(onSwitchScope).toHaveBeenCalledWith('nutzungseinlage', expect.objectContaining({
            business_share: 10,
            cost_cents: 200000,
            useful_life_years: 10,
            method: 'linear',
            is_nutzungseinlage: false,
        }), undefined);
    });

    // #391/Q8: die Intake-Datei folgt dem Entwurf in das andere Verzeichnis —
    // ein Verzeichniswechsel verwirft den abgelegten Beleg nie.
    it('reicht die Intake-Datei beim Verzeichniswechsel mit dem Entwurf weiter', async () => {
        const user = userEvent.setup();
        const onSwitchScope = vi.fn();
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        renderDialog({onSwitchScope, intakeFile: file});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '10');
        await user.click(within(dialog).getByTestId('ea-switch-scope'));

        expect(onSwitchScope).toHaveBeenCalledTimes(1);
        expect(onSwitchScope.mock.calls[0][0]).toBe('nutzungseinlage');
        expect(onSwitchScope.mock.calls[0][2]).toBe(file);
        // Der Wechsel allein schreibt nichts: weder Gut noch Upload.
        expect(createEaAsset).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
    });

    it('verlangt die Pflichtfelder vor dem Anlegen', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const submit = within(dialog).getByRole('button', {name: 'Linear anlegen'});

        expect(submit).toBeDisabled();
        await fillIdentity(user);
        await waitFor(() => expect(submit).toBeEnabled());
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveAttribute('required');
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).not.toBeRequired();
        expect(within(dialog).getByLabelText('Lieferant')).toHaveAttribute('required');
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toHaveAttribute('required');
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toHaveAttribute('required');
    });

    it('zeigt beim Öffnen noch keinen Pflichtfeldfehler (#99)', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(within(dialog).queryByText('Bitte eine Bezeichnung angeben')).not.toBeInTheDocument();
        expect(within(dialog).queryByText('Bitte den Lieferanten angeben')).not.toBeInTheDocument();
    });

    it('zeigt den Pflichtfeldfehler nach Berühren und Verlassen des Feldes (#99)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const name = within(dialog).getByLabelText('Bezeichnung');
        await user.click(name);
        await user.type(name, 'X');
        await user.clear(name);
        await user.tab();

        expect(await within(dialog).findByText('Bitte eine Bezeichnung angeben')).toBeVisible();
        // `isValid` bleibt das Disable-Kriterium.
        expect(within(dialog).getByRole('button', {name: 'Linear anlegen'})).toBeDisabled();
    });

    it('zeigt die Pflichtfelder bei einem leeren Submit-Versuch (#99)', async () => {
        renderDialog();

        expect(screen.queryByText('Bitte eine Bezeichnung angeben')).not.toBeInTheDocument();
        fireEvent.submit(screen.getByTestId('ea-asset-create-form'));

        expect(await screen.findByText('Bitte eine Bezeichnung angeben')).toBeVisible();
        expect(screen.getByText('Bitte den Lieferanten angeben')).toBeVisible();
        expect(createEaAsset).not.toHaveBeenCalled();
        // AN-23: der Feldfehler ist per aria-invalid/describedby am Feld.
        const nameInput = screen.getByLabelText(/Bezeichnung/);
        expect(nameInput).toHaveAttribute('aria-invalid', 'true');
        expect(nameInput).toHaveAttribute('aria-describedby', 'ea-asset-create-name-error');
        expect(document.getElementById('ea-asset-create-name-error')).toHaveTextContent('Bitte eine Bezeichnung angeben');
    });

    it('verlangt die AfA-Kategorie interaktiv und blockiert ohne sie (#121)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const category = within(dialog).getByLabelText(/AfA-Kategorie/);
        expect(category).toBeRequired();
        // The catalogue suggestion is the prefilled value.
        await waitFor(() => expect(category).toHaveValue('Laptop'));

        await fillIdentity(user);
        const submit = within(dialog).getByRole('button', {name: 'Linear anlegen'});
        await waitFor(() => expect(submit).toBeEnabled());

        await user.selectOptions(category, '');
        await user.tab();

        expect(await within(dialog).findByText('Bitte die AfA-Kategorie angeben')).toBeVisible();
        expect(submit).toBeDisabled();
        expect(createEaAsset).not.toHaveBeenCalled();
    });

    // #210: Der Katalog ersetzt das Freitextfeld; nur AfA-Arten sind wählbar.
    it('bietet die AfA-Kategorie als sortierte Katalog-Auswahl ohne Freitext (#210)', () => {
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const select = within(dialog).getByTestId('ea-asset-category');
        expect(select.tagName).toBe('SELECT');
        expect(select).toBeRequired();
        expect(within(dialog).queryByRole('textbox', {name: /AfA-Kategorie/})).not.toBeInTheDocument();

        const labels = within(select).getAllByRole('option').map((option) => option.textContent ?? '');
        expect(labels[0]).toBe('—');
        const categories = labels.slice(1);
        expect(categories).toEqual([...categories].sort((a, b) => a.localeCompare(b, 'de')));
        expect(categories).toContain('Firmenwebsite');
        expect(categories).not.toContain('Wareneinkäufe');
        expect(categories).not.toContain('Vermietung Ausgaben');
    });

    it('wählt den Katalogvorschlag vor und zeigt den Hinweis nur bis zur eigenen Auswahl (#210)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        const select = within(dialog).getByTestId('ea-asset-category');
        await waitFor(() => expect(select).toHaveValue('Laptop'));
        expect(within(dialog).getByTestId('ea-category-suggestion'))
            .toHaveTextContent('Vorschlag aus dem Katalog');

        await user.selectOptions(select, 'Firmenwebsite');
        expect(select).toHaveValue('Firmenwebsite');
        expect(within(dialog).queryByTestId('ea-category-suggestion')).not.toBeInTheDocument();
    });

    it('lehnt ein Anschaffungsdatum in der Zukunft interaktiv ab (#121)', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        const date = within(dialog).getByLabelText('Anschaffungsdatum');
        // ISO-Kalendertag in lokaler Zeit, einen Tag nach heute.
        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const future = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
        expect(date).toHaveAttribute('max', expect.any(String));

        await fillIdentity(user);
        fireEvent.change(date, {target: {value: future}});
        fireEvent.blur(date);

        expect(await within(dialog).findByText('Das Anschaffungsdatum darf nicht in der Zukunft liegen')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Linear anlegen'})).toBeDisabled();
        expect(createEaAsset).not.toHaveBeenCalled();
    });

    // #240: die reine Formprüfung ließ 2026-02-31 durch. Der Kalendertag wird
    // jetzt geprüft; der Entwurf kommt aus dem Prefill, weil ein
    // `<input type="date">` einen unmöglichen Tag selbst schon verwirft.
    const completePrefill = (purchaseDate: string) => ({
        name: 'Kamera',
        supplier_invoice_no: 'RE-240',
        supplier: 'Lieferant',
        purchase_date: purchaseDate,
        cost_cents: 100000,
        useful_life_years: 3,
        business_share: 100,
        category: 'Kamera',
        method: 'linear' as const,
    });

    it.each(['2026-02-31', '2026-04-31', '2026-00-00'])(
        'lehnt das unmögliche Anschaffungsdatum %s ab (#240)',
        async (purchaseDate) => {
            const user = userEvent.setup();
            renderDialog({prefill: completePrefill(purchaseDate)});

            const dialog = screen.getByTestId('ea-asset-create-dialog');
            // Ein Tippen im Formular stößt die Validierung des gesamten
            // Entwurfs an; das Datum selbst kommt aus dem Prefill-Entwurf.
            await user.type(within(dialog).getByLabelText('Bezeichnung'), 'x');

            expect(within(dialog).getByRole('button', {name: 'Linear anlegen'})).toBeDisabled();
            expect(createEaAsset).not.toHaveBeenCalled();
        },
    );

    it('accepts a real calendar date from the prefill (#240)', async () => {
        const user = userEvent.setup();
        renderDialog({prefill: completePrefill('2026-02-28')});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'x');

        expect(within(dialog).getByRole('button', {name: 'Linear anlegen'})).toBeEnabled();
    });

    // D-128 (#151): Grund und Boden ist ein ausdrücklicher Sonderfall — keine
    // Nutzungsdauer, keine AfA-Kategorie, keine Projektion und kein Plan.
    it('legt Grund und Boden ohne Nutzungsdauer und ohne AfA-Kategorie an', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await user.selectOptions(within(dialog).getByLabelText('Wirtschaftsgutart'), 'land');

        expect(within(dialog).queryByLabelText('Nutzungsdauer (Jahre)')).not.toBeInTheDocument();
        expect(within(dialog).queryByLabelText(/AfA-Kategorie/)).not.toBeInTheDocument();
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
        expect(within(dialog).queryByTestId('ea-depreciation-projection')).not.toBeInTheDocument();
        expect(within(dialog).getByText(/Grund und Boden wird nicht abgeschrieben/)).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Anlegen'})).toBeDisabled();

        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByRole('button', {name: 'Anlegen'})).toBeEnabled());
        await user.click(within(dialog).getByRole('button', {name: 'Anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            asset_kind: 'land',
            useful_life_years: null,
            building_rate_per_10000: null,
            category: null,
            method: 'linear',
            degressive_rate: null,
        })));
    });

    // D-128 (#151): Gebäude werden linear mit 2,5 % oder 1,5 % pro Jahr
    // abgeschrieben; der Satz ist der maßgebliche Payload-Wert.
    it('bietet Gebäuden 2,5 % oder 1,5 % pro Jahr und sendet den gewählten Satz', async () => {
        const user = userEvent.setup();
        renderDialog();

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await user.selectOptions(within(dialog).getByLabelText('Wirtschaftsgutart'), 'building');

        const rate = within(dialog).getByLabelText('AfA-Satz pro Jahr');
        expect(rate).toHaveValue('250');
        expect(within(dialog).getByRole('option', {name: '2,5 % pro Jahr'})).toBeInTheDocument();
        expect(within(dialog).getByRole('option', {name: '1,5 % pro Jahr'})).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', {name: 'Degressiv anlegen'})).not.toBeInTheDocument();

        await fillIdentity(user);
        // M1: die Vorschlagsabfrage bleibt für Gebäude aktiv — nur die
        // Projektionsanzeige entfällt. Die AfA-Kategorie kommt also weiterhin
        // aus dem Katalog und wird vorbelegt.
        const category = within(dialog).getByLabelText(/AfA-Kategorie/);
        await waitFor(() => expect(category).toHaveValue('Laptop'));
        expect(within(dialog).getByText(/9130 - Andere Anlagegüter/)).toBeInTheDocument();
        await user.selectOptions(rate, '150');
        await waitFor(() => expect(within(dialog).getByRole('button', {name: 'Linear anlegen'})).toBeEnabled());
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledWith(expect.objectContaining({
            asset_kind: 'building',
            building_rate_per_10000: 150,
            method: 'linear',
        })));
    });

    // D-131/#289: genau 50 % ist die einzige freie Wahl. Das Formular sendet
    // den Scope des aktiven Tabs und bietet keinen Scope-Schalter an.
    it.each(['business', 'nutzungseinlage'] as const)(
        'sendet bei 50 % den Scope des Tabs %s',
        async (scope) => {
            const user = userEvent.setup();
            renderDialog({scope});

            const dialog = screen.getByTestId('ea-asset-create-dialog');
            await fillIdentity(user);
            const share = within(dialog).getByLabelText('Betriebsanteil (%)');
            await user.clear(share);
            await user.type(share, '50');
            await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));

            const button = within(dialog).getByRole('button', {name: 'Linear anlegen'});
            await waitFor(() => expect(button).toBeEnabled());
            await user.click(button);

            await waitFor(() => expect(createEaAsset).toHaveBeenCalledTimes(1));
            expect(vi.mocked(createEaAsset).mock.calls[0][0]).toMatchObject({
                business_share: 50,
                scope,
            });
            expect(within(dialog).queryByLabelText('Verzeichnis')).not.toBeInTheDocument();
            // D-93/D-130: degressiv bleibt bei genau 50 % verboten.
            expect(within(dialog).queryByRole('button', {name: 'Degressiv anlegen'})).not.toBeInTheDocument();
        },
    );

    it('sendet bei anderen Anteilen keinen Scope', async () => {
        const user = userEvent.setup();
        renderDialog({scope: 'business'});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledTimes(1));
        expect(vi.mocked(createEaAsset).mock.calls[0][0]).not.toHaveProperty('scope');
    });

    // #304/#391: erst nach dem einen ausdrücklichen Speichern, dann EIN Upload
    // mit asset_id (Server ordnet zu, receipt_no bleibt null) — nie eine
    // clientseitige Nummer, nie ein separates Attach.
    it('lädt die Intake-Datei erst nach dem Speichern mit asset_id hoch — ohne receipt_no und ohne Attach', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaAsset).mockResolvedValue({asset: {id: 77, invoice_no: null}} as never);
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 123}, attached: true} as never);
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        const order: string[] = [];
        const onIntakeConsumed = vi.fn(() => order.push('consumed'));
        const onCreated = vi.fn(() => order.push('created'));
        renderDialog({intakeFile: file, onIntakeConsumed, onCreated});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        expect(createEaAsset).not.toHaveBeenCalled();

        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        expect(createEaAsset).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file, year: 2026, month: 1, asset_id: 77,
        });
        expect(vi.mocked(uploadEaDocument).mock.calls[0][0]).not.toHaveProperty('receipt_no');
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        expect(onCreated).toHaveBeenCalledWith(null, expect.any(Number));
        expect(onIntakeConsumed).toHaveBeenCalledTimes(1);
        expect(order).toEqual(['consumed', 'created']);
    });

    it('meldet einen Belegfehler sichtbar und sagt, dass das Gut angelegt wurde', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaAsset).mockResolvedValue({asset: {id: 77, invoice_no: 'ANG-2026-7'}} as never);
        vi.mocked(uploadEaDocument).mockRejectedValue(new Error('Upload fehlgeschlagen'));
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        const onIntakeConsumed = vi.fn();
        const onCreated = vi.fn();
        renderDialog({intakeFile: file, onIntakeConsumed, onCreated});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        expect(await within(dialog).findByRole('alert'))
            .toHaveTextContent('Das Anlagegut wurde angelegt, aber die Datei konnte nicht als Beleg zugeordnet werden');
        expect(createEaAsset).toHaveBeenCalledTimes(1);
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        // #394/M8: das Ergebnis reist über onCreated mit, damit das Panel den
        // Fehler zeigen kann statt einer Erfolgsmeldung.
        expect(onCreated).toHaveBeenCalledTimes(1);
        expect(onCreated.mock.calls[0][0]).toContain('Das Anlagegut wurde angelegt, aber die Datei konnte nicht als Beleg zugeordnet werden');
        // Even a failed attachment consumes the file: it must never reappear
        // in the next, unrelated create dialog.
        expect(onIntakeConsumed).toHaveBeenCalledTimes(1);
    });

    // #384/#391 (Owner-Korrektur): ein neues Gut hat noch keine Nummer und
    // bekommt auch keine vom Client — der Upload läuft mit asset_id, der
    // Server speichert receipt_no null und ordnet zu; die Nummer folgt mit
    // der Abschlussvorbereitung.
    it('ordnet die Intake-Datei auch ohne Belegnummer per asset_id zu und erfindet keine Nummer', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaAsset).mockResolvedValue({asset: {id: 77, invoice_no: null}} as never);
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 123}, attached: true} as never);
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        const onIntakeConsumed = vi.fn();
        const onCreated = vi.fn();
        renderDialog({intakeFile: file, onIntakeConsumed, onCreated});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        expect(uploadEaDocument).toHaveBeenCalledWith({file, year: 2026, month: 1, asset_id: 77});
        expect(vi.mocked(uploadEaDocument).mock.calls[0][0]).not.toHaveProperty('receipt_no');
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
        expect(onCreated).toHaveBeenCalledWith(null, expect.any(Number));
        expect(onIntakeConsumed).toHaveBeenCalledTimes(1);
    });

    // #391/Q1: Jahr UND Monat des Beleg-Uploads folgen dem bestätigten
    // Kaufdatum — nicht dem Ansichtsjahr des Cockpits.
    it('lädt die Intake-Datei mit Jahr und Monat aus dem Kaufdatum hoch', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaAsset).mockResolvedValue({asset: {id: 77, invoice_no: null}} as never);
        vi.mocked(uploadEaDocument).mockResolvedValue({document: {id: 123}, attached: true} as never);
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        renderDialog({intakeFile: file, prefill: {purchase_date: '2025-03-14'}});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledTimes(1));
        expect(uploadEaDocument).toHaveBeenCalledWith({
            file, year: 2025, month: 3, asset_id: 77,
        });
    });

    // #391: Abbrechen im Anlage-Dialog ist ein reiner Abflug — kein Gut, kein
    // Upload, kein verwaister Beleg; die Datei bleibt nur in der Vorschau.
    it('schreibt beim Abbrechen weder Gut noch Beleg', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const onCreated = vi.fn();
        const file = new File(['%PDF-1.4'], 'beleg.pdf', {type: 'application/pdf'});
        renderDialog({intakeFile: file, onClose, onCreated});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await user.click(within(dialog).getByRole('button', {name: 'Schließen'}));

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onCreated).not.toHaveBeenCalled();
        expect(createEaAsset).not.toHaveBeenCalled();
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
    });

    it('verbraucht nichts ohne Intake-Datei – eine spätere manuelle Anlage bleibt ohne Datei', async () => {
        const user = userEvent.setup();
        const onIntakeConsumed = vi.fn();
        renderDialog({onIntakeConsumed});

        const dialog = screen.getByTestId('ea-asset-create-dialog');
        await fillIdentity(user);
        await waitFor(() => expect(within(dialog).getByLabelText(/AfA-Kategorie/)).toHaveValue('Laptop'));
        await user.click(within(dialog).getByRole('button', {name: 'Linear anlegen'}));

        await waitFor(() => expect(createEaAsset).toHaveBeenCalledTimes(1));
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(attachEaAssetDocument).not.toHaveBeenCalled();
        expect(onIntakeConsumed).not.toHaveBeenCalled();
    });
});
