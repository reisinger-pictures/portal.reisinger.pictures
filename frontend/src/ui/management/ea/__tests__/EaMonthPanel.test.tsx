import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { closeEaMonth, useEaMonth, type EaMonthData } from '../../../../logic/useEa';
import { renderWithProviders } from '../../../../test-setup';
import EaMonthPanel from '../EaMonthPanel';

const {confirmMock, signCorrectionMock} = vi.hoisted(() => ({
    confirmMock: vi.fn(),
    signCorrectionMock: vi.fn(),
}));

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

/** Mirrors the complete SV key set returned by the month endpoint (YearTables). */
const monthData: EaMonthData = {
    year: 2026,
    month: 5,
    lines: [],
    totals: {income_cents: 0, expense_cents: 0, warehouse_cents: 0, vat_cents: 0, hours_minutes: 0},
    checks: [],
    social_insurance: {
        amounts_cents: {
            max_bgl: 808500,
            kv_min: 3747,
            gsvg_pv_min: 10195,
            fsvg_pv_min: 11022,
            gsvg_ns_pv_min: 10195,
            uv_pauschale: 1295,
        },
        rates_per_10000: {
            kv_satz: 680,
            gsvg_pv_satz: 1850,
            fsvg_pv_satz: 2000,
            svs_satz: 153,
        },
    },
    income_tax: {profit_cents: 85000, tax_cents: 0},
    report: {status: 'open', dirty: false, closed_at: null},
    signature: {status: 'none', provider: null, is_test: false, signed_pdf: true, required: 'initial'},
    // D-124: die Vorbedingung des Abschlusses kommt aus der API; die Tests zur
    // Bestätigung laufen im freigegebenen Zustand.
    close: {allowed: true, blockers: []},
};

const amountLabels = [
    'Maximale Beitragsgrundlage',
    'Krankenversicherung Mindestbeitrag',
    'Mindestbeitrag Pensionsversicherung GSVG',
    'Mindestbeitrag Pensionsversicherung FSVG',
    'Mindestbeitrag Pensionsversicherung GSVG (Neue Selbständige)',
    'Unfallversicherung Pauschale',
];

const rateLabels = [
    'Krankenversicherungssatz',
    'Pensionsversicherungssatz GSVG',
    'Pensionsversicherungssatz FSVG',
    'Satz der Selbständigenvorsorge',
];

const rawKeys = [
    'max_bgl', 'kv_min', 'gsvg_pv_min', 'fsvg_pv_min', 'gsvg_ns_pv_min', 'uv_pauschale',
    'kv_satz', 'gsvg_pv_satz', 'fsvg_pv_satz', 'svs_satz',
];

function renderPanel(data: EaMonthData = monthData) {
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>(data));
    return renderWithProviders(<EaMonthPanel year={2026} month={5} onMonthChange={vi.fn()}
                                             onSignCorrection={signCorrectionMock}/>);
}

describe('EaMonthPanel social-insurance labels', () => {
    it('shows catalogued German labels instead of raw amount and rate keys', () => {
        renderPanel();

        for (const label of [...amountLabels, ...rateLabels]) {
            expect(screen.getByText(label)).toBeVisible();
        }
        for (const key of rawKeys) {
            expect(screen.queryByText(key)).not.toBeInTheDocument();
        }
    });

    it('uses the generic catalogued label for an unknown key', () => {
        renderPanel({
            ...monthData,
            social_insurance: {
                amounts_cents: {some_new_key: 100},
                rates_per_10000: {brand_new_rate: 100},
            },
        });

        expect(screen.getAllByText('Sonstiger Wert')).toHaveLength(2);
        expect(screen.queryByText('some_new_key')).not.toBeInTheDocument();
        expect(screen.queryByText('brand_new_rate')).not.toBeInTheDocument();
    });
});

