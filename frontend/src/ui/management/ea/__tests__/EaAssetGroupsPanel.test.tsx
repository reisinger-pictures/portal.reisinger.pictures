import { describe, expect, it, vi, beforeEach } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    assignEaAssetToGroup,
    createEaAssetGroup,
    deleteEaAssetGroup,
    revalidateEa,
    unassignEaAssetFromGroup,
    updateEaAssetGroup,
    useEaAssetGroups,
    useEaAssets,
    type EaAsset,
    type EaAssetGroup,
    type EaPlanYear,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaAssetGroupsPanel from '../EaAssetGroupsPanel';

const { confirmMock } = vi.hoisted(() => ({confirmMock: vi.fn()}));

vi.mock('../../../components/UIContext', () => ({
    useUI: () => ({
        confirm: confirmMock,
        showToast: vi.fn(),
        hasUnsavedChanges: false,
        setUnsavedChanges: vi.fn(),
    }),
}));

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {
        ...actual,
        useEaAssetGroups: vi.fn(),
        useEaAssets: vi.fn(),
        createEaAssetGroup: vi.fn(),
        updateEaAssetGroup: vi.fn(),
        assignEaAssetToGroup: vi.fn(),
        unassignEaAssetFromGroup: vi.fn(),
        deleteEaAssetGroup: vi.fn(),
        revalidateEa: vi.fn(),
    };
});

const group = (overrides: Partial<EaAssetGroup> = {}): EaAssetGroup => ({
    id: 1,
    name: 'Kamera-Set',
    business_share: 100,
    scope: 'business',
    asset_ids: [1],
    assets: [{id: 1, name: 'Kamera', invoice_no: 'R-1', cost_cents: 200000}],
    years: [],
    ...overrides,
});

const plan = (overrides: Partial<EaPlanYear> = {}): EaPlanYear => ({
    year: 2026,
    method: 'linear',
    depreciation_cents: 20000,
    book_value_cents: 180000,
    private_use_percent: 0,
    private_use_cents: 0,
    business_use_cents: 20000,
    status: 'open',
    ea_entry_id: null,
    ...overrides,
});

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 1,
    name: 'Kamera',
    invoice_no: 'R-1',
    supplier: 'Händler',
    purchase_date: '2026-01-15',
    cost_cents: 200000,
    useful_life_years: 10,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    years: [],
    ...overrides,
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function setData(groups: EaAssetGroup[], assets: EaAsset[] = []) {
    vi.mocked(useEaAssetGroups).mockReturnValue(swrResult<ReturnType<typeof useEaAssetGroups>>({groups}));
    vi.mocked(useEaAssets).mockReturnValue(swrResult<ReturnType<typeof useEaAssets>>({assets}));
}

