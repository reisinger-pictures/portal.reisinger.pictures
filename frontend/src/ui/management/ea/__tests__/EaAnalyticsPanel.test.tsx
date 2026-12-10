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
    prepared: {ang: 0, ne: 1, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 1},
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
        expect(button).toHaveClass('btn', 'btn-outline', 'btn-sm');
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

    it('links both year exports with the selected year and the correct scope (#317)', () => {
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(zeroMonths));

        renderWithProviders(<EaAnalyticsPanel year={2027}/>);

        const signed = screen.getByRole('link', {name: 'Signiertes Jahres-PDF herunterladen'});
        expect(signed).toHaveAttribute('href', '/api/management/ea/export/year?year=2027&scope=signed');
        expect(signed).toHaveAttribute('title', expect.stringContaining('Signierten Jahresbericht'));
        expect(signed).not.toHaveAttribute('target');

        const all = screen.getByRole('link', {name: 'Alles als ZIP herunterladen'});
        expect(all).toHaveAttribute('href', '/api/management/ea/export/year?year=2027&scope=all');
        expect(all).toHaveAttribute('title', expect.stringContaining('ZIP-Archiv'));
        expect(all).not.toHaveAttribute('target');
    });

    it('renders the months table once at least one month has a non-zero value', () => {
        const monthWithValues = zeroMonths.map((month, index) =>
            index === 4 ? {...month, income_cents: 12500, profit_cents: 10000} : month,
        );
        vi.mocked(useEaAnalytics).mockReturnValue(analyticsResult(monthWithValues));

        renderWithProviders(<EaAnalyticsPanel year={2026}/>);

        expect(screen.queryByText(/Noch keine Monatswerte vorhanden/)).not.toBeInTheDocument();
        const table = screen.getByRole('table');
        expect(within(table).getByText('Mai')).toBeVisible();
        expect(within(table).getByText(/125,00/)).toBeVisible();
        expect(within(table).getByText(/100,00/)).toBeVisible();
    });
});
