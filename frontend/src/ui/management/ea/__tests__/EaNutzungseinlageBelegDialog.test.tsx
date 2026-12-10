import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    bookEaAssetDepreciation,
    updateEaAsset,
    type EaAsset,
    type EaPlanYear,
} from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaNutzungseinlageBelegDialog from '../EaNutzungseinlageBelegDialog';

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, bookEaAssetDepreciation: vi.fn(), updateEaAsset: vi.fn()};
});

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 3,
    name: 'Privat-Kamera',
    invoice_no: 'R-3',
    supplier: 'Händler',
    purchase_date: '2024-06-01',
    cost_cents: 100000,
    useful_life_years: 5,
    business_share: 30,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    scope: 'nutzungseinlage',
    is_nutzungseinlage: true,
    years: [],
    ...overrides,
});

const plan = (overrides: Partial<EaPlanYear> = {}): EaPlanYear => ({
    year: 2026,
    method: 'linear',
    depreciation_cents: 20000,
    book_value_cents: 60000,
    private_use_percent: 70,
    private_use_cents: 14000,
    business_use_cents: 6000,
    status: 'open',
    ea_entry_id: null,
    theoretical_depreciation_cents: 20000,
    usage_percent: 30,
    ...overrides,
});

const nutzungseinlage_beleg = {
    year: 2026,
    nutzungseinlage_beleg_no: 'EB-2026-003',
    theoretical_depreciation_cents: 20000,
    usage_percent: 40,
    nutzungseinlage_beleg_cents: 8000,
    nutzungseinlage_beleg_created_at: '2026-11-23T00:00:00Z',
};