describe('EaAssetGroupsPanel (#57)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(revalidateEa).mockResolvedValue(undefined);
        confirmMock.mockResolvedValue(true);
    });

    it('legt eine Gruppe mit Namen und Betriebsanteil an', async () => {
        const user = userEvent.setup();
        setData([]);
        vi.mocked(createEaAssetGroup).mockResolvedValue({group: group({business_share: 75})});

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        await user.type(within(panel).getByRole('textbox', {name: 'Name der Gruppe'}), 'Kamera-Set');
        await user.selectOptions(within(panel).getByRole('combobox', {name: 'Betriebsanteil'}), '75');
        await user.click(within(panel).getByRole('button', {name: 'Gruppe anlegen'}));

        expect(createEaAssetGroup).toHaveBeenCalledWith({name: 'Kamera-Set', business_share: 75});
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(within(panel).getByRole('status')).toHaveTextContent(/Kamera-Set/);
    });

    it('verlangt einen Namen und einen gültigen Betriebsanteil', async () => {
        const user = userEvent.setup();
        setData([]);

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        expect(within(panel).getByRole('textbox', {name: 'Name der Gruppe'})).toBeRequired();
        expect(within(panel).getByRole('combobox', {name: 'Betriebsanteil'})).toBeRequired();
        // #116/D-104: the create button only activates on a valid form.
        expect(within(panel).getByRole('button', {name: 'Gruppe anlegen'})).toBeDisabled();
        await user.click(within(panel).getByRole('button', {name: 'Gruppe anlegen'}));
        expect(createEaAssetGroup).not.toHaveBeenCalled();
    });

    it('zeigt im betrieblichen Panel nur Gruppen mit mehr als 50 %', () => {
        setData([
            group({id: 1, name: 'Betriebsgruppe', business_share: 75, scope: 'business'}),
            group({id: 2, name: 'Private Gruppe', business_share: 50, scope: 'nutzungseinlage'}),
        ]);

        renderWithProviders(<EaAssetGroupsPanel scope="business"/>);

        const panel = screen.getByTestId('ea-asset-groups-panel');
        expect(panel).toHaveAttribute('data-scope', 'business');
        expect(within(panel).getByTestId('ea-asset-group-1')).toBeVisible();
        expect(within(panel).queryByTestId('ea-asset-group-2')).not.toBeInTheDocument();
    });

    it('zeigt im Nutzungseinlagen-Panel Gruppen bis einschließlich 50 %', () => {
        setData([
            group({id: 1, name: 'Betriebsgruppe', business_share: 75, scope: 'business'}),
            group({id: 2, name: 'Private Gruppe', business_share: 30, scope: 'nutzungseinlage'}),
            group({id: 3, name: 'Gruppe mit 50 %', business_share: 50, scope: undefined}),
        ]);

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);

        const panel = screen.getByTestId('ea-asset-groups-panel');
        expect(panel).toHaveAttribute('data-scope', 'nutzungseinlage');
        expect(within(panel).getByTestId('ea-asset-group-2')).toBeVisible();
        expect(within(panel).getByTestId('ea-asset-group-3')).toBeVisible();
        expect(within(panel).queryByTestId('ea-asset-group-1')).not.toBeInTheDocument();
    });

    it('setzt den Betriebsanteil im neuen Nutzungseinlagen-Formular auf 50 %', () => {
        setData([]);

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);

        const panel = screen.getByTestId('ea-asset-groups-panel');
        expect(within(panel).getByRole('combobox', {name: 'Betriebsanteil'})).toHaveValue('50');
    });

    it('bietet gruppefreie Anlagegüter zur Zuordnung an und gruppierte mit unbekannter Gruppe nicht', async () => {
        const user = userEvent.setup();
        setData(
            [group()],
            [
                asset({id: 2, name: 'Notebook', ea_asset_group_id: null}),
                asset({id: 3, name: 'Tablet', ea_asset_group_id: 9}),
            ],
        );
        vi.mocked(assignEaAssetToGroup).mockResolvedValue({group: group()});

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');
        const select = within(panel).getByRole('combobox', {name: 'Anlagegut zuordnen'});

        expect(within(select).getByRole('option', {name: 'Notebook'})).toBeInTheDocument();
        expect(within(select).queryByRole('option', {name: 'Tablet'})).not.toBeInTheDocument();
        expect(within(select).queryByRole('option', {name: 'Kamera'})).not.toBeInTheDocument();

        await user.selectOptions(select, '2');
        await user.click(within(panel).getByRole('button', {name: 'Zuordnen'}));

        expect(assignEaAssetToGroup).toHaveBeenCalledWith(1, 2);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(within(panel).getByRole('status')).toHaveTextContent(/zugeordnet/);
    });

    it('nimmt Anlagegüter mit gebuchtem Jahr nicht in die Zuordnung auf (#121)', () => {
        setData(
            [group()],
            [
                asset({id: 2, name: 'Notebook', years: [plan()]}),
                asset({id: 3, name: 'Gebuchtes Gut', years: [plan({status: 'booked', ea_entry_id: 9})]}),
            ],
        );

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');
        const select = within(panel).getByRole('combobox', {name: 'Anlagegut zuordnen'});

        expect(within(select).getByRole('option', {name: 'Notebook'})).toBeInTheDocument();
        expect(within(select).queryByRole('option', {name: 'Gebuchtes Gut'})).not.toBeInTheDocument();
        expect(within(panel).getByText(/gebuchten Jahr erscheinen nicht in der Zuordnung/)).toBeVisible();
    });

    // #440: mirror of EaAssetGroupService::hasBookedYear — a booked group year
    // locks deletion, membership and assignment; the share change stays (D-136).
    it('sperrt Löschen, Entfernen und Zuordnen bei einem gebuchten Gruppenjahr (#440)', () => {
        setData(
            [group({
                years: [{
                    year: 2026,
                    nutzungseinlage_beleg_no: null,
                    nutzungseinlage_beleg_cents: null,
                    usage_percent: null,
                    ea_entry_id: 9,
                }],
            })],
            [asset({id: 2, name: 'Notebook', ea_asset_group_id: null})],
        );

        renderWithProviders(<EaAssetGroupsPanel/>);
        const card = screen.getByTestId('ea-asset-group-1');
        const reason = within(card).getByTestId('ea-asset-group-booked-reason');

        expect(reason).toBeVisible();
        expect(reason).toHaveTextContent('Eine Anlagegruppe mit gebuchtem Jahr darf nicht geändert werden.');
        const deleteButton = within(card).getByRole('button', {name: 'Gruppe löschen'});
        expect(deleteButton).toBeDisabled();
        expect(deleteButton).toHaveAttribute('aria-describedby', reason.id);
        expect(within(card).getByRole('button', {name: 'Entfernen'})).toBeDisabled();
        expect(within(card).getByRole('combobox', {name: 'Anlagegut zuordnen'})).toBeDisabled();
        expect(within(card).getByRole('button', {name: 'Zuordnen'})).toBeDisabled();
        // D-136: die reine Anteilsänderung bleibt auch bei Buchung verfügbar.
        expect(within(card).getByRole('combobox', {name: 'Betriebsanteil ändern'})).toBeEnabled();
    });

    it('sperrt die Gruppenaktionen, wenn ein Mitglied ein gebuchtes Jahr hat (#440)', () => {
        setData(
            [group()],
            [
                asset({id: 1, name: 'Kamera', ea_asset_group_id: 1, years: [plan({status: 'booked', ea_entry_id: 9})]}),
                asset({id: 2, name: 'Notebook', ea_asset_group_id: null}),
            ],
        );

        renderWithProviders(<EaAssetGroupsPanel/>);
        const card = screen.getByTestId('ea-asset-group-1');

        expect(within(card).getByTestId('ea-asset-group-booked-reason')).toBeVisible();
        expect(within(card).getByRole('button', {name: 'Gruppe löschen'})).toBeDisabled();
        expect(within(card).getByRole('button', {name: 'Entfernen'})).toBeDisabled();
        expect(within(card).getByRole('combobox', {name: 'Anlagegut zuordnen'})).toBeDisabled();
        expect(within(card).getByRole('button', {name: 'Zuordnen'})).toBeDisabled();
        expect(within(card).getByRole('combobox', {name: 'Betriebsanteil ändern'})).toBeEnabled();
    });

    it('lässt die Gruppenaktionen bei einer ungebuchten Gruppe unverändert enabled (#440)', () => {
        setData([group()], [asset({id: 2, name: 'Notebook', ea_asset_group_id: null, years: [plan()]})]);

        renderWithProviders(<EaAssetGroupsPanel/>);
        const card = screen.getByTestId('ea-asset-group-1');

        expect(within(card).queryByTestId('ea-asset-group-booked-reason')).not.toBeInTheDocument();
        expect(within(card).getByRole('button', {name: 'Gruppe löschen'})).toBeEnabled();
        expect(within(card).getByRole('button', {name: 'Entfernen'})).toBeEnabled();
        expect(within(card).getByRole('combobox', {name: 'Anlagegut zuordnen'})).toBeEnabled();
    });

    // #445 (Owner): a grouped asset moves directly when both groups are
    // unbooked; booked assets and booked source groups stay excluded.
    it('bietet den Direktwechsel zwischen zwei ungebuchten Gruppen an (#445)', async () => {
        const user = userEvent.setup();
        setData(
            [
                group({id: 1, name: 'Quellgruppe', asset_ids: [10], assets: [{id: 10, name: 'Umzugs-Gut', invoice_no: 'R-10', cost_cents: 100000}]}),
                group({id: 2, name: 'Zielgruppe', asset_ids: [], assets: []}),
                group({
                    id: 3, name: 'Gebuchte Quellgruppe', asset_ids: [13],
                    assets: [{id: 13, name: 'Gut aus gebuchter Gruppe', invoice_no: 'R-13', cost_cents: 100000}],
                    years: [{
                        year: 2026,
                        nutzungseinlage_beleg_no: null,
                        nutzungseinlage_beleg_cents: null,
                        usage_percent: null,
                        status: 'booked',
                    }],
                }),
            ],
            [
                asset({id: 10, name: 'Umzugs-Gut', ea_asset_group_id: 1, years: [plan()]}),
                asset({id: 11, name: 'Gebuchtes Umzugsgut', ea_asset_group_id: 1, years: [plan({status: 'booked', ea_entry_id: 9})]}),
                asset({id: 13, name: 'Gut aus gebuchter Gruppe', ea_asset_group_id: 3, years: [plan()]}),
                asset({id: 14, name: 'Freies Gut', ea_asset_group_id: null, years: [plan()]}),
            ],
        );
        vi.mocked(assignEaAssetToGroup).mockResolvedValue({group: group({id: 2})});

        renderWithProviders(<EaAssetGroupsPanel/>);
        const target = screen.getByTestId('ea-asset-group-2');
        const select = within(target).getByRole('combobox', {name: 'Anlagegut zuordnen'});

        expect(within(select).getByRole('option', {name: 'Umzugs-Gut'})).toBeInTheDocument();
        expect(within(select).getByRole('option', {name: 'Freies Gut'})).toBeInTheDocument();
        expect(within(select).queryByRole('option', {name: 'Gebuchtes Umzugsgut'})).not.toBeInTheDocument();
        expect(within(select).queryByRole('option', {name: 'Gut aus gebuchter Gruppe'})).not.toBeInTheDocument();

        await user.selectOptions(select, '10');
        await user.click(within(target).getByRole('button', {name: 'Zuordnen'}));

        expect(assignEaAssetToGroup).toHaveBeenCalledWith(2, 10);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
    });

    it('löst ein Mitglied aus der Gruppe', async () => {
        const user = userEvent.setup();
        setData([group()]);
        vi.mocked(unassignEaAssetFromGroup).mockResolvedValue({group: group({asset_ids: [], assets: []})});

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        expect(within(panel).getByText('Kamera')).toBeVisible();
        await user.click(within(panel).getByRole('button', {name: 'Entfernen'}));

        expect(unassignEaAssetFromGroup).toHaveBeenCalledWith(1, 1);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(within(panel).getByRole('status')).toHaveTextContent(/einzeln abgerechnet/);
    });

    it('ändert den Betriebsanteil einer Gruppe erst nach bestätigter Wirkung per PUT (AN-04)', async () => {
        const user = userEvent.setup();
        setData([group()]);
        vi.mocked(updateEaAssetGroup).mockResolvedValue({group: group({business_share: 75})});

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        await user.selectOptions(within(panel).getByRole('combobox', {name: 'Betriebsanteil ändern'}), '75');

        // Die Bestätigung nennt Mitgliederzahl, Alt→Neu und die Wirkung.
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Betriebsanteil der Gruppe ändern?',
            message: expect.stringContaining('1 Anlagegüter'),
            confirmText: 'Betriebsanteil ändern',
        }));
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('von 100 % auf 75 %'),
        }));
        expect(updateEaAssetGroup).toHaveBeenCalledWith(1, {name: 'Kamera-Set', business_share: 75});
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(within(panel).getByRole('status')).toHaveTextContent(/75 %/);
    });

    // AN-04: Abbruch schreibt nichts und das Select zeigt den alten Wert.
    it('bricht den Gruppenanteilswechsel ohne PUT ab und stellt den alten Wert wieder her (AN-04)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        setData([group({
            name: 'Privatset',
            business_share: 100,
            scope: 'nutzungseinlage',
            asset_ids: [1, 2],
            assets: [
                {id: 1, name: 'Kamera', invoice_no: 'R-1', cost_cents: 200000},
                {id: 2, name: 'Objektiv', invoice_no: 'R-2', cost_cents: 100000},
            ],
        })]);
        vi.mocked(updateEaAssetGroup).mockResolvedValue({group: group({business_share: 0})});

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');
        const select = within(panel).getByRole('combobox', {name: 'Betriebsanteil ändern'});

        await user.selectOptions(select, '0');

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('2 Anlagegüter'),
        }));
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('von 100 % auf 0 %'),
        }));
        // Die 0-%-Wirkung steht in der Bestätigung, bevor geschrieben wird.
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('rein privat'),
        }));
        expect(updateEaAssetGroup).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(select).toHaveValue('100');
    });

    it('meldet einen bestätigten Wechsel auf 0 % als rein privat (AN-04)', async () => {
        const user = userEvent.setup();
        setData([group({business_share: 30, scope: 'nutzungseinlage'})]);
        vi.mocked(updateEaAssetGroup).mockResolvedValue({group: group({business_share: 0})});

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        await user.selectOptions(within(panel).getByRole('combobox', {name: 'Betriebsanteil ändern'}), '0');

        expect(updateEaAssetGroup).toHaveBeenCalledWith(1, {name: 'Kamera-Set', business_share: 0});
        expect(within(panel).getByRole('status')).toHaveTextContent(/auf 0 % gesetzt/);
        expect(within(panel).getByRole('status')).toHaveTextContent(/Rein privat/);
    });

    it('löscht eine Gruppe erst nach Bestätigung und nennt Namen und Mitgliederzahl (#218)', async () => {
        const user = userEvent.setup();
        setData([group({name: 'Kamera-Set', asset_ids: [1]})]);
        vi.mocked(deleteEaAssetGroup).mockResolvedValue({success: true});

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        await user.click(within(panel).getByRole('button', {name: 'Gruppe löschen'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Gruppe löschen?',
            message: expect.stringContaining('Kamera-Set'),
            confirmText: 'Löschen',
            confirmColor: 'error',
        }));
        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('1 Anlagegüter'),
        }));
        expect(deleteEaAssetGroup).toHaveBeenCalledWith(1);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(within(panel).getByRole('status')).toHaveTextContent(/gelöscht/);
    });

    it('löscht nichts, wenn die Löschbestätigung abgebrochen wird (#218)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        setData([group({name: 'Kamera-Set', asset_ids: [1]})]);

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        await user.click(within(panel).getByRole('button', {name: 'Gruppe löschen'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Gruppe löschen?',
            message: expect.stringContaining('Kamera-Set'),
        }));
        expect(deleteEaAssetGroup).not.toHaveBeenCalled();
        expect(revalidateEa).not.toHaveBeenCalled();
        expect(within(panel).queryByRole('status')).not.toBeInTheDocument();
        expect(within(panel).getByRole('button', {name: 'Gruppe löschen'})).toBeEnabled();
    });

    it('zeigt die Belege der Nutzungseinlage-Jahre privater Gruppen', () => {
        setData([
            group({
                id: 1,
                name: 'Privatgruppe',
                business_share: 30,
                scope: 'nutzungseinlage',
                asset_ids: [1],
                assets: [{id: 1, name: 'Privat-Notebook', invoice_no: 'R-2', cost_cents: 100000}],
                years: [{
                    year: 2026,
                    nutzungseinlage_beleg_no: 'EB-2026-002',
                    nutzungseinlage_beleg_cents: 3000,
                    usage_percent: 30,
                }],
            }),
        ]);

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);
        const privateGroup = screen.getByTestId('ea-asset-group-1');

        expect(within(privateGroup).getByText('Privat')).toBeVisible();
        expect(within(privateGroup).queryByText('Betrieblich')).not.toBeInTheDocument();
        expect(within(privateGroup).getByText(/EB-2026-002/)).toBeVisible();
        expect(within(privateGroup).getByText(/30,00/)).toBeVisible();
        expect(within(privateGroup).getByTestId('ea-asset-group-years-1')).toBeVisible();
    });

    it('zeigt die verknüpften Belege als eine Abrechnungseinheit (#59)', () => {
        setData([group({
            document_ids: [3, 4],
            documents: [
                {id: 3, receipt_no: 'R-3', original_name: 'beleg-3.pdf'},
                {id: 4, receipt_no: null, original_name: 'beleg-4.pdf'},
            ],
        })]);

        renderWithProviders(<EaAssetGroupsPanel/>);
        const card = screen.getByTestId('ea-asset-group-1');
        const receipts = within(card).getByTestId('ea-asset-group-documents-1');

        expect(within(receipts).getByText('2 Belege')).toBeVisible();
        expect(within(receipts).getByText('R-3')).toBeVisible();
        expect(within(receipts).getByText('beleg-4.pdf')).toBeVisible();
        expect(within(receipts).getByText(/eine Abrechnungseinheit/)).toBeVisible();
        expect(within(card).getByText('1 Anlagegüter')).toBeVisible();
    });

    // #394/M5: a 0 % group's years are rein privat, not Belege.
    it('weist Jahre einer 0-%-Gruppe als rein privat aus statt als Belege (#394/M5)', () => {
        setData([group({
            id: 3,
            name: 'Privatgruppe Null',
            business_share: 0,
            scope: 'nutzungseinlage',
            asset_ids: [3],
            assets: [{id: 3, name: 'Privatgut', invoice_no: 'R-3', cost_cents: 100000}],
            years: [{
                year: 2026,
                nutzungseinlage_beleg_no: null,
                nutzungseinlage_beleg_cents: 0,
                usage_percent: 0,
            }],
        })]);

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);
        const card = screen.getByTestId('ea-asset-group-3');
        const years = within(card).getByTestId('ea-asset-group-years-3');

        expect(years).toHaveTextContent(/Jahr 2026: rein privat – keine Buchung/);
        expect(years).not.toHaveTextContent(/Beleg der Nutzungseinlage EB-/);
        expect(within(card).getByText('Nutzungseinlage der Gruppe')).toBeVisible();
    });

    // NE-13: bei 0 % verspricht auch der Leertext keine künftigen Belege.
    it('verspricht bei 0 % ohne Jahreszeilen keine künftigen Belege (NE-13)', () => {
        setData([group({
            id: 4,
            name: 'Privatgruppe Null leer',
            business_share: 0,
            scope: 'nutzungseinlage',
            years: [],
        })]);

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);
        const years = within(screen.getByTestId('ea-asset-group-4'))
            .getByTestId('ea-asset-group-years-4');

        expect(years).toHaveTextContent(/Rein privat – keine Buchung/);
        expect(years).not.toHaveTextContent(/Noch keine Belege/);
    });

    // NE-13: ein nummerloser Gruppenbeleg nennt den Folgezeitpunkt statt „—".
    it('nennt bei nummerlosem Gruppenbeleg den Folgezeitpunkt statt eines Gedankenstrichs (NE-13)', () => {
        setData([group({
            id: 5,
            name: 'Privatgruppe offen',
            business_share: 30,
            scope: 'nutzungseinlage',
            asset_ids: [5],
            assets: [{id: 5, name: 'Privatgut', invoice_no: 'R-5', cost_cents: 100000}],
            years: [{
                year: 2026,
                nutzungseinlage_beleg_no: null,
                nutzungseinlage_beleg_cents: 3000,
                usage_percent: 30,
            }],
        })]);

        renderWithProviders(<EaAssetGroupsPanel scope="nutzungseinlage"/>);
        const years = within(screen.getByTestId('ea-asset-group-5'))
            .getByTestId('ea-asset-group-years-5');

        expect(years).toHaveTextContent(/Nummer folgt mit der Abschlussvorbereitung/);
        expect(years).not.toHaveTextContent(/Beleg der Nutzungseinlage —/);
    });

    // #394/M6: a failure renders as an error, never as an info/status success.
    it('zeigt einen Fehler beim Anlegen als Fehler statt als Erfolg (#394/M6)', async () => {
        const user = userEvent.setup();
        setData([]);
        vi.mocked(createEaAssetGroup).mockRejectedValue(new Error('kaputt'));

        renderWithProviders(<EaAssetGroupsPanel/>);
        const panel = screen.getByTestId('ea-asset-groups-panel');

        await user.type(within(panel).getByRole('textbox', {name: 'Name der Gruppe'}), 'Kamera-Set');
        await user.click(within(panel).getByRole('button', {name: 'Gruppe anlegen'}));

        const error = await within(panel).findByRole('alert');
        expect(error).toHaveClass('alert-error');
        expect(error).toHaveTextContent(/konnte nicht angelegt werden/);
        expect(within(panel).queryByRole('status')).not.toBeInTheDocument();
    });

    it('zeigt bei älteren Gruppen ohne Belegfeld null Belege an', () => {
        setData([group()]);

        renderWithProviders(<EaAssetGroupsPanel/>);
        const receipts = within(screen.getByTestId('ea-asset-group-1'))
            .getByTestId('ea-asset-group-documents-1');

        expect(within(receipts).getByText('0 Belege')).toBeVisible();
        expect(within(receipts).getByText('Keine Belege zugeordnet.')).toBeVisible();
    });
});
