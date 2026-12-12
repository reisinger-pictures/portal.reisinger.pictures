import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {apiDownload} from '../../../../api';
import {
    prepareEaClosing,
    useEaAnalytics,
    type EaAnalyticsMonth,
    type EaClosingPreparationResponse,
} from '../../../../logic/useEa';
import {renderWithProviders} from '../../../../test-setup';
import EaAnalyticsPanel from '../EaAnalyticsPanel';

vi.mock('../../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});

vi.mock('../../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/useEa')>();
    return {...actual, useEaAnalytics: vi.fn(), prepareEaClosing: vi.fn()};
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 0, ne: 1, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 1, ne_sammel: 0, afa_sammel: 0},
    year: 2027,
    month: null,
};

function stubFileSave() {
    vi.stubGlobal('URL', Object.assign(URL, {
        createObjectURL: vi.fn(() => 'blob:annual'),
        revokeObjectURL: vi.fn(),
    }));
    return vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
}

/** The API zero-fills all twelve months even when there are no bookings. */
const zeroMonths: EaAnalyticsMonth[] = Array.from({length: 12}, (_, index) => ({
    month: index + 1,
    income_cents: 0,
    expense_cents: 0,
    profit_cents: 0,
}));

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function analyticsResult(byMonth: EaAnalyticsMonth[]) {
    return swrResult<ReturnType<typeof useEaAnalytics>>({
        by_customer: [],
        by_project: [],
        by_month: byMonth,
    });
}

