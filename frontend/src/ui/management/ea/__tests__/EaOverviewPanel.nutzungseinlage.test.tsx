import { describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import type { EaSettings, EaSummary } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaOverviewPanel from '../EaOverviewPanel';

const settings: EaSettings = {
    business_year: 2026,
    default_business_share: 100,
    sv_mode: 'gsvg',
    kleinunternehmer: false,
};

function summary(overrides: Partial<EaSummary> = {}): EaSummary {
    return {
        year: 2026,
        entry_count: 2,
        asset_count: 1,
        income_cents: 100000,
        expense_cents: 10000,
        afa_cents: 5000,
        profit_cents: 85000,
        ...overrides,
    };
}

function renderPanel(value: EaSummary) {
    return renderWithProviders(
        <EaOverviewPanel summary={value} settings={settings} isLoading={false} error={undefined} onRetry={vi.fn()}/>,
    );
}

/**
 * #372: die automatische Nutzungseinlage gehört in die Gesamtjahr-Ansicht,
 * aber nicht in die AfA-Karten. Der Server liefert Cent, die Ansicht zeigt
 * deutschen Euro-Text.
 */
describe('EaOverviewPanel Nutzungseinlage (#372)', () => {
    it('renders the year total with a German label next to the unchanged AfA card', () => {
        renderPanel(summary({
            afa_card: {booking_cents: 4000, private_cents: 1000, residual_cents: 30000},
            nutzungseinlage_cents: 12345,
        }));

        const total = screen.getByTestId('ea-nutzungseinlage-total');
        expect(total).toHaveTextContent('Höhe der Nutzungseinlage');
        expect(total).toHaveTextContent('123,45 €');
        expect(screen.getByText('Betriebliche AfA')).toBeVisible();
        expect(screen.getByText('40,00 €')).toBeVisible();
    });

    it('shows zero euros when an older payload has no Nutzungseinlage total', () => {
        renderPanel(summary());

        expect(screen.getByTestId('ea-nutzungseinlage-total')).toHaveTextContent('0,00 €');
    });
});