// #164: `badge-success badge-outline` painted the pale fill token as the label
// colour (1.99:1 on white). The pills are filled now, so the label is
// success-content / warning-content on the fill (5.04:1 / 5.22:1).
describe('EaMonthPanel check pills', () => {
    it('zeigt Prüf-Chips gefüllt statt als Outline-Chips (#164)', () => {
        renderPanel({
            ...monthData,
            checks: [
                {code: 'CHECK-OK', ok: true, message: 'Alle Zeilen vollständig', hint: ''},
                {code: 'CHECK-WARN', ok: false, message: 'Beleg fehlt', hint: 'Beleg ergänzen.'},
            ],
        });

        const ok = screen.getByText('OK');
        expect(ok).toHaveClass('badge', 'badge-success');
        expect(ok).not.toHaveClass('badge-outline');

        const warn = screen.getByText('Prüfen');
        expect(warn).toHaveClass('badge', 'badge-warning');
        expect(warn).not.toHaveClass('badge-outline');
    });

    it('kennzeichnet den Hinweis zu einem OK als informativ (#255)', () => {
        renderPanel({
            ...monthData,
            checks: [
                {code: 'CHECK-OK', ok: true, message: 'E1A/E1B aufgeteilt', hint: 'Bitte E1B-Kennzahlen prüfen.'},
                {code: 'CHECK-WARN', ok: false, message: 'Beleg fehlt', hint: 'Beleg ergänzen.'},
            ],
        });

        const okItem = screen.getByText('E1A/E1B aufgeteilt').closest('li');
        expect(okItem).not.toBeNull();
        expect(within(okItem as HTMLElement).getByText('Hinweis (informativ):')).toBeVisible();

        const warnItem = screen.getByText('Beleg fehlt').closest('li');
        expect(warnItem).not.toBeNull();
        expect(within(warnItem as HTMLElement).queryByText('Hinweis (informativ):')).not.toBeInTheDocument();
    });
});

describe('EaMonthPanel status values', () => {
    it('translates the default open/none statuses to German', () => {
        renderPanel();

        expect(screen.getByText(/Status: offen · Signatur: keine/)).toBeVisible();
        expect(screen.queryByText('Status: open · Signatur: none')).not.toBeInTheDocument();
        expect(screen.queryByText(/\bopen\b/)).not.toBeInTheDocument();
        expect(screen.queryByText(/\bnone\b/)).not.toBeInTheDocument();
    });

    it('translates closed/signed statuses to German', () => {
        renderPanel({
            ...monthData,
            report: {status: 'closed', closed_at: '2026-05-31T00:00:00+02:00'},
            signature: {status: 'signed', provider: 'Test', is_test: true},
        });

        expect(screen.getByText(/Status: abgeschlossen · Signatur: vorhanden/)).toBeVisible();
        expect(screen.queryByText(/\bclosed\b/)).not.toBeInTheDocument();
        expect(screen.queryByText(/\bsigned\b/)).not.toBeInTheDocument();
    });

    it.each([
        ['pending', 'ausstehend'],
        ['failed', 'fehlgeschlagen'],
    ])('translates signature status %s to the German label %s', (status, expected) => {
        renderPanel({...monthData, signature: {...monthData.signature, status}});

        expect(screen.getByText(new RegExp(`Signatur: ${expected}`))).toBeVisible();
        expect(screen.queryByText(new RegExp(`\\b${status}\\b`))).not.toBeInTheDocument();
    });

    it('rendert den Kopfhinweis aus der API (EUE-116)', () => {
        const hint = '💡 Rechenaufwendige Kalkulation: Bitte nach Verwendung wieder auf OFF setzten!';
        renderPanel({...monthData, hint});

        expect(screen.getByText(hint)).toBeVisible();
    });

    it('lässt den Kopfhinweis weg, wenn die API ihn nicht liefert (EUE-116)', () => {
        renderPanel();

        expect(screen.queryByText(/Rechenaufwendige Kalkulation/)).not.toBeInTheDocument();
    });
});

