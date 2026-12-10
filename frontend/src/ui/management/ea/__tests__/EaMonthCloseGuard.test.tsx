import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { closeEaMonth, useEaMonth, type EaMonthData } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaMonthPanel from '../EaMonthPanel';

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
    return {...actual, useEaMonth: vi.fn(), closeEaMonth: vi.fn()};
});

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

const SIGNED_PDF_MISSING = 'Der Monat 05/2026 kann erst abgeschlossen werden, wenn die signierte PDF-Fassung hochgeladen ist. Erzeugen Sie den Monatsbericht als PDF, lassen Sie ihn extern signieren und laden Sie die signierte Fassung wieder hoch.';

const base: EaMonthData = {
    year: 2026,
    month: 5,
    lines: [],
    totals: {income_cents: 0, expense_cents: 0, warehouse_cents: 0, vat_cents: 0, hours_minutes: 0},
    checks: [],
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
    income_tax: {profit_cents: 0, tax_cents: 0},
    report: {status: 'open', closed_at: null},
    signature: {status: 'signed', provider: 'Signaturdienst', is_test: false, signed_pdf: true},
    close: {allowed: true, blockers: []},
};

function renderPanel(data: EaMonthData) {
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>(data));
    return renderWithProviders(<EaMonthPanel year={2026} month={5} onMonthChange={vi.fn()}/>);
}

/**
 * D-124: der echte Abschluss tritt nach dem Upload der signierten
 * Monatsfassung ein. Die Ansicht bietet „Monat abschließen" erst an, wenn die
 * API den Monat freigibt, und nennt den Grund auf Deutsch.
 */
describe('EaMonthPanel · Abschluss-Guard (D-124)', () => {
    beforeEach(() => {
        confirmMock.mockReset();
        vi.mocked(closeEaMonth).mockReset();
    });

    it('sperrt den Abschluss ohne signierte PDF-Fassung und nennt den Grund', () => {
        renderPanel({
            ...base,
            signature: {...base.signature, signed_pdf: false},
            close: {allowed: false, blockers: [{code: 'SIGNED_PDF', message: SIGNED_PDF_MISSING}]},
        });

        const close = screen.getByTestId('ea-month-close');
        expect(close).toBeDisabled();
        expect(screen.getByTestId('ea-month-close-blocked')).toHaveTextContent(SIGNED_PDF_MISSING);
        expect(screen.queryByText(/Der Monat ist abgeschlossen/)).not.toBeInTheDocument();
    });

    it('gibt den Abschluss frei, sobald die signierte Fassung vorliegt', () => {
        renderPanel(base);

        expect(screen.getByTestId('ea-month-close')).toBeEnabled();
        expect(screen.queryByTestId('ea-month-close-blocked')).not.toBeInTheDocument();
    });

    it('sperrt den Abschluss bei einer fehlgeschlagenen Prüfung (D-118)', () => {
        const message = 'Offene Prüfung WEB: ⚠ Wareneingang ohne zugeordneten Lieferschein. 💡 Bitte den Wareneingang im WEB-Panel erfassen und zuordnen.';
        renderPanel({
            ...base,
            close: {allowed: false, blockers: [{code: 'WEB', message}]},
        });

        expect(screen.getByTestId('ea-month-close')).toBeDisabled();
        expect(screen.getByTestId('ea-month-close-blocked')).toHaveTextContent(message);
    });

    it('weist eine Einnahme ohne Belegnummer als Warnung aus und sperrt den Abschluss', () => {
        const receiptWarning = '⚠ Belegnummer fehlt.';
        const blocker = 'Offene Prüfung RECEIPT: Belegnummer fehlt. Bitte eine Belegnummer vergeben, damit der Beleg zuordenbar bleibt.';
        renderPanel({
            ...base,
            lines: [{
                type: 'E',
                day: 5,
                description: 'Honorar',
                amount_cents: 10000,
                business_amount_cents: 10000,
                vat_kind: null,
                receipt_no: null,
                warnings: [receiptWarning],
                hints: ['💡 Bitte eine Belegnummer vergeben, damit der Beleg zuordenbar bleibt.'],
            }],
            close: {allowed: false, blockers: [{code: 'RECEIPT', message: blocker}]},
        });

        expect(screen.getByTestId('ea-month-line-receipt')).toHaveTextContent('—');
        expect(screen.getByText(receiptWarning)).toBeInTheDocument();
        expect(screen.getByTestId('ea-month-close')).toBeDisabled();
        expect(screen.getByTestId('ea-month-close-blocked')).toHaveTextContent(blocker);
    });

    it('zeigt den Abschluss-Grund nicht mehr, wenn der Monat bereits geschlossen ist', () => {
        renderPanel({
            ...base,
            report: {status: 'closed', closed_at: '2026-05-31T00:00:00+02:00'},
        });

        expect(screen.queryByTestId('ea-month-close')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-reopen')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-close-blocked')).not.toBeInTheDocument();
    });

    // MS-08: `allowed=false` ohne Blocker (älterer Cache) darf den Knopf nicht
    // stumm deaktivieren — Fallback-Text, per aria-describedby verknüpft, und
    // die Statusleiste steht unter der Überschrift statt am Panel-Ende.
    it('nennt auch ohne Blocker einen Grund und verknüpft ihn mit dem Knopf (MS-08)', () => {
        renderPanel({...base, close: {allowed: false, blockers: []}});

        const close = screen.getByTestId('ea-month-close');
        const blocked = screen.getByTestId('ea-month-close-blocked');
        expect(close).toBeDisabled();
        expect(close).toHaveAttribute('aria-describedby', blocked.id);
        expect(blocked).toHaveTextContent(/kann derzeit nicht abgeschlossen werden/);
        expect(close).toHaveClass('min-h-11', 'md:min-h-0');
        const bar = screen.getByTestId('ea-month-close-bar');
        expect(bar.compareDocumentPosition(screen.getByText('Zeilen des Monats')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    // MS-12: während des Abschlusses zeigt der Knopf den Arbeitszustand.
    it('zeigt beim Abschließen einen Arbeitszustand am Knopf (MS-12)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        let resolveClose: (value: undefined) => void = () => undefined;
        vi.mocked(closeEaMonth).mockImplementationOnce(() => new Promise<undefined>((resolve) => {
            resolveClose = resolve;
        }));
        renderPanel(base);

        await user.click(screen.getByTestId('ea-month-close'));

        await waitFor(() => expect(closeEaMonth).toHaveBeenCalledWith({year: 2026, month: 5}));
        const close = screen.getByTestId('ea-month-close');
        expect(close).toBeDisabled();
        expect(close).toHaveAttribute('aria-busy', 'true');
        expect(close).toHaveTextContent(/Monat wird abgeschlossen/);

        resolveClose(undefined);
        await waitFor(() => expect(screen.getByTestId('ea-month-close')).toHaveTextContent('Monat abschließen'));
    });

    it('ersetzt den Abschluss-Guard bei einem dirty Monat durch den Berichtigungs-Hinweis (D-136)', () => {
        renderPanel({
            ...base,
            report: {status: 'open', dirty: true, closed_at: null},
            signature: {...base.signature, required: 'correction'},
            close: {allowed: false, blockers: [{code: 'SIGNED_PDF', message: SIGNED_PDF_MISSING}]},
        });

        expect(screen.queryByTestId('ea-month-close')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-close-blocked')).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-month-dirty-notice')).toBeVisible();
        expect(screen.getByTestId('ea-month-sign-correction')).toBeVisible();
    });
});
