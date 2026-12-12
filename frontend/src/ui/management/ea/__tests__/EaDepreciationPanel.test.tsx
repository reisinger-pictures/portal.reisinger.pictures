import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import { SWRConfig } from 'swr';
import { fetchEaComparison, type EaAssetComparison } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaDepreciationPanel, { type EaDepreciationPanelProps } from '../EaDepreciationPanel';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, fetchEaComparison: vi.fn()};
});

// `GET /ea/assets/compare` liefert die Nutzungsjahre relativ ab 1; das Panel
// bildet sie mit dem Anschaffungsjahr auf Kalenderjahre ab.
const comparison: EaAssetComparison = {
    linear: [
        {year: 1, method: 'linear', depreciation_cents: 200000, book_value_cents: 1800000},
        {year: 10, method: 'linear', depreciation_cents: 200000, book_value_cents: 0},
    ],
    degressive: [
        {year: 1, method: 'degressive', depreciation_cents: 600000, book_value_cents: 1400000},
        // Letztes Nutzungsjahr: der Rest wird bis auf den Erinnerungswert (1 ct)
        // abgeschrieben, damit die Degression sichtbar zu Ende läuft.
        {year: 10, method: 'degressive', depreciation_cents: 80706, book_value_cents: 1},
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

const draft = {
    name: 'Laptop',
    costCents: 200000,
    usefulLifeYears: 10,
    acquisitionMonth: 1,
    businessShare: 100,
    degressiveRateBasisPoints: 3000,
};

function renderPanel(props: Partial<EaDepreciationPanelProps> = {}) {
    return renderWithProviders(
        <SWRConfig value={{provider: () => new Map(), dedupingInterval: 0}}>
            <EaDepreciationPanel scope="business" isUsed={false} draft={draft} startYear={2026} {...props}/>
        </SWRConfig>,
    );
}

describe('EaDepreciationPanel (D-93, #90)', () => {
    beforeEach(() => {
        vi.mocked(fetchEaComparison).mockReset();
        vi.mocked(fetchEaComparison).mockResolvedValue(comparison);
    });

    it('zeigt den Abschreibungsverlauf je Folgejahr als informative Projektion (#90)', async () => {
        renderPanel();

        const projection = await screen.findByTestId('ea-depreciation-projection');
        const table = await within(projection).findByRole('table');

        expect(within(table).getAllByText(/2\.000,00/).length).toBeGreaterThan(0);
        expect(within(table).getByText(/6\.000,00/)).toBeVisible();
        expect(within(table).getByText('2026')).toBeVisible();

        const headers = within(table).getAllByRole('columnheader').map((header) => header.textContent);
        expect(headers).toEqual(expect.arrayContaining(['Jahr', 'Linear', 'Degressiv', 'Differenz', 'Rest degressiv', 'Restbuchwert linear']));

        // #100: Der Verlauf hat einen eigenen horizontalen Scroll-Container,
        // damit alle fünf Spalten auf schmalen Viewports erreichbar bleiben.
        const scroll = within(projection).getByTestId('ea-depreciation-scroll');
        expect(scroll).toHaveClass('overflow-x-auto');
        expect(scroll).not.toHaveAttribute('style');
        expect(table).toHaveClass('min-w-max');

        // Die fallende Basis macht „30 % vom Rest" sichtbar; das letzte Jahr
        // endet auf dem Erinnerungswert von einem Cent.
        expect(within(table).getByText('14.000,00 €')).toBeVisible();
        expect(within(table).getByText('0,01 € (Erinnerungswert)')).toBeVisible();
        expect(screen.getByText(/30 % des Restbuchwerts/)).toBeVisible();

        expect(fetchEaComparison).toHaveBeenCalledWith({
            cost_cents: 200000,
            useful_life_years: 10,
            // Der gewählte Satz des Entwurfs fließt in die Projektion.
            degressive_rate: 3000,
            acquisition_month: 1,
            name: 'Laptop',
            business_share: 100,
        });
        expect(screen.getByTestId('ea-projection-completed')).toHaveTextContent(/2035/);
    });

    it('ist eine reine Ansicht ohne Eingabefelder und ohne Rechen-Aktion', async () => {
        renderPanel();

        await screen.findByTestId('ea-depreciation-projection');

        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
        expect(screen.queryByRole('button')).not.toBeInTheDocument();
        expect(screen.queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
        expect(screen.queryByText(/30,00\s*%/)).not.toBeInTheDocument();
        expect(screen.getByText(/lineare Abschreibung über 10 Jahre/)).toBeVisible();
        expect(screen.getByText(/es wird nichts gebucht/)).toBeVisible();
    });

    it('zeigt degressive AfA nur für Neuware (D-93)', async () => {
        renderPanel({isUsed: true});

        const projection = await screen.findByTestId('ea-depreciation-projection');
        const table = await within(projection).findByRole('table');
        const headers = within(table).getAllByRole('columnheader').map((header) => header.textContent);

        expect(headers).not.toContain('Degressiv');
        expect(headers).not.toContain('Differenz');
        expect(screen.getByText(/Gebrauchte Güter werden linear abgeschrieben/)).toBeVisible();
        expect(screen.getByText(/lineare Abschreibung über 10 Jahre\./)).toBeVisible();
    });

    // AN-12: private Güter erhalten die Projektion linear-only — keine
    // degressiven Spalten, keine Buchung, aber eine Wirkungsvorschau.
    it('zeigt für private Güter den Verlauf nur linear und fragt die API ab (AN-12)', async () => {
        renderPanel({scope: 'nutzungseinlage', draft: {...draft, businessShare: 30}});

        const projection = await screen.findByTestId('ea-depreciation-projection');
        const table = await within(projection).findByRole('table');
        const headers = within(table).getAllByRole('columnheader').map((header) => header.textContent);
        expect(headers).toEqual(expect.arrayContaining(['Jahr', 'Linear', 'Restbuchwert linear']));
        expect(headers).not.toContain('Degressiv');
        expect(headers).not.toContain('Differenz');
        expect(screen.getByText(/lineare Abschreibung über 10 Jahre/)).toBeVisible();
        expect(screen.getByText(/es wird nichts gebucht/)).toBeVisible();
        expect(fetchEaComparison).toHaveBeenCalledWith(expect.objectContaining({business_share: 30}));
    });

    it('fragt nichts ab, solange die Anschaffungsdaten unvollständig sind', () => {
        renderPanel({draft: null});

        expect(screen.getByTestId('ea-depreciation-projection')).toBeInTheDocument();
        expect(fetchEaComparison).not.toHaveBeenCalled();
    });

    it('zeigt den tatsächlich gewählten degressiven Satz statt einer festen 30 %', async () => {
        renderPanel({draft: {...draft, degressiveRateBasisPoints: 2000}});

        const projection = await screen.findByTestId('ea-depreciation-projection');
        expect(within(projection).getByText(/20 % des Restbuchwerts/)).toBeVisible();
    });

    // #468: keepPreviousData hält die vorherige Tabelle sichtbar, während der
    // neue Schlüssel lädt — auch wenn dieser Fetch fehlschlägt; die Warnung
    // (role=status) erscheint trotzdem.
    it('behält die vorherige Projektion bei fehlschlagendem Schlüsselwechsel und zeigt die Warnung (#468)', async () => {
        const cache = new Map();
        const secondDraft = {...draft, costCents: 300000};
        vi.mocked(fetchEaComparison).mockReset();
        vi.mocked(fetchEaComparison).mockImplementation((payload) =>
            payload.cost_cents === secondDraft.costCents
                ? Promise.reject(new Error('compare unavailable'))
                : Promise.resolve(comparison));

        const config = {provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false};
        const {rerender} = renderWithProviders(
            <SWRConfig value={config}>
                <EaDepreciationPanel scope="business" isUsed={false} draft={draft} startYear={2026}/>
            </SWRConfig>,
        );

        const projection = await screen.findByTestId('ea-depreciation-projection');
        await within(projection).findByRole('table');
        expect(within(projection).getByText(/6\.000,00/)).toBeVisible();

        rerender(
            <SWRConfig value={config}>
                <EaDepreciationPanel scope="business" isUsed={false} draft={secondDraft} startYear={2026}/>
            </SWRConfig>,
        );

        const warning = await within(projection).findByRole('status');
        expect(warning).toHaveTextContent(/Der Abschreibungsverlauf ist derzeit nicht verfügbar/);
        expect(within(projection).getByRole('table')).toBeVisible();
        expect(within(projection).getByText(/6\.000,00/)).toBeVisible();
    });
});
