import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EaSettings, EaSummary, EaSvPreparedBooking } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaOverviewPanel from '../EaOverviewPanel';

const summary: EaSummary = {
    year: 2026,
    entry_count: 2,
    asset_count: 1,
    income_cents: 100000,
    expense_cents: 10000,
    afa_cents: 5000,
    profit_cents: 85000,
};

function settings(overrides: Partial<EaSettings> = {}): EaSettings {
    return {
        business_year: 2026,
        default_business_share: 100,
        sv_mode: 'gsvg',
        kleinunternehmer: false,
        ...overrides,
    };
}

function renderPanel(
    value: EaSettings,
    override: Partial<EaSummary> = {},
    onPrepareSvBooking?: (prepared: EaSvPreparedBooking) => void,
) {
    return renderWithProviders(
        <EaOverviewPanel summary={{...summary, ...override}} settings={value} isLoading={false} error={undefined}
            onRetry={vi.fn()} onPrepareSvBooking={onPrepareSvBooking}/>,
    );
}

/**
 * #240/#235: Die Filterwerte entstehen aus einer Menge von Namen. Der
 * Standard-`.sort()` wäre Codepoint-Reihenfolge und stellte `Ä` hinter `Z`;
 * geprüft wird die deutsche, case-insensitive Reihenfolge.
 */
describe('EaOverviewPanel Filter-Reihenfolge (#240)', () => {
    it('sortiert Kunden und Projekte deutsch statt nach Codepoint', () => {
        renderPanel(settings(), {
            by_customer: [
                {customer: 'Zimmerei', project: 'Zubau', revenue_cents: 100, cost_cents: 0, margin_cents: 100},
                {customer: 'Ärztebund', project: 'Ordination', revenue_cents: 100, cost_cents: 0, margin_cents: 100},
                {customer: 'Ordination', project: 'Ärztehaus', revenue_cents: 100, cost_cents: 0, margin_cents: 100},
            ],
        });

        const customerOptions = Array.from(
            (screen.getByLabelText('Kunde') as HTMLSelectElement).options,
        ).map((option) => option.value).filter((value) => value !== '');
        expect(customerOptions).toEqual(['Ärztebund', 'Ordination', 'Zimmerei']);

        const projectOptions = Array.from(
            (screen.getByLabelText('Projekt') as HTMLSelectElement).options,
        ).map((option) => option.value).filter((value) => value !== '');
        expect(projectOptions).toEqual(['Ärztehaus', 'Ordination', 'Zubau']);
    });
});

// MS-09/MS-06/#452: die Jahreskarte summiert die `business_amount_cents`
// aller Ausgaben-Buchungen — AfA-Buchungen eingeschlossen; die AfA aus dem
// Anlagenverzeichnis steht zusätzlich auf der eigenen Karte — und die
// Panel-Aktionen halten 44 px auf Touch.
describe('EaOverviewPanel Ausgaben-Definition und Touch-Ziele (MS-06/MS-09)', () => {
    it('beschriftet die Ausgabenkarte als betrieblich und hebt Filter auf 44 px', () => {
        renderPanel(settings());

        expect(screen.getByText('Ausgaben betrieblich')).toBeVisible();
        expect(screen.getByLabelText('Kunde')).toHaveClass('min-h-11');
        expect(screen.getByLabelText('SV-Modus')).toHaveClass('min-h-11');
    });
});

describe('EaOverviewPanel Gewinn-Karte (F1)', () => {
    function profitCardValue(pattern: RegExp) {
        const card = screen.getByText('Gewinn').parentElement as HTMLElement;
        return within(card).getByText(pattern);
    }

    it('renders a negative yearly profit in error-strong instead of primary', () => {
        renderPanel(settings(), {profit_cents: -15000});

        const profit = profitCardValue(/-150,00\s€/);
        expect(profit).toHaveClass('text-error-strong');
        expect(profit).not.toHaveClass('text-primary');
        expect(profit).not.toHaveClass('text-success-strong');
    });

    it('renders a positive yearly profit in success-strong', () => {
        renderPanel(settings(), {profit_cents: 85000});

        const profit = profitCardValue(/850,00\s€/);
        expect(profit).toHaveClass('text-success-strong');
        expect(profit).not.toHaveClass('text-primary');
    });

    it('renders a zero yearly profit neutral', () => {
        renderPanel(settings(), {profit_cents: 0});

        const profit = profitCardValue(/^0,00\s€$/);
        expect(profit).toHaveClass('text-base-content');
        expect(profit).not.toHaveClass('text-primary');
        expect(profit).not.toHaveClass('text-success-strong');
        expect(profit).not.toHaveClass('text-error-strong');
    });
});

