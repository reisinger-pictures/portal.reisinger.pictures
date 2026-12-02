import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EaAsset, EaPlanYear } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaEigenbelegDetailDialog from '../EaEigenbelegDetailDialog';
import { eigenbelegPreviewUrl } from '../eigenbelegPreview';

const plan = (overrides: Partial<EaPlanYear> = {}): EaPlanYear => ({
    year: 2026,
    method: 'linear',
    depreciation_cents: 14243,
    book_value_cents: 0,
    private_use_percent: 70,
    private_use_cents: 9970,
    business_use_cents: 4273,
    status: 'open',
    ea_entry_id: null,
    scope: 'nutzungseinlage',
    eigenbeleg_no: 'EB-2026-002',
    theoretical_depreciation_cents: 14243,
    usage_percent: 30,
    eigenbeleg_cents: 4273,
    eigenbeleg_created_at: '2026-11-28T10:00:00+01:00',
    ...overrides,
});

const asset = (overrides: Partial<EaAsset> = {}): EaAsset => ({
    id: 2,
    name: 'Canon 16mm',
    invoice_no: 'R-2',
    supplier: 'Händler',
    purchase_date: '2026-03-09',
    cost_cents: 149560,
    useful_life_years: 7,
    business_share: 30,
    method: 'linear',
    degressive_rate: null,
    status: 'active',
    scope: 'nutzungseinlage',
    is_nutzungseinlage: true,
    years: [],
    ...overrides,
});

describe('EaEigenbelegDetailDialog (Owner 2026-11-28)', () => {
    it('bevorzugt die authentifizierte Dokumentvorschau, wenn ein Beleg verknüpft ist', () => {
        const url = eigenbelegPreviewUrl(
            asset({documents: [{id: 7, receipt_no: 'EB-2026-002', original_name: 'eigenbeleg.pdf', sha256: 'abc'}]}),
            plan(),
        );

        expect(url).toBe('/api/management/ea/documents/7/preview');
    });

    it('fällt ohne verknüpften Beleg auf die erzeugte Eigenbeleg-PDF zurück', () => {
        const url = eigenbelegPreviewUrl(asset(), plan());

        expect(url).toContain('/api/management/ea/pdf/eigenbeleg?');
        expect(url).toContain('year=2026');
        expect(url).toContain('month=3');
        expect(url).toContain('amount_cents=4273');
    });

    it('ist standardmäßig eine reine Leseansicht mit PDF-Vorschau und explizitem Bearbeiten', async () => {
        const user = userEvent.setup();
        const onEdit = vi.fn();
        renderWithProviders(
            <EaEigenbelegDetailDialog
                asset={asset()}
                plan={plan()}
                onClose={vi.fn()}
                onEdit={onEdit}
            />,
        );

        const dialog = screen.getByTestId('ea-eigenbeleg-detail-dialog');
        expect(dialog).toHaveTextContent(/Eigenbeleg EB-2026-002/);
        expect(dialog).toHaveTextContent(/142,43/);
        expect(dialog).toHaveTextContent(/30 %/);
        expect(dialog).toHaveTextContent(/42,73/);
        expect(dialog).toHaveTextContent('2026-11-28');
        expect(screen.queryAllByRole('textbox')).toHaveLength(0);
        expect(screen.queryAllByRole('spinbutton')).toHaveLength(0);
        expect(screen.getByTestId('ea-eigenbeleg-detail-preview')).toBeInTheDocument();
        expect(onEdit).not.toHaveBeenCalled();

        await user.click(screen.getByTestId('ea-eigenbeleg-detail-edit'));
        expect(onEdit).toHaveBeenCalledTimes(1);
    });
});

describe('EaEigenbelegDetailDialog · Schließen-Konvention (#176)', () => {
    // #176: der Detaildialog trug „Schließen" doppelt (Kopf und Fuß). Jetzt
    // schließt nur noch das Icon im Kopf; der Fuß trägt allein „Bearbeiten".
    it('bietet genau eine Schließen-Aktion und zwar als Icon im Kopf (#176)', async () => {
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderWithProviders(<EaEigenbelegDetailDialog asset={asset()} plan={plan()} onClose={onClose} onEdit={vi.fn()}/>);
        const dialog = screen.getByTestId('ea-eigenbeleg-detail-dialog');

        const dismissals = within(dialog).getAllByRole('button', {name: 'Schließen'});
        expect(dismissals).toHaveLength(1);
        expect(dismissals[0]).toHaveClass('btn-circle');
        expect(dismissals[0]).toHaveTextContent('✕');
        expect(within(dialog).getAllByRole('button', {name: 'Bearbeiten'})).toHaveLength(1);

        await user.click(dismissals[0]);
        expect(onClose).toHaveBeenCalledTimes(1);
    });
});
