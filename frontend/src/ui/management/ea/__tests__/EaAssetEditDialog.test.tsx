import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mutate } from 'swr';
import { fetchEaComparison, updateEaAsset, useEaKinds, type EaAsset, type EaAssetComparison } from '../../../../logic/useEa';
import { eaProjectionKey } from '../../../../logic/eaAssetProjection';
import { renderWithProviders } from '../../../../test-setup';
import { expectNoRequiredFieldError } from './eaAssertions';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';
import EaAssetEditDialog from '../EaAssetEditDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, updateEaAsset: vi.fn(), fetchEaComparison: vi.fn(), useEaKinds: vi.fn()};
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

/** #210: bewusst unsortiert; `Wareneinkäufe` und E1B 9530 sind keine AfA-Arten. */
const afaCatalogueKinds = [
    {type: 'Andere Anlagegüter', e1a: '9130', default_life_years: null},
    {type: 'Laptop', e1a: '9130 - Anlagegüter', default_life_years: null},
    {type: 'Firmenwebsite', e1a: '9134', default_life_years: null},
    {type: 'Geringwertige Wirtschaftsgüter', e1a: '9500', default_life_years: null},
    {type: 'Wareneinkäufe', e1a: '9100', default_life_years: null},
    {type: 'Vermietung Ausgaben', e1a: 'E1B 9530 - Sonstige Kosten Vermietung', default_life_years: null},
];

const comparison: EaAssetComparison = {
    linear: [{year: 2026, method: 'linear', depreciation_cents: 200000, book_value_cents: 0}],
    degressive: [],
    first_year: {
        linear_cents: 200000,
        degressive_cents: 0,
        linear_business_cents: 200000,
        degressive_business_cents: 0,
    },
    suggested_category: {type: 'Kamera', e1a: '9130', share_percent: null},
    switch_recommended_year: null,
    switch_advantage_cents: 0,
};

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 4,
    name: 'Canon 16mm',
    invoice_no: 'R-77',
    supplier_invoice_no: 'L-4711',
    supplier: 'Händler',
    purchase_date: '2022-03-09',
    cost_cents: 149560,
    useful_life_years: 7,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    scope: 'business',
    category: 'Kamera',
    years: [],
    ...overrides,
});

const bookedPlanYear: EaAsset['years'][number] = {
    year: 2026,
    method: 'linear',
    depreciation_cents: 21366,
    book_value_cents: 128194,
    private_use_percent: 0,
    private_use_cents: 0,
    business_use_cents: 21366,
    status: 'booked',
    ea_entry_id: 9,
};

