import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { updateEaAsset, type EaAsset } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaAssetEditDialog from '../EaAssetEditDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, updateEaAsset: vi.fn()};
});

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 4,
    name: 'Canon 16mm',
    invoice_no: 'R-77',
    supplier: 'Händler',
    purchase_date: '2022-03-09',
    cost_cents: 149560,
    useful_life_years: 7,
    business_share: 100,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    scope: 'business',
    years: [],
    ...overrides,
});

describe('EaAssetEditDialog (#84)', () => {
    beforeEach(() => {
        vi.mocked(updateEaAsset).mockReset();
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
    });

    it('ist mit den Stammdaten des Anlageguts vorbelegt', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByLabelText('Bezeichnung')).toHaveValue('Canon 16mm');
        expect(within(dialog).getByLabelText('Rechnungsnummer')).toHaveValue('R-77');
        expect(within(dialog).getByLabelText('Lieferant')).toHaveValue('Händler');
        expect(within(dialog).getByLabelText('Anschaffungsdatum')).toHaveValue('2022-03-09');
        expect(within(dialog).getByLabelText('Anschaffungskosten (€)')).toHaveValue('1495.60');
        expect(within(dialog).getByLabelText('Nutzungsdauer (Jahre)')).toHaveValue(7);
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(100);
        expect(within(dialog).getByText('Abschreibung: 7 Jahre')).toBeVisible();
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
        await user.type(share, '30');

        expect(within(dialog).getByTestId('ea-edit-scope-hint')).toHaveTextContent(/Private Güter/);
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            name: 'Canon 16mm korrigiert',
            business_share: 30,
            is_private_investment: true,
            purchase_date: '2022-03-09',
            method: 'linear',
            degressive_rate: null,
        })));
        expect(onSaved).toHaveBeenCalledWith(asset());
    });

    it('zeigt „degressiv" ohne Satz und behält die Methode beim Speichern (#84, DEG-013)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({method: 'degressiv', degressive_rate: 3000})}
            onClose={vi.fn()}
            onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).getByText('Abschreibung: degressiv')).toBeVisible();

        await user.clear(within(dialog).getByLabelText('Nutzungsdauer (Jahre)'));
        await user.type(within(dialog).getByLabelText('Nutzungsdauer (Jahre)'), '5');
        await user.click(within(dialog).getByTestId('ea-asset-edit-save'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(4, expect.objectContaining({
            method: 'degressiv',
            degressive_rate: 3000,
            useful_life_years: 5,
        })));
    });

    it('zeigt den gespeicherten Satz und schreibt den geänderten Satz zurück (#90)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaAssetEditDialog
            asset={asset({method: 'degressiv', degressive_rate: 1200})}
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
            method: 'degressiv',
            degressive_rate: 2500,
        })));
    });

    it('bietet bei linearen Gütern kein Satzfeld an (#90)', () => {
        renderWithProviders(<EaAssetEditDialog asset={asset()} onClose={vi.fn()} onSaved={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-asset-edit-dialog');
        expect(within(dialog).queryByLabelText(/Degressiver Satz/)).not.toBeInTheDocument();
    });
});