describe('EaNutzungseinlageBelegDialog (#89)', () => {
    beforeEach(() => {
        vi.mocked(updateEaAsset).mockReset();
        vi.mocked(bookEaAssetDepreciation).mockReset();
        vi.mocked(updateEaAsset).mockResolvedValue({asset: asset()});
        vi.mocked(bookEaAssetDepreciation).mockResolvedValue({
            nutzungseinlage_beleg,
            already_created: false,
        });
    });

    it('ist mit Anlagegut, Jahr, theoretischer AfA und Anteil vorbelegt', () => {
        renderWithProviders(<EaNutzungseinlageBelegDialog asset={asset()} plan={plan()} onClose={vi.fn()} onCreated={vi.fn()}/>);

        const dialog = screen.getByTestId('ea-nutzungseinlage-beleg-dialog');
        expect(dialog).toHaveTextContent(/Privat-Kamera/);
        expect(dialog).toHaveTextContent(/2026/);
        expect(within(dialog).getByTestId('ea-nutzungseinlage-beleg-theoretical')).toHaveTextContent(/200,00/);
        expect(within(dialog).getByLabelText(/Betriebsanteil/)).toHaveValue(30);
        expect(within(dialog).getByTestId('ea-nutzungseinlage-beleg-business')).toHaveTextContent(/60,00/);
        expect(within(dialog).getByTestId('ea-nutzungseinlage-beleg-private')).toHaveTextContent(/140,00/);
        // D-133/#369: der Beleg dokumentiert die Höhe, die Aktion bucht den
        // gekappten Betriebsanteil am 31.12. als AfA-Ausgabe.
        expect(dialog).toHaveTextContent(/Höhe der Nutzungseinlage/);
        expect(dialog).toHaveTextContent(/gekappten betrieblichen Anteil am 31\.12\./);
        expect(dialog).toHaveTextContent(/AfA-Ausgabe/);
        expect(within(dialog).getByRole('heading', {name: 'Nutzungseinlage buchen'})).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Nutzungseinlage buchen'})).toBeVisible();
    });

    it('aktualisiert die Vorschau live und erzeugt den Beleg im Hintergrund', async () => {
        const user = userEvent.setup();
        const onCreated = vi.fn();
        const onClose = vi.fn();
        renderWithProviders(<EaNutzungseinlageBelegDialog asset={asset()} plan={plan()} onClose={onClose} onCreated={onCreated}/>);

        const dialog = screen.getByTestId('ea-nutzungseinlage-beleg-dialog');
        const share = within(dialog).getByLabelText(/Betriebsanteil/);
        await user.clear(share);
        await user.type(share, '40');

        expect(within(dialog).getByTestId('ea-nutzungseinlage-beleg-business')).toHaveTextContent(/80,00/);
        expect(within(dialog).getByTestId('ea-nutzungseinlage-beleg-private')).toHaveTextContent(/120,00/);

        await user.click(within(dialog).getByTestId('ea-nutzungseinlage-beleg-confirm'));

        await waitFor(() => expect(updateEaAsset).toHaveBeenCalledWith(3, expect.objectContaining({
            business_share: 40,
            is_nutzungseinlage: true,
            method: 'linear',
        })));
        expect(bookEaAssetDepreciation).toHaveBeenCalledWith(3, 2026);
        expect(onCreated).toHaveBeenCalledWith(nutzungseinlage_beleg);
        expect(onClose).toHaveBeenCalled();
    });

    it('speichert den Anteil nicht erneut, wenn er unverändert bleibt', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaNutzungseinlageBelegDialog asset={asset()} plan={plan()} onClose={vi.fn()} onCreated={vi.fn()}/>);

        await user.click(screen.getByTestId('ea-nutzungseinlage-beleg-confirm'));

        await waitFor(() => expect(bookEaAssetDepreciation).toHaveBeenCalledWith(3, 2026));
        expect(updateEaAsset).not.toHaveBeenCalled();
    });

    it('meldet einen fehlgeschlagenen Buchungsaufruf als Nutzungseinlage-Fehler (#302, #369)', async () => {
        const user = userEvent.setup();
        vi.mocked(bookEaAssetDepreciation).mockRejectedValueOnce(new Error('422'));
        renderWithProviders(<EaNutzungseinlageBelegDialog asset={asset()} plan={plan()} onClose={vi.fn()} onCreated={vi.fn()}/>);

        await user.click(screen.getByTestId('ea-nutzungseinlage-beleg-confirm'));

        await waitFor(() => expect(screen.getByRole('alert'))
            .toHaveTextContent(/Die Nutzungseinlage konnte nicht gebucht werden\. Bitte erneut versuchen\./));
    });

    it('weist mehr als 50 % im privaten Verzeichnis zurück (D-130)', async () => {
        const user = userEvent.setup();
        renderWithProviders(<EaNutzungseinlageBelegDialog asset={asset()} plan={plan()} onClose={vi.fn()} onCreated={vi.fn()}/>);

        const share = screen.getByLabelText(/Betriebsanteil/);
        await user.clear(share);
        await user.type(share, '55');
        await user.tab();

        expect(screen.getByText(/muss der Betriebsanteil höchstens 50 % liegen/)).toBeVisible();
        expect(screen.getByTestId('ea-nutzungseinlage-beleg-confirm')).toBeDisabled();
        expect(bookEaAssetDepreciation).not.toHaveBeenCalled();
    });
});

describe('EaNutzungseinlageBelegDialog · Schließen-Konvention (#176)', () => {
    it('bietet genau eine Schließen-Aktion mit sichtbarem Label im Kopf (#176, #293)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(<EaNutzungseinlageBelegDialog asset={asset()} plan={plan()} onClose={onClose} onCreated={vi.fn()}/>);
        const dialog = screen.getByTestId('ea-nutzungseinlage-beleg-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('shrink-0');
        expect(within(dismissals[0]).getByText('Schließen')).toBeVisible();
        expect(dismissals[0].querySelector('svg[aria-hidden="true"]')).not.toBeNull();
        expect(within(dialog).getAllByRole('button', {name: 'Abbrechen'})).toHaveLength(1);

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