describe('EaAssetEditDialog (#84)', () => {
    beforeEach(() => {
        vi.mocked(updateEaAsset).mockReset();
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
        vi.mocked(fetchEaComparison).mockReset();
        vi.mocked(fetchEaComparison).mockResolvedValue(comparison);
        vi.mocked(useEaKinds).mockReset();
        vi.mocked(useEaKinds).mockReturnValue(swrResult<ReturnType<typeof useEaKinds>>({
            expense: afaCatalogueKinds.map((kind) => ({...kind, share_percent: null})),
            income: [],
        }));
    });

    it('ist mit den Stammdaten des Anlageguts vorbelegt', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Canon 16mm');
        expect(within(dialog).getByLabelText('Belegnummer')).toHaveValue('R-77');
        expect(within(dialog).getByLabelText('Belegnummer')).toHaveAttribute('readonly');
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).toHaveValue('L-4711');
        expect(within(dialog).getByLabelText('Lieferant')).toHaveValue('Händler');
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toHaveValue('2022-03-09');
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toHaveValue('1.495,60');
        expect(within(dialog).getByLabelText('Nutzungsdauer (Jahre)')).toHaveValue(7);
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(100);
        expect(within(dialog).getByLabelText('AfA-Kategorie')).toHaveValue('Kamera');
        expect(within(dialog).getByText('Abschreibung: 7 Jahre')).toBeVisible();
    });

    // #313: die Belegnummer sieht sichtbar und für Assistenztechnik eindeutig
    // nicht bearbeitbar aus, bleibt aber fokussierbar und kopierbar.
    it('markiert die Belegnummer sichtbar und semantisch als schreibgeschützt (#313)', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const belegnummer = within(dialog).getByTestId('ea-asset-belegnummer');
        expect(belegnummer).toHaveValue('R-77');
        expect(belegnummer).toHaveAttribute('readonly');
        expect(belegnummer).toHaveAttribute('aria-readonly', 'true');
        expect(belegnummer).toHaveClass('input', 'input-bordered', 'bg-base-200', 'text-base-content/60', 'cursor-not-allowed');
        expect(belegnummer).not.toBeDisabled();
    });

    // #211: die Belegnummer ist read-only und wird nicht zurückgesendet.
    it('sendet nur die Lieferanten-Rechnungsnummer, nie die Belegnummer (#211)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const number = within(dialog).getByLabelText('Rechnungsnummer des Lieferanten');
        await user.clear(number);
        await user.type(number, 'RE-2026-77');
        await waitFor(() => expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeEnabled());
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledTimes(1));
        const payload = vi.mocked(updateEaAsset).mock.calls[0][1];
        expect(payload).not.toHaveProperty('invoice_no');
        expect(payload.supplier_invoice_no).toBe('RE-2026-77');
    });

    // #239: Escape und ✕ verwerfen eine geänderte Stammdaten-Maske nicht still.
    it('fragt vor Escape, wenn das Formular geändert wurde (#239)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);
        renderWithProviders(
            <ModalConfirmContext.Provider value={{confirm}}>
                <EaAssetEditDialog asset={asset()} onClose={onClose} onSaved={vi.fn()}/>
            </ModalConfirmContext.Provider>,
        );

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        await user.clear(within(dialog).getByLabelText('Bezeichnung'));
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Canon 16mm II');
        await user.keyboard('{Escape}');

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Ungespeicherte Änderungen',
            confirmText: 'Verwerfen',
        }));
        expect(onClose).not.toHaveBeenCalled();
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Canon 16mm II');

        confirm.mockResolvedValue(true);
        await user.keyboard('{Escape}');
        await expect.poll(() => onClose.mock.calls.length).toBe(1);
    });

    // UX-A02 (#216): keine pauschale Sofortabschreibung für bewegliche Güter.
    it('nennt bei beweglichen Gütern die echte GWG-Bedingung und keine pauschale Sofortabschreibung (#216)', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByText('Die Abschreibung richtet sich nach der Nutzungsdauer; eine sofortige Abschreibung als geringwertiges Wirtschaftsgut ist nur möglich, wenn die Anschaffungskosten unter der festgelegten Grenze liegen und das Gut im betrachteten Jahr angeschafft wurde – Privatanlagen (Nutzungseinlagen) sind ausgeschlossen.')).toBeVisible();
        expect(within(dialog).queryByText('Bewegliche Güter werden über die Nutzungsdauer abgeschrieben, als geringwertige Wirtschaftsgüter sofort.')).not.toBeInTheDocument();
    });

    // #158: Die Vorbelegung nutzt das deutsche Dezimalkomma (wie die gerenderte
    // Geldspalte); derselbe Text muss beim Speichern wieder exakt die ganzen Cent
    // ergeben, aus denen er entstanden ist (299,12 € ↔ 29912 Cent).
    it('belegt Anschaffungskosten mit deutschem Dezimalkomma vor und schreibt sie ganzzahlig zurück (#158)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog asset={asset({cost_cents: 29912})} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const cost = within(dialog).getByLabelText('Anschaffungskosten (€)');
        expect(cost).toHaveValue('299,12');

        // Auch ein frisch getippter Komma-Betrag ergibt dieselben ganzen Cent.
        await user.clear(cost);
        await user.type(cost, '299,12');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            cost_cents: 29912,
        })));
    });

    // D-131/#289: genau 50 % darf in beiden Verzeichnissen liegen. Der
    // Bearbeiten-Pfad sendet den bestehenden Scope, sonst lehnt der Server
    // die Korrektur als Verzeichniswechsel ab.
    it('sendet bei genau 50 % den gespeicherten Verzeichniswert', async () => {
        const user = userEvent.setup();
        const onSaved = vi.fn();
        const onClose = vi.fn();
        const grenzGut = asset({business_share: 50, scope: 'business'});
        vi.mocked(updateEaAsset).mockResolvedValue({asset: grenzGut});
        renderWithProviders(<EaAssetEditDialog asset={grenzGut} onClose={onClose} onSaved={onSaved}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).queryByTestId('ea-edit-scope-hint')).not.toBeInTheDocument();
        await user.clear(within(dialog).getByLabelText('Bezeichnung'));
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Grenz-Gut');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            business_share: 50,
            scope: 'business',
            is_nutzungseinlage: false,
        })));
        expect(onSaved).toHaveBeenCalledWith(grenzGut);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('speichert die Korrektur und übernimmt den neuen Betriebsanteil (#84)', async () => {
        const user = userEvent.setup();
        const onSaved = vi.fn();
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={onSaved}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        await user.clear(within(dialog).getByLabelText('Bezeichnung'));
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'Canon 16mm korrigiert');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await user.clear(share);
        await user.type(share, '80');

        expect(within(dialog).queryByTestId('ea-edit-scope-hint')).not.toBeInTheDocument();
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            name: 'Canon 16mm korrigiert',
            business_share: 80,
            is_nutzungseinlage: false,
            purchase_date: '2022-03-09',
            method: 'linear',
            degressive_rate: null,
        })));
        expect(onSaved).toHaveBeenCalledWith(asset());
    });

    // #394/H3: a cross-band share is rejected in-dialog before any submit —
    // the hint names the truthful path (50 % first, then directory switch).
    it('lehnt einen Anteil außerhalb des Verzeichnis-Bands im Dialog ab (#394/H3)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        expect(share).toHaveAttribute('min', '50');
        expect(share).toHaveAttribute('max', '100');
        await user.clear(share);
        await user.type(share, '30');

        const hint = within(dialog).getByTestId('ea-edit-scope-hint');
        expect(hint).toHaveTextContent(/zuerst auf 50 %/);
        expect(hint).toHaveTextContent(/dann das Verzeichnis/);
        expect(hint).not.toHaveTextContent(/wechselt das Gut in das/);
        expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeDisabled();
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    // #394/M1: a group member's share field is disabled with the card hint.
    it('deaktiviert den Anteil für Gruppenmitglieder mit Gruppenhinweis (#394/M1)', () => {
        renderWithProviders(<EaAssetEditDialog
            asset={asset({ea_asset_group_id: 5, effective_business_share: 30, scope: 'nutzungseinlage', business_share: 100})}
            onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        // the hint sits inside the label, so query the field by its value.
        expect(within(dialog).getByDisplayValue('100')).toBeDisabled();
        expect(within(dialog).getByDisplayValue('100')).toHaveAttribute('id', 'ea-asset-edit-share');
        // AN-09: mit der effektiven Prozentzahl (D-89).
        expect(within(dialog).getByTestId('ea-edit-group-share-hint'))
            .toHaveTextContent('Anteil folgt der Anlagegruppe (30 %)');
    });

    // #438: ein gebuchtes Gut (auch ausgeschieden) lässt nur den Namen zu —
    // alle anderen Felder sind deaktiviert und der Submit sendet die
    // gespeicherten Werte unverändert zurück.
    it.each([
        ['gebuchtes', asset({years: [bookedPlanYear]})],
        ['ausgeschiedenes und gebuchtes', asset({status: 'disposed', disposed_on: '2026-06-30', years: [bookedPlanYear]})],
    ])('beschränkt ein %s Gut im Dialog auf den Namen (#438)', async (_label, bookedAsset) => {
        const user = userEvent.setup();
        vi.mocked(updateEaAsset).mockResolvedValue({asset: bookedAsset});
        renderWithProviders(<EaAssetEditDialog asset={bookedAsset} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const name = within(dialog).getByLabelText('Bezeichnung');
        expect(name).toBeEnabled();
        expect(within(dialog).getByLabelText('Wirtschaftsgutart')).toBeDisabled();
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).toBeDisabled();
        expect(within(dialog).getByLabelText('Lieferant')).toBeDisabled();
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toBeDisabled();
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toBeDisabled();
        expect(within(dialog).getByLabelText('Nutzungsdauer (Jahre)')).toBeDisabled();
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toBeDisabled();
        expect(within(dialog).getByLabelText('AfA-Kategorie')).toBeDisabled();
        // Sichtbarer Nur-Namen-Hinweis, von den deaktivierten Feldern referenziert.
        expect(within(dialog).getByTestId('ea-asset-edit-name-only-hint')).toBeVisible();
        expect(document.getElementById('ea-asset-edit-name-only-hint')).not.toBeNull();
        expect(within(dialog).getByLabelText('Lieferant'))
            .toHaveAttribute('aria-describedby', 'ea-asset-edit-name-only-hint');

        await user.clear(name);
        await user.type(name, 'Canon 16mm umbenannt');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            name: 'Canon 16mm umbenannt',
            supplier_invoice_no: 'L-4711',
            supplier: 'Händler',
            purchase_date: '2022-03-09',
            cost_cents: 149560,
            useful_life_years: 7,
            business_share: 100,
            category: 'Kamera',
            method: 'linear',
            degressive_rate: null,
        })));
    });

    // #438: Mitglied einer gebuchten Gruppe (eigenes Jahr ungebucht) landet
    // ebenfalls im Nur-Namen-Modus; der Submit sendet die gespeicherten Werte.
    it('beschränkt ein Mitglied einer gebuchten Gruppe auf den Namen (#438)', async () => {
        const user = userEvent.setup();
        const member = asset({ea_asset_group_id: 5, years: []});
        vi.mocked(updateEaAsset).mockResolvedValue({asset: member});
        renderWithProviders(<EaAssetEditDialog
            asset={member} assetGroupHasBookedYear onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const name = within(dialog).getByLabelText('Bezeichnung');
        expect(name).toBeEnabled();
        expect(within(dialog).getByLabelText('Wirtschaftsgutart')).toBeDisabled();
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).toBeDisabled();
        expect(within(dialog).getByLabelText('Lieferant')).toBeDisabled();
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toBeDisabled();
        // Der Gruppenhinweis sitzt im Label — das Feld über seinen Wert finden (#394/M1).
        expect(within(dialog).getByDisplayValue('100')).toBeDisabled();
        expect(within(dialog).getByTestId('ea-asset-edit-name-only-hint')).toBeVisible();
        expect(within(dialog).getByLabelText('Anschaffungsdatum'))
            .toHaveAttribute('aria-describedby', 'ea-asset-edit-name-only-hint');

        await user.clear(name);
        await user.type(name, 'Canon 16mm umbenannt');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            name: 'Canon 16mm umbenannt',
            supplier_invoice_no: 'L-4711',
            supplier: 'Händler',
            purchase_date: '2022-03-09',
            cost_cents: 149560,
            useful_life_years: 7,
            business_share: 100,
            category: 'Kamera',
            method: 'linear',
            degressive_rate: null,
        })));
    });

    // #465: liegen alle gebuchten Jahre im Eintragejahr (`created_at`),
    // bleibt das Einzelgut voll editierbar — kein Nur-Namen-Modus, und
    // der Submit sendet die geänderten Werte statt der gespeicherten.
    it('lässt ein Gut mit gebuchtem Eintragejahr voll editieren (#465)', async () => {
        const user = userEvent.setup();
        const entryYearAsset = asset({created_at: '2026-02-10T09:00:00+00:00', years: [bookedPlanYear]});
        vi.mocked(updateEaAsset).mockResolvedValue({asset: entryYearAsset});
        renderWithProviders(<EaAssetEditDialog asset={entryYearAsset} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).queryByTestId('ea-asset-edit-name-only-hint')).not.toBeInTheDocument();
        // #465 redo F5/GEN L3: die Art bleibt in der Ausnahme gesperrt und
        // der Einleitungstext beschreibt das Umschreiben statt der Sperre.
        expect(within(dialog).getByLabelText('Wirtschaftsgutart')).toBeDisabled();
        expect(within(dialog).getByText(/gebuchte AfA des Eintragejahrs wird an den neuen Plan angepasst/)).toBeVisible();
        expect(within(dialog).queryByText(/Bereits gebuchte AfA-Jahre bleiben unverändert/)).not.toBeInTheDocument();
        expect(within(dialog).getByLabelText('Rechnungsnummer des Lieferanten')).toBeEnabled();
        expect(within(dialog).getByLabelText('Lieferant')).toBeEnabled();
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toBeEnabled();
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toBeEnabled();
        expect(within(dialog).getByLabelText('Nutzungsdauer (Jahre)')).toBeEnabled();
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toBeEnabled();
        expect(within(dialog).getByLabelText('AfA-Kategorie')).toBeEnabled();

        const cost = within(dialog).getByLabelText('Anschaffungskosten (€)');
        await user.clear(cost);
        await user.type(cost, '2.000,00');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            cost_cents: 200000,
            purchase_date: '2022-03-09',
        })));
    });

    // #465: gebuchte Zeile außerhalb des Eintragejahrs — der D-89-
    // Nur-Namen-Modus bleibt bestehen.
    it('beschränkt ein Gut mit gebuchtem Jahr vor dem Eintragejahr auf den Namen (#465)', () => {
        renderWithProviders(<EaAssetEditDialog
            asset={asset({created_at: '2025-02-10T09:00:00+00:00', years: [bookedPlanYear]})}
            onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toBeDisabled();
        expect(within(dialog).getByTestId('ea-asset-edit-name-only-hint')).toBeVisible();
    });

    // #465: Gruppenmitglied und ausgeschiedenes Gut fallen nie unter die
    // Ausnahme — auch nicht bei gebuchter Zeile im Eintragejahr.
    it.each([
        ['Gruppenmitglied', asset({ea_asset_group_id: 5, created_at: '2026-02-10T09:00:00+00:00', years: [bookedPlanYear]})],
        ['ausgeschiedenes Gut', asset({status: 'disposed', disposed_on: '2026-06-30', created_at: '2026-02-10T09:00:00+00:00', years: [bookedPlanYear]})],
    ])('beschränkt ein %s mit gebuchtem Eintragejahr auf den Namen (#465)', (_label, entryYearAsset) => {
        renderWithProviders(<EaAssetEditDialog asset={entryYearAsset} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toBeDisabled();
        expect(within(dialog).getByTestId('ea-asset-edit-name-only-hint')).toBeVisible();
    });

    // AN-12: die AfA-Wirkungsvorschau steht auch im Edit-Dialog, bevor
    // gespeichert wird — dieselbe informative Projektion wie im Create.
    it('zeigt die AfA-Projektion vor dem Speichern im Edit-Dialog (AN-12)', async () => {
        // Eigener Kaufmonat: die Projektionsabfrage darf den SWR-Schlüssel
        // des #121-Vorschlagstests (März) nicht vorab füllen.
        renderWithProviders(<EaAssetEditDialog asset={asset({purchase_date: '2022-05-09'})} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const projection = await within(dialog).findByTestId('ea-depreciation-projection');
        expect(projection).toBeVisible();
        expect(within(projection).getByText(/Abschreibungsverlauf/)).toBeVisible();
    });

    // #468: Tippen in der Bezeichnung darf weder einen Compare-Request pro
    // Tastenschlag auslösen (Live-Name im SWR-Schlüssel) noch den
    // Abschreibungsverlauf verschwinden lassen (Dialoghöhe springt).
    it('löst beim Tippen in die Bezeichnung keine neue Projektionsabfrage aus und hält die Tabelle sichtbar (#468)', async () => {
        const user = userEvent.setup();
        // Eigener Kaufmonat (August), damit der SWR-Schlüssel der übrigen
        // Edit-Tests die erste Abfrage nicht vorab füllt.
        renderWithProviders(<EaAssetEditDialog asset={asset({purchase_date: '2022-08-09'})} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        await within(dialog).findByTestId('ea-depreciation-scroll');
        const callsBefore = vi.mocked(fetchEaComparison).mock.calls.length;
        expect(callsBefore).toBeGreaterThan(0);

        const name = within(dialog).getByLabelText('Bezeichnung');
        await user.type(name, ' korrigiert');
        expect(name).not.toHaveValue('Canon 16mm');

        expect(vi.mocked(fetchEaComparison).mock.calls.length).toBe(callsBefore);
        // Alle Abfragen tragen den gespeicherten (eingefrorenen) Namen.
        expect(vi.mocked(fetchEaComparison).mock.calls.every(([params]) => params.name === 'Canon 16mm')).toBe(true);
        expect(within(dialog).getByTestId('ea-depreciation-scroll')).toBeVisible();
    });

    it('zeigt „degressiv" ohne Satz und behält die Methode beim Speichern (#84, DEG-013)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({method: 'degressive', degressive_rate: 3000})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByText('Abschreibung: degressiv')).toBeVisible();

        await user.clear(within(dialog).getByLabelText('Nutzungsdauer (Jahre)'));
        await user.type(within(dialog).getByLabelText('Nutzungsdauer (Jahre)'), '5');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            method: 'degressive',
            degressive_rate: 3000,
            useful_life_years: 5,
        })));
    });

    it('zeigt den gespeicherten Satz und schreibt den geänderten Satz zurück (#90)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({method: 'degressive', degressive_rate: 1200})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const rate = within(dialog).getByLabelText('Degressiver Satz (%)');
        expect(rate).toBeRequired();
        expect(rate).toHaveValue(12);
        expect(rate).toHaveAttribute('min', '1');
        expect(rate).toHaveAttribute('max', '30');

        await user.clear(rate);
        await user.type(rate, '25');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            method: 'degressive',
            degressive_rate: 2500,
        })));
    });

    it('bietet bei linearen Gütern kein Satzfeld an (#90)', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
    });

    it('zeigt beim Öffnen noch keinen Pflichtfeldfehler (#99)', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expectNoRequiredFieldError(dialog, ['Bitte eine Bezeichnung angeben']);
    });

    it('zeigt den Pflichtfeldfehler nach Berühren und Verlassen des Feldes (#99)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const name = within(dialog).getByLabelText('Bezeichnung');
        await user.clear(name);
        await user.tab();

        expect(await within(dialog).findByText('Bitte eine Bezeichnung angeben')).toBeVisible();
        expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeDisabled();
    });

    it('zeigt die Pflichtfelder bei einem leeren Submit-Versuch (#99)', async () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(screen.queryByText('Bitte eine Bezeichnung angeben')).not.toBeInTheDocument();
        fireEvent.change(within(dialog).getByLabelText('Bezeichnung'), {target: {value: ''}});
        fireEvent.submit(screen.getByTestId('ea-asset-edit-form'));

        expect(await screen.findByText('Bitte eine Bezeichnung angeben')).toBeVisible();
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('verlangt die AfA-Kategorie interaktiv und blockiert ohne sie (#121)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const category = within(dialog).getByLabelText('AfA-Kategorie');
        expect(category).toBeRequired();
        expect(category).toHaveValue('Kamera');

        await user.selectOptions(category, '');
        await user.tab();

        expect(await within(dialog).findByText('Bitte die AfA-Kategorie angeben')).toBeVisible();
        expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeDisabled();
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    // #210: Der Katalog ersetzt das Freitextfeld; der Altwert bleibt am Ende.
    it('bietet die AfA-Kategorie als sortierte Katalog-Auswahl ohne Freitext (#210)', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const select = within(dialog).getByTestId('ea-asset-category');
        expect(select.tagName).toBe('SELECT');
        expect(select).toBeRequired();
        expect(within(dialog).queryByRole('textbox', {name: 'AfA-Kategorie'})).not.toBeInTheDocument();

        const labels = within(select).getAllByRole('option').map((option) => option.textContent ?? '');
        expect(labels[0]).toBe('—');
        const categories = labels.slice(1);
        const catalogue = categories.slice(0, 4);
        expect(catalogue).toEqual([...catalogue].sort((a, b) => a.localeCompare(b, 'de')));
        expect(categories[categories.length - 1]).toBe('Kamera');
        expect(categories).not.toContain('Wareneinkäufe');
        expect(categories).not.toContain('Vermietung Ausgaben');
    });

    it('behält einen Altwert mit anderer Schreibweise als Option und sendet ihn unverändert (#210)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({category: 'laptop (alt)'})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const select = within(dialog).getByTestId('ea-asset-category');
        expect(select).toHaveValue('laptop (alt)');
        expect(within(select).getByRole('option', {name: 'laptop (alt)'})).toBeInTheDocument();

        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));
        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            category: 'laptop (alt)',
        })));
    });

    it('wählt den Katalogvorschlag bei leerem Altbestand vor und zeigt den Hinweis nur bis zur eigenen Auswahl (#210)', async () => {
        const user = userEvent.setup();
        // Anderer Monat als im #121-Test: sonst dedupliziert SWR den Vorschlag.
        renderWithProviders(<EaAssetEditDialog
            asset={asset({category: undefined, purchase_date: '2022-04-09'})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const select = within(dialog).getByTestId('ea-asset-category');
        await waitFor(() => expect(select).toHaveValue('Kamera'));
        expect(within(dialog).getByTestId('ea-category-suggestion'))
            .toHaveTextContent('Vorschlag aus dem Katalog');

        await user.selectOptions(select, 'Laptop');
        expect(select).toHaveValue('Laptop');
        expect(within(dialog).queryByTestId('ea-category-suggestion')).not.toBeInTheDocument();
    });

    // HIGH-A/#468: der Edit-Vorschlag darf nie den name-losen Projektions-Cache
    // (name: '') konsumieren — dessen suggested_category ist ein Default-Wert
    // und würde unter demselben Beträge-Schlüssel fälschlich übernommen.
    it('konsumiert keinen name-losen Projektions-Eintrag für den Kategorie-Vorschlag (#468)', async () => {
        const primedDraft = {
            name: '',
            costCents: 149560,
            usefulLifeYears: 7,
            acquisitionMonth: 9,
            businessShare: 100,
            degressiveRateBasisPoints: 3000,
        };
        await mutate(
            eaProjectionKey(primedDraft),
            {...comparison, suggested_category: {type: 'Falsche Kategorie', e1a: '0000', share_percent: null}},
            false,
        );

        renderWithProviders(<EaAssetEditDialog
            asset={asset({category: undefined, purchase_date: '2022-09-09'})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const select = within(dialog).getByTestId('ea-asset-category');
        await waitFor(() => expect(select).toHaveValue('Kamera'));
        expect(select).not.toHaveValue('Falsche Kategorie');
    });

    it('schlägt bei einem Altbestand ohne Kategorie den Katalogwert vor (#121)', async () => {
        // Eigener Kaufmonat (Juni): die AN-12-Projektionsabfrage der
        // übrigen Edit-Tests füllt sonst denselben SWR-Schlüssel vorab —
        // gleiches Muster wie der April-Test oben.
        renderWithProviders(<EaAssetEditDialog
            asset={asset({category: undefined, purchase_date: '2022-06-09'})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        // Der Hinweis im Label erweitert dessen zugänglichen Namen.
        const category = within(dialog).getByTestId('ea-asset-category');
        expect(fetchEaComparison).toHaveBeenCalledWith(expect.objectContaining({
            cost_cents: 149560,
            useful_life_years: 7,
            acquisition_month: 6,
        }));

        await waitFor(() => expect(category).toHaveValue('Kamera'));
        expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeEnabled();
    });

    it('lehnt ein Anschaffungsdatum in der Zukunft interaktiv ab (#121)', async () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const date = within(dialog).getByLabelText('Anschaffungsdatum');
        expect(date).toHaveAttribute('max', expect.any(String));

        const tomorrow = new Date();
        tomorrow.setDate(tomorrow.getDate() + 1);
        const future = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
        fireEvent.change(date, {target: {value: future}});
        fireEvent.blur(date);

        expect(await within(dialog).findByText('Das Anschaffungsdatum darf nicht in der Zukunft liegen')).toBeVisible();
        expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeDisabled();
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    // #240: 2026-04-31 ist kein Kalendertag, nur ein formal passendes Muster.
    // Der gespeicherte Wert kommt aus dem Bestand; ein `<input type="date">`
    // würde den unmöglichen Tag beim Tippen selbst schon verwerfen.
    it.each(['2026-02-31', '2026-04-31', '2026-00-00'])(
        'lehnt das unmögliche Bestandsdatum %s ab (#240)',
        async (purchaseDate) => {
            const user = userEvent.setup();
            renderWithProviders(
                <EaAssetEditDialog asset={asset({purchase_date: purchaseDate})} onClose={vi.fn()} onSaved={vi.fn()}/>,
            );

            const dialog = screen.getByTestId('ea-asset-edit-dialog');
            await user.type(within(dialog).getByLabelText('Bezeichnung'), 'x');

            expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeDisabled();
        },
    );

    it('lässt ein echtes Kalenderdatum speicherbar (#240)', async () => {
        const user = userEvent.setup();
        renderWithProviders(
            <EaAssetEditDialog asset={asset({purchase_date: '2026-02-28'})} onClose={vi.fn()} onSaved={vi.fn()}/>,
        );

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        await user.type(within(dialog).getByLabelText('Bezeichnung'), 'x');

        expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeEnabled();
    });

    // #157/#293 + #394/M9 + #468: genau eine Schließen-Aktion (Kopfzeile wie
    // im Erstellen-Dialog, Icon-only) — die Fußzeile „Abbrechen" duplizierte
    // sie nur.
    it('bietet genau eine Icon-only-Schließen-Aktion oben rechts (#157, #293, #394/M9, #468)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={onClose} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const close = within(dialog).getByRole('button', {name: 'Schließen'});
        expect(within(dialog).getAllByRole('button', {name: /^(?:Abbrechen|Schließen)$/})).toHaveLength(1);
        expect(within(dialog).queryByRole('button', {name: 'Abbrechen'})).not.toBeInTheDocument();
        expect(close).toHaveClass('shrink-0');
        expect(close).toHaveAttribute('aria-label', 'Schließen');
        expect(within(close).queryByText('Schließen')).not.toBeInTheDocument();
        expect(close.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

        await user.click(close);
        expect(onClose).toHaveBeenCalledTimes(1);
    });

    // D-128 (#151): Grund und Boden hat keine Nutzungsdauer, keine Kategorie
    // und keinen AfA-Plan; der Dialog blendet die AfA-Felder aus.
    it('bearbeitet Grund und Boden ohne Nutzungsdauer und AfA-Kategorie', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({asset_kind: 'land', useful_life_years: null, category: null})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Wirtschaftsgutart')).toHaveValue('land');
        expect(within(dialog).queryByLabelText('Nutzungsdauer (Jahre)')).not.toBeInTheDocument();
        expect(within(dialog).queryByLabelText('AfA-Kategorie')).not.toBeInTheDocument();
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
        expect(within(dialog).getByText(/Abschreibung: keine AfA/)).toBeVisible();

        await waitFor(() => expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeEnabled());
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            asset_kind: 'land',
            useful_life_years: null,
            building_rate_per_10000: null,
            category: null,
            method: 'linear',
        })));
    });

    // D-128 (#151): Gebäude tragen einen festen Jahressatz; der Dialog zeigt
    // 2,5 % / 1,5 % und schreibt den gewählten Satz zurück.
    it('bietet Gebäuden den AfA-Satz und speichert den gewechselten Satz', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({asset_kind: 'building', building_rate_per_10000: 250, useful_life_years: 40})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        const rate = within(dialog).getByLabelText('AfA-Satz pro Jahr');
        expect(rate).toHaveValue('250');
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
        expect(within(dialog).getByText(/Abschreibung: linear mit 2,5 % pro Jahr/)).toBeVisible();

        await user.selectOptions(rate, '150');
        await waitFor(() => expect(within(dialog).getByTestId('ea-asset-edit-save')).toBeEnabled());
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            asset_kind: 'building',
            building_rate_per_10000: 150,
            method: 'linear',
        })));
    });
});