describe('EaAnalyticsPanel months empty state', () => {
    beforeEach(() => {
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
        vi.mocked(apiDownload).mockReset().mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: null,
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('shows the empty message instead of a zero-filled months table', () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));

        renderWithProviders(<EaAnalyticsPanel year={2026}/>);

        expect(screen.getByText(/Noch keine Monatswerte vorhanden/)).toBeVisible();
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
    });

    it('links the annual overview PDF with the selected year (#270)', async () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));
        const click = stubFileSave();

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);

        const button = screen.getByRole('button', {name: 'Jahresübersicht als PDF'});
        expect(button).toHaveClass('btn', 'btn-outline', 'btn-sm', 'min-h-11', 'md:min-h-0');
        await userEvent.click(button);

        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/pdf/annual?year=2027'));
        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2027);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(apiDownload).mock.invocationCallOrder[0]);
        expect(click).toHaveBeenCalledOnce();
        expect(screen.queryByTestId('ea-pdf-annual-error')).not.toBeInTheDocument();
    });

    it('does not download the annual PDF when the closing preparation is rejected', async () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Jahr nicht buchbar.'),
            {
                status: 422,
                info: {message: 'Das Jahr 2027 ist nicht als Buchungsjahr verfügbar.'},
            },
        ));

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);
        await userEvent.click(screen.getByRole('button', {name: 'Jahresübersicht als PDF'}));

        expect(await screen.findByTestId('ea-pdf-annual-error')).toHaveTextContent(
            'Das Jahr 2027 ist nicht als Buchungsjahr verfügbar.',
        );
        expect(apiDownload).not.toHaveBeenCalled();
    });

    // #402/Item 10: derselbe Fail-closed-Vertrag für das Jahres-ZIP — die
    // Vorbereitung scheitert, also kein Download und die deutsche Meldung
    // am ZIP-Knopf (`ea-export-year-all-error`), nicht am Jahres-PDF.
    it('does not download the year ZIP when the closing preparation is rejected (#402)', async () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Jahr nicht buchbar.'),
            {
                status: 422,
                info: {message: 'Das Jahr 2027 ist nicht als Buchungsjahr verfügbar.'},
            },
        ));

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);
        await userEvent.click(screen.getByRole('button', {name: 'Alles als ZIP herunterladen'}));

        expect(prepareEaClosing).toHaveBeenCalledWith(2027);
        expect(await screen.findByTestId('ea-export-year-all-error')).toHaveTextContent(
            'Das Jahr 2027 ist nicht als Buchungsjahr verfügbar.',
        );
        expect(apiDownload).not.toHaveBeenCalled();
        expect(screen.queryByTestId('ea-pdf-annual-error')).not.toBeInTheDocument();
    });

    it('links the signed year export and prepares before the ZIP download (#317/#392-F1)', async () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));
        const click = stubFileSave();

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);

        // MS-10: kein immer aktiver href mehr — ein Knopf, dessen Fehler
        // deutsch in der Auswertung erscheint statt als Server-Fehlerseite.
        const signed = screen.getByRole('button', {name: 'Signiertes Jahres-PDF herunterladen'});
        expect(signed).toHaveAttribute('type', 'button');
        expect(signed).not.toHaveAttribute('href');
        expect(signed).toHaveClass('min-h-11', 'md:min-h-0');
        expect(signed).toHaveAttribute('title', expect.stringContaining('Signierten Jahresbericht'));

        // #392-F1: das ZIP ist kein reiner href mehr — erst Vorbereitung,
        // dann der Download der scope=all-URL.
        const all = screen.getByRole('button', {name: 'Alles als ZIP herunterladen'});
        expect(all).toHaveAttribute('title', expect.stringContaining('ZIP-Archiv'));
        await userEvent.click(all);

        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(
            '/api/management/ea/export/year?year=2027&scope=all',
            {accept: 'application/zip, application/octet-stream'},
        ));
        expect(prepareEaClosing).toHaveBeenCalledWith(2027);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(apiDownload).mock.invocationCallOrder[0]);
        expect(click).toHaveBeenCalledOnce();
    });

    // MS-10: ohne signierte Jahresfassung zeigt der Knopf die deutsche
    // Servermeldung in der Auswertung — keine Navigation auf die Fehlerseite.
    it('shows the German missing-signed reason in place instead of navigating (MS-10)', async () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));
        vi.mocked(apiDownload).mockRejectedValueOnce(Object.assign(
            new Error('Request failed'),
            {
                status: 409,
                info: {message: 'Für das Jahr 2027 liegt noch keine signierte PDF vor. Bitte zuerst den Jahresbericht signieren und hochladen.'},
            },
        ));

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);
        await userEvent.click(screen.getByRole('button', {name: 'Signiertes Jahres-PDF herunterladen'}));

        expect(await screen.findByTestId('ea-export-year-signed-error')).toHaveTextContent(
            'Für das Jahr 2027 liegt noch keine signierte PDF vor.',
        );
        expect(screen.queryByRole('link', {name: 'Signiertes Jahres-PDF herunterladen'})).not.toBeInTheDocument();
    });

    it('renders the months table once at least one month has a non-zero value', () => {
        const monthWithValues = zeroMonths.map((month, index) =>
            index === 4 ? {...month, income_cents: 12500, profit_cents: 10000} : month,
        );
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(monthWithValues));

        renderWithProviders(<EaAnalyticsPanel year={2026}/>);

        expect(screen.queryByText(/Noch keine Monatswerte vorhanden/)).not.toBeInTheDocument();
        const table = screen.getByRole('table', {name: 'Monate'});
        // MS-09/#452: die Monatstabelle summiert alle betrieblichen
        // Ausgaben-Buchungen — AfA-Buchungen eingeschlossen.
        expect(within(table).getByRole('columnheader', {name: 'Ausgaben betrieblich'})).toBeVisible();
        expect(within(table).getByText('Mai')).toBeVisible();
        // AW-16: Zeile und Summenzeile tragen denselben Monatsbetrag.
        expect(within(table).getAllByText(/125,00/)).toHaveLength(2);
        expect(within(table).getAllByText(/100,00/)).toHaveLength(2);
    });

    // AW-05/AW-10: precondition and gross amounts are visible text, not title-only.
    it('shows the signed-PDF precondition and the gross-amount hint as visible text', () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));

        renderWithProviders(<EaAnalyticsPanel year={2026}/>);

        expect(screen.getByText(/signierte Fassung vorliegt/)).toBeVisible();
        expect(screen.getByText(/Bruttobeträge aus dem Journal/)).toBeVisible();
    });

    // AW-04: the year ZIP shows a visible working status while preparing.
    it('shows a working status while the year ZIP is prepared (AW-04)', async () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));
        stubFileSave();
        let resolvePreparation: ((value: unknown) => void) | undefined;
        vi.mocked(prepareEaClosing).mockImplementation(() => new Promise((resolve) => {
            resolvePreparation = resolve as (value: unknown) => void;
        }));

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);
        await userEvent.click(screen.getByRole('button', {name: 'Alles als ZIP herunterladen'}));

        expect(await screen.findByTestId('ea-export-year-all-working'))
            .toHaveTextContent(/Jahres-ZIP wird vorbereitet/);

        resolvePreparation?.(preparationResponse);
        await waitFor(() => expect(screen.queryByTestId('ea-export-year-all-working')).not.toBeInTheDocument());
    });
});

// MS-20/AW-07: Lade- und Fehlerzweige sind mit Retry-Verdrahtung gepinnt.
describe('EaAnalyticsPanel Lade- und Fehlerzustand (MS-20/AW-07)', () => {
    it('zeigt den Ladezustand mit deutschem Text', () => {
        vi.mocked(useEaAnalytics).mockReturnValue({
            data: undefined, error: undefined, isLoading: true, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaAnalytics>);

        renderWithProviders(<EaAnalyticsPanel year={2026}/>);

        expect(screen.getByRole('status')).toHaveTextContent('Auswertungen werden geladen …');
    });

    it('zeigt den Fehlerzustand und ruft den Retry beim Klick (MS-20/AW-07)', async () => {
        const mutate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useEaAnalytics).mockReturnValue({
            data: undefined, error: new Error('offline'), isLoading: false, mutate,
        } as unknown as ReturnType<typeof useEaAnalytics>);

        renderWithProviders(<EaAnalyticsPanel year={2026}/>);

        expect(screen.getByRole('alert')).toHaveTextContent('Auswertungen nicht verfügbar');
        await userEvent.click(screen.getByRole('button', {name: 'Erneut laden'}));
        expect(mutate).toHaveBeenCalledTimes(1);
    });
});