describe('EaMonthPanel Monatsabschluss (D-97, #94, D-136)', () => {
    beforeEach(() => {
        confirmMock.mockReset();
        signCorrectionMock.mockReset();
        vi.mocked(closeEaMonth).mockReset();
    });

    const closedData: EaMonthData = {
        ...monthData,
        report: {status: 'closed', dirty: false, closed_at: '2026-05-31T00:00:00+02:00'},
        signature: {status: 'signed', provider: 'Signaturdienst', is_test: false, required: 'initial'},
    };

    const dirtyData: EaMonthData = {
        ...closedData,
        // D-136: der Monat ist wieder offen, aber dirty; die historisch
        // signierte PDF bleibt als Nachweis erhalten.
        report: {status: 'open', dirty: true, closed_at: null},
        signature: {...closedData.signature, required: 'correction'},
    };

    it('schließt den Monat erst nach einer Bestätigung', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        renderPanel();

        await user.click(screen.getByTestId('ea-month-close'));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Monat abschließen?',
            confirmColor: 'error',
        }));
        expect(confirmMock.mock.calls[0][0].message).toMatch(/Mai 2026/);
        expect(closeEaMonth).not.toHaveBeenCalled();
    });

    it('schließt den Monat nach bestätigter Rückfrage', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        vi.mocked(closeEaMonth).mockResolvedValue(undefined);
        renderPanel();

        await user.click(screen.getByTestId('ea-month-close'));

        await waitFor(() => expect(closeEaMonth).toHaveBeenCalledWith({year: 2026, month: 5}));
        expect(screen.getByRole('status')).toHaveTextContent(/abgeschlossen/);
    });

    it('bietet für einen geschlossenen Monat weder Abschluss noch Wiederöffnen an', () => {
        renderPanel(closedData);

        expect(screen.queryByTestId('ea-month-reopen')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-close')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-sign-correction')).not.toBeInTheDocument();
        expect(screen.getByText(/Der Monat ist abgeschlossen/)).toBeVisible();
    });

    it('bietet für einen offenen Monat den Abschluss, aber kein Wiederöffnen an', () => {
        renderPanel();

        expect(screen.getByTestId('ea-month-close')).toBeVisible();
        expect(screen.queryByTestId('ea-month-reopen')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-sign-correction')).not.toBeInTheDocument();
    });

    it('zeigt bei einem dirty Monat „Änderungen nach Signatur" und bietet die Berichtigung statt des Abschlusses an', () => {
        renderPanel(dirtyData);

        expect(screen.getByText(/Status: Änderungen nach Signatur · Signatur: vorhanden/)).toBeVisible();
        expect(screen.getByTestId('ea-month-sign-correction')).toHaveTextContent('Berichtigung signieren');
        expect(screen.getByTestId('ea-month-dirty-notice')).toHaveTextContent(/historisch signierte PDF bleibt/);
        expect(screen.queryByTestId('ea-month-close')).not.toBeInTheDocument();
        expect(screen.queryByTestId('ea-month-reopen')).not.toBeInTheDocument();
    });

    it('öffnet beim Klick auf „Berichtigung signieren" den Signierweg, ohne den Monat zu schließen', async () => {
        const user = userEvent.setup();
        renderPanel(dirtyData);

        await user.click(screen.getByTestId('ea-month-sign-correction'));

        expect(signCorrectionMock).toHaveBeenCalledOnce();
        expect(confirmMock).not.toHaveBeenCalled();
        expect(vi.mocked(closeEaMonth)).not.toHaveBeenCalled();
    });

    it('erkennt die Berichtigung auch ohne dirty-Flag an signature.required', () => {
        renderPanel({
            ...monthData,
            signature: {...monthData.signature, required: 'correction'},
        });

        expect(screen.getByTestId('ea-month-sign-correction')).toBeVisible();
        expect(screen.queryByTestId('ea-month-close')).not.toBeInTheDocument();
    });

    it('behandelt einen älteren Cache ohne dirty/required als ersten Signierlauf', () => {
        renderPanel({
            ...monthData,
            report: {status: 'open', closed_at: null},
            signature: {status: 'none', provider: null, is_test: false},
        });

        expect(screen.getByText(/Status: offen · Signatur: keine/)).toBeVisible();
        expect(screen.getByTestId('ea-month-close')).toBeVisible();
        expect(screen.queryByTestId('ea-month-sign-correction')).not.toBeInTheDocument();
    });

    it('nennt bei unvollständiger Beleglage die fehlenden Belegnummern (#129)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        const message = 'Der Monat 05/2026 ist unvollständig: 2 Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor dem Monatsabschluss.';
        vi.mocked(closeEaMonth).mockRejectedValue(Object.assign(
            new Error('Unvollständige Beleglage: 2 Beleg(e) ohne Dokument.'),
            {
                status: 422,
                info: {
                    message,
                    error: 'Unvollständige Beleglage: 2 Beleg(e) ohne Dokument.',
                    missing_receipts: ['R-1', 'R-2'],
                    count: 2,
                },
            },
        ));
        renderPanel();

        await user.click(screen.getByTestId('ea-month-close'));

        const alert = await screen.findByTestId('ea-month-close-error');
        expect(alert).toHaveTextContent(message);
        expect(alert).toHaveTextContent('Fehlende Belege: R-1, R-2');
        expect(alert).not.toHaveTextContent('Der Monat konnte nicht abgeschlossen werden');
        expect(screen.queryByRole('status')).not.toBeInTheDocument();
    });

    it('fällt bei einem Abschlussfehler ohne Belegdaten auf den generischen Satz zurück', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(true);
        vi.mocked(closeEaMonth).mockRejectedValue(new Error('nope'));
        renderPanel();

        await user.click(screen.getByTestId('ea-month-close'));

        const alert = await screen.findByTestId('ea-month-close-error');
        expect(alert).toHaveTextContent(
            'Der Monat konnte nicht abgeschlossen werden. Prüfen Sie die Hinweise oben und versuchen Sie es erneut.',
        );
        expect(alert).not.toHaveTextContent('Fehlende Belege:');
    });
});