describe('EaOverviewPanel settings labels', () => {
    it('shows the catalogued German Ja/Nein label for Kleinunternehmer', () => {
        renderPanel(settings({kleinunternehmer: true}));

        expect(screen.getByText(/Kleinunternehmer: Ja/)).toBeVisible();
        expect(screen.queryByText(/Kleinunternehmer: true/)).not.toBeInTheDocument();
    });

    it('shows the catalogued German Nein label when Kleinunternehmer is false', () => {
        renderPanel(settings({kleinunternehmer: false}));

        expect(screen.getByText(/Kleinunternehmer: Nein/)).toBeVisible();
        expect(screen.queryByText(/Kleinunternehmer: false/)).not.toBeInTheDocument();
    });

    it('shows the catalogued phrase for uv_only without uppercasing it', () => {
        renderPanel(settings({sv_mode: 'uv_only'}));

        expect(screen.getByText(/Sozialversicherung: nur Unfallversicherung/)).toBeVisible();
        expect(screen.queryByText(/UV_ONLY/)).not.toBeInTheDocument();
    });

    it('shows catalogue-backed uppercase abbreviations for the SV mode codes', () => {
        renderPanel(settings({sv_mode: 'fsvg'}));

        expect(screen.getByText(/Sozialversicherung: FSVG/)).toBeVisible();
    });

    it('reminds of the real 9225 booking when a quarter is open (Portal #58)', () => {
        renderPanel(settings(), {
            sv_reminder: {
                target_per_quarter_cents: 3800,
                quarters: [
                    {quarter: 1, booked_cents: 0, done: false},
                    {quarter: 2, booked_cents: 3800, done: true},
                    {quarter: 3, booked_cents: 0, done: false},
                    {quarter: 4, booked_cents: 0, done: false},
                ],
                open_quarters: [1, 3, 4],
                message: '⚠ Sozialversicherung: noch keine ausreichende 9225-Buchung für Q1, Q3, Q4 2026. Bitte als Ausgabe mit KZ 9225 erfassen.',
            },
        });

        expect(screen.getByRole('status')).toHaveTextContent('Q1, Q3, Q4 2026');
        expect(screen.getByRole('status')).toHaveTextContent('KZ 9225');
    });

    it('shows no reminder when every quarter is booked', () => {
        renderPanel(settings(), {
            sv_reminder: {
                target_per_quarter_cents: 3800,
                quarters: [1, 2, 3, 4].map((quarter) => ({quarter, booked_cents: 3800, done: true})),
                open_quarters: [],
                message: null,
            },
        });

        expect(screen.queryByText(/Sozialversicherung: noch keine/)).not.toBeInTheDocument();
    });

    it('marks a missing Q2 as „fehlt" and prepares the booking draft (#179)', async () => {
        const user = userEvent.setup();
        const onPrepare = vi.fn();
        const prepared: EaSvPreparedBooking = {
            quarter: 2,
            year: 2026,
            month: 6,
            direction: 'expense',
            kz: '9225',
            amount_cents: 48192,
            business_share: 100,
        };

        renderPanel(settings(), {
            sv_reminder: {
                target_per_quarter_cents: 3885,
                quarters: [
                    {quarter: 1, booked_cents: 0, done: false, status: 'missing'},
                    {quarter: 2, booked_cents: 0, done: false, status: 'missing'},
                    {quarter: 3, booked_cents: 0, done: false, status: 'missing'},
                    {quarter: 4, booked_cents: 0, done: false, status: 'missing'},
                ],
                open_quarters: [2],
                message: '⚠ Sozialversicherung: noch keine ausreichende 9225-Buchung für Q2 2026.',
                prepared_booking: prepared,
            },
        }, onPrepare);

        expect(screen.getByTestId('ea-sv-missing')).toHaveTextContent('fehlt');
        expect(screen.getByTestId('ea-sv-missing')).toHaveTextContent('Sozialversicherung Q2 2026');

        await user.click(screen.getByRole('button', {name: 'SV-Buchung vorbereiten'}));

        expect(onPrepare).toHaveBeenCalledWith(prepared);
        // Der Entwurf bucht nichts: kein Save-Aufruf, keine Mutation.
        expect(screen.getByRole('button', {name: 'SV-Buchung vorbereiten'})).toBeVisible();
    });

    it('shows no prepared-booking button without a server-side draft (#179)', () => {
        renderPanel(settings(), {
            sv_reminder: {
                target_per_quarter_cents: 3885,
                quarters: [1, 2, 3, 4].map((quarter) => ({
                    quarter,
                    booked_cents: 0,
                    done: false,
                    status: 'missing' as const,
                })),
                open_quarters: [2],
                message: '⚠ Sozialversicherung: noch keine ausreichende 9225-Buchung für Q2 2026.',
                prepared_booking: null,
            },
        }, vi.fn());

        expect(screen.getByTestId('ea-sv-missing')).toHaveTextContent('fehlt');
        expect(screen.queryByRole('button', {name: 'SV-Buchung vorbereiten'})).not.toBeInTheDocument();
    });

    // #402/Item 12: eine Teilbuchung, die die berechnete Quartals-SV bereits
    // deckt, lässt den Server keinen Entwurf mehr bauen (Rest 0 ct →
    // `prepared_booking: null`) — die Mahnung bleibt, aber kein
    // Doppelbuchungs-Knopf mit 0,00 €.
    it('bietet nach einer deckenden Teilbuchung keinen Entwurf mit 0,00 € an (#402)', () => {
        renderPanel(settings(), {
            sv_reminder: {
                target_per_quarter_cents: 3885,
                quarters: [
                    {quarter: 1, booked_cents: 3885, done: true, status: 'missing'},
                    {quarter: 2, booked_cents: 2000, done: false, status: 'missing'},
                    {quarter: 3, booked_cents: 3885, done: true, status: 'missing'},
                    {quarter: 4, booked_cents: 3885, done: true, status: 'missing'},
                ],
                open_quarters: [2],
                message: '⚠ Sozialversicherung: noch keine ausreichende 9225-Buchung für Q2 2026.',
                prepared_booking: null,
            },
        }, vi.fn());

        expect(screen.getByRole('status')).toHaveTextContent('Q2 2026');
        expect(screen.getByTestId('ea-sv-missing')).toHaveTextContent('Sozialversicherung Q2 2026');
        expect(screen.queryByRole('button', {name: 'SV-Buchung vorbereiten'})).not.toBeInTheDocument();
    });
});

// MS-20: Lade- und Fehlerzweige sind mit Retry-Verdrahtung gepinnt.
describe('EaOverviewPanel Lade- und Fehlerzustand (MS-20)', () => {
    it('zeigt den Ladezustand mit deutschem Text', () => {
        renderWithProviders(
            <EaOverviewPanel summary={undefined} settings={undefined} isLoading={true} error={undefined} onRetry={vi.fn()}/>,
        );

        expect(screen.getByRole('status')).toHaveTextContent('Übersicht wird geladen …');
    });

    it('zeigt den Fehlerzustand und ruft den Retry beim Klick (MS-20)', async () => {
        const onRetry = vi.fn();
        renderWithProviders(
            <EaOverviewPanel summary={undefined} settings={undefined} isLoading={false} error={new Error('offline')} onRetry={onRetry}/>,
        );

        expect(screen.getByRole('alert')).toHaveTextContent('Übersicht nicht verfügbar');
        await userEvent.click(screen.getByRole('button', {name: 'Erneut laden'}));
        expect(onRetry).toHaveBeenCalledTimes(1);
    });
});
