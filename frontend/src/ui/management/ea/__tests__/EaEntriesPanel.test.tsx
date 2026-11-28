import { describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { EaEntriesResponse, EaEntry } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaEntriesPanel from '../EaEntriesPanel';

const data: EaEntriesResponse = {
    entries: [
        {
            id: 1, year: 2026, month: 5, direction: 'expense', kind_type: 'Software',
            e1a_code: '9190', business_share: 60, amount_cents: 10000, business_amount_cents: 6000,
            vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: null, note: null,
            checks: [{code: 'BE-ART', ok: false, message: 'Beleg fehlt', hint: 'Ergänzen Sie den Beleg im Tab Belege.'}],
        },
        {
            id: 2, year: 2026, month: 6, direction: 'income', kind_type: 'Dienstleistung',
            e1a_code: '9040', business_share: 100, amount_cents: 25000, business_amount_cents: 25000,
            vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'R-1',
            external_id: 'invoice:R-1', correctable: true, note: null,
            checks: [],
        },
    ],
    totals: {income_cents: 25000, expense_cents: 10000},
};

function renderPanel(response: EaEntriesResponse = data) {
    return renderWithProviders(
        <EaEntriesPanel
            data={response}
            isLoading={false}
            error={undefined}
            onRetry={() => {}}
            onCreateExpense={() => {}}
            onCreateIncome={() => {}}
            onCreateInvoice={() => {}}
            onCorrect={() => {}}
        />,
    );
}

/** #88: one income booking with a receipt, the base for the correction cases. */
const incomeEntry = (overrides: Partial<EaEntry> = {}): EaEntry => ({
    id: 10, year: 2026, month: 6, direction: 'income', kind_type: 'Dienstleistung',
    e1a_code: '9040', business_share: 100, amount_cents: 25000, business_amount_cents: 25000,
    vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: 'R-9',
    note: null, checks: [],
    ...overrides,
});

function renderIncomePanel(overrides: Partial<EaEntry>) {
    return renderPanel({
        entries: [incomeEntry(overrides)],
        totals: {income_cents: 25000, expense_cents: 0},
    });
}

const correctionButtons = () => screen.queryAllByRole('button', {name: 'Korrektur'});

describe('EaEntriesPanel', () => {
    it('renders one mobile card per entry with the same values and labels as the table', () => {
        renderPanel();

        expect(document.getElementById('ea-buchungen')).toBeInTheDocument();
        const cards = screen.getAllByRole('article');
        expect(cards).toHaveLength(2);

        const first = within(cards[0]!);
        expect(first.getByRole('heading', {name: 'Mai'})).toBeVisible();
        expect(first.getByText('Ausgabe')).toBeVisible();
        expect(first.getByText('Software')).toBeVisible();
        expect(first.getByText(/100,00/)).toBeVisible();
        expect(first.getByText('60 %')).toBeVisible();
        expect(first.getByText(/60,00/)).toBeVisible();
        expect(first.getByText('Beleg fehlt')).toBeVisible();

        const second = within(cards[1]!);
        expect(second.getByRole('heading', {name: 'Juni'})).toBeVisible();
        expect(second.getByText('Einnahme')).toBeVisible();
        expect(second.getByText('Dienstleistung')).toBeVisible();

        const table = within(screen.getByRole('table'));
        expect(table.getByText('Mai')).toBeVisible();
        expect(table.getByText('Juni')).toBeVisible();
        expect(table.getByText('60 %')).toBeVisible();
        expect(table.getByText(/100,00/)).toBeVisible();
        expect(table.getByText('Beleg fehlt')).toBeVisible();
        expect(table.getByText('R-1')).toBeVisible();
    });

    it('offers one button per booking type and no generic booking button', () => {
        renderPanel();
        expect(screen.getByRole('button', {name: '+ Ausgabe'})).toBeVisible();
        expect(screen.getByRole('button', {name: '+ Einnahme'})).toBeVisible();
        expect(screen.getByRole('button', {name: 'Rechnung erstellen'})).toBeVisible();
        expect(screen.queryByRole('button', {name: '+ Buchung'})).not.toBeInTheDocument();
    });

    it('offers a contextual correction only for an income booking with a receipt', () => {
        renderPanel();
        const corrections = screen.getAllByRole('button', {name: 'Korrektur'});
        // One action in the mobile card and one in the desktop table of entry 2.
        expect(corrections).toHaveLength(2);
    });

    it('shows no correction for a manual income even with a receipt (#88)', () => {
        // No invoice external id and the server says not correctable: the
        // shared receipt text alone must not offer a correction.
        renderIncomePanel({receipt_no: 'R-9', correctable: false});

        expect(correctionButtons()).toHaveLength(0);
    });

    it('shows the correction for a taken-over invoice from the server flag (#88)', () => {
        renderIncomePanel({receipt_no: 'R-2', external_id: 'invoice:R-2', correctable: true});

        // One action in the mobile card and one in the desktop table.
        expect(correctionButtons()).toHaveLength(2);
    });

    it('falls back to the invoice external id for a legacy response without the flag (#88)', () => {
        renderIncomePanel({receipt_no: 'R-3', external_id: 'invoice:R-3'});

        expect(correctionButtons()).toHaveLength(2);
    });

    it('prefers the server-derived flag over the external id prefix (#88)', () => {
        // A server answer that marks a non-`invoice:` row correctable wins over
        // the fallback heuristic.
        renderIncomePanel({receipt_no: 'R-4', external_id: 'manual:R-4', correctable: true});

        expect(correctionButtons()).toHaveLength(2);
    });

    it('shows the cards only on mobile and the table only from md upwards', () => {
        const {container} = renderPanel();

        const mobile = container.querySelector('.md\\:hidden');
        const desktop = container.querySelector('.hidden.md\\:block');
        expect(mobile).not.toBeNull();
        expect(desktop).not.toBeNull();
        expect(mobile).toContainElement(screen.getAllByRole('article')[0]!);
        expect(desktop).toContainElement(screen.getByRole('table'));
    });

    it('keeps the loading and error states unchanged', () => {
        const {unmount} = renderWithProviders(
            <EaEntriesPanel data={undefined} isLoading error={undefined} onRetry={() => {}}
                onCreateExpense={() => {}} onCreateIncome={() => {}} onCreateInvoice={() => {}} onCorrect={() => {}} />,
        );
        expect(screen.getByRole('status')).toHaveTextContent('Buchungen werden geladen …');
        unmount();

        renderWithProviders(
            <EaEntriesPanel data={undefined} isLoading={false} error={new Error('boom')}
                onRetry={vi.fn()} onCreateExpense={() => {}} onCreateIncome={() => {}}
                onCreateInvoice={() => {}} onCorrect={() => {}} />,
        );
        expect(screen.getByRole('alert')).toHaveTextContent('Die Buchungen konnten nicht geladen werden.');
    });
});