/** #253: the expense tile and the BA-ART check must show the same journal figure. */
describe('EaMonthPanel Ausgaben-Kachel (#253)', () => {
    it('zeigt den Journalbetrag einschließlich AfA statt der A-Summe', () => {
        renderPanel({
            ...monthData,
            totals: {...monthData.totals, expense_cents: 2000, journal_expense_cents: 3500},
        });

        const tile = screen.getByTestId('ea-month-total-expense');
        // MS-09/#452: die Kachel zeigt den Journalbetrag (inkl. AfA) — eine
        // andere Größe als die „Ausgaben betrieblich“-Summe aller
        // Ausgaben-Buchungen in Monatsübersicht und Jahresübersicht; das
        // Label sagt es.
        expect(screen.getByText('Ausgaben inkl. AfA')).toBeVisible();
        expect(tile).toHaveTextContent(/35,00/);
        expect(tile).not.toHaveTextContent(/20,00/);
    });
});

/** #173: the month line keeps a long receipt number on one line. */
describe('EaMonthPanel Belegnummer (#173)', () => {
    it('rendert die Belegnummer der Monatszeile ohne Umbruch im Token', () => {
        renderPanel({
            ...monthData,
            lines: [{
                type: 'A', day: 4, description: 'Büromaterial', amount_cents: 1000,
                business_amount_cents: 1000, vat_kind: null,
                receipt_no: 'KERSCHI-2026-05-ABCDEF', warnings: [], hints: [],
            }],
        });

        const cell = screen.getByTestId('ea-month-line-receipt');
        expect(cell).toHaveTextContent('KERSCHI-2026-05-ABCDEF');
        expect(cell).toHaveClass('whitespace-nowrap');
    });
});

// MS-20: Lade- und Fehlerzweige sind mit Retry-Verdrahtung gepinnt.
describe('EaMonthPanel Lade- und Fehlerzustand (MS-20)', () => {
    it('zeigt den Ladezustand mit deutschem Text', () => {
        vi.mocked(useEaMonth).mockReturnValue({
            data: undefined, error: undefined, isLoading: true, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaMonth>);

        renderWithProviders(<EaMonthPanel year={2026} month={5} onMonthChange={vi.fn()}/>);

        expect(screen.getByRole('status')).toHaveTextContent('Monatsdaten werden geladen …');
    });

    it('zeigt den Fehlerzustand und ruft den Retry beim Klick (MS-20)', async () => {
        const mutate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useEaMonth).mockReturnValue({
            data: undefined, error: new Error('offline'), isLoading: false, mutate,
        } as unknown as ReturnType<typeof useEaMonth>);

        renderWithProviders(<EaMonthPanel year={2026} month={5} onMonthChange={vi.fn()}/>);

        expect(screen.getByRole('alert')).toHaveTextContent('Monatsdaten nicht verfügbar');
        await userEvent.click(screen.getByRole('button', {name: 'Erneut laden'}));
        expect(mutate).toHaveBeenCalledTimes(1);
    });
});
