import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import UIProvider from '../../components/UIProvider';
import { apiDownload, apiUpload } from '../../../api';
import { useBrand } from '../../../logic/useBrand';
import { useBillingDetails } from '../../../logic/useLicenseTerms';
import { usePermissions, type Permissions } from '../../../logic/usePermissions';
import {
    classifyEaIntakeFile,
    createEaCorrectionDocument,
    createEaEntry,
    uploadEaDocument,
    createEaLeistungstausch,
    useEaAnalytics,
    useEaIncomeTypeAnalytics,
    useEaExpenseTypeAnalytics,
    useEaPaymentReconciliation,
    useEaDocuments,
    useEaEntries,
    useEaHelpTexts,
    useEaHours,
    useEaMonth,
    useEaReference,
    useEaSettings,
    useEaSignatures,
    useEaSummary,
    useEaWarehouse,
    uploadSignedMonthlyEaDocument,
    prepareEaClosing,
    useEaYears,
    type EaDocument,
    type EaDocumentResponse,
    type EaEntry,
} from '../../../logic/useEa';
import { renderWithProviders } from '../../../test-setup';
import ManagementEaView from '../ManagementEaView';
import { normalizedEaSearch } from '../ea/eaUrlState';

vi.mock('../../../logic/useBrand', () => ({
    useBrand: vi.fn(),
}));

// #168: das Einstellungs-Formular liest die Rolle; diese Datei prüft die
// Cockpit-Ansicht als Super-Admin, die Sperre steht in eaCompletion.test.tsx.
vi.mock('../../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../../../logic/useLicenseTerms', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useLicenseTerms')>();
    return {...actual, useBillingDetails: vi.fn()};
});

// D-136: the signed Berichtigung must hit its document endpoint, never the
// monthly-signed one. `uploadSignedEaDocument` stays real and is observed here.
vi.mock('../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api')>();
    return {...actual, apiUpload: vi.fn(), apiDownload: vi.fn()};
});

vi.mock('../../../logic/useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useEa')>();
    return {
        ...actual,
        useEaYears: vi.fn(),
        useEaReference: vi.fn(),
        useEaSettings: vi.fn(),
        useEaSummary: vi.fn(),
        useEaEntries: vi.fn(),
        useEaMonth: vi.fn(),
        useEaDocuments: vi.fn(),
        useEaHelpTexts: vi.fn(),
        useEaHours: vi.fn(),
        useEaWarehouse: vi.fn(),
        useEaSignatures: vi.fn(),
        classifyEaIntakeFile: vi.fn(),
        useEaAnalytics: vi.fn(),
        useEaIncomeTypeAnalytics: vi.fn(),
        useEaExpenseTypeAnalytics: vi.fn(),
        useEaPaymentReconciliation: vi.fn(),
        createEaEntry: vi.fn(),
        createEaLeistungstausch: vi.fn(),
        createEaCorrectionDocument: vi.fn(),
        closeEaMonth: vi.fn(),
        uploadEaDocument: vi.fn(),
        deleteEaDocument: vi.fn(),
        uploadSignedMonthlyEaDocument: vi.fn(),
        prepareEaClosing: vi.fn(),
        eaDocumentDownloadUrl: vi.fn(() => '/api/management/ea/documents/1/download'),
        createEaHour: vi.fn(),
        createEaWarehouse: vi.fn(),
        createEaSignature: vi.fn(),
        fetchEaComparison: vi.fn(),
        calculateEaVat: vi.fn(),
        calculateEaTravel: vi.fn(),
        calculateEaIncomeTax: vi.fn(),
    };
});

function permissions(isSuperAdmin: boolean): Permissions {
    return {
        isStaff: true,
        isSuperAdmin,
        isAdmin: isSuperAdmin,
        isPhotographer: false,
        isOrgAdmin: false,
        canEditMetadata: false,
        isPowerUser: false,
        canAccessB2BFeatures: true,
        canAccessProjectsBoard: isSuperAdmin,
        canAccessProductionBoard: isSuperAdmin,
        showOrgsSection: true,
        showCRM: true,
        showInvoicing: true,
        showPayouts: isSuperAdmin,
    };
}

const billingDetails = {
    bank_holder: 'Musterfoto GmbH',
    bank_iban: 'AT11 2222 3333 4444 5555',
    bank_bic: '',
    company_street: 'Musterstraße 1',
    company_zip: '4020',
    company_city: 'Linz',
    company_country: 'Österreich',
    company_email: 'office@example.at',
    steuernummer: '12/345/67890',
    finanzamt: 'Finanzamt Linz',
    uid: 'ATU12345678',
    rechtsform: 'GmbH',
    branchenkennzahl: '742',
};

const reference = {
    business_year: 2026,
    units: {money: 'cents', time: 'minutes', share: 'percent', rate: 'per-10000'},
    expense_kinds: [
        {type: 'Software', e1a: '9190', share_percent: null},
        {type: 'Geschäftsessen', e1a: '9200', share_percent: 50},
        // D-114: Leistungstausch existiert auch als Ausgabe (60 % gepinnt).
        {type: 'Leistungstausch', e1a: '9040', share_percent: 60},
    ],
    income_kinds: [
        {type: 'Dienstleistung', e1a: '9040', share_percent: null},
        {type: 'Leistungstausch', e1a: '9040', share_percent: null},
    ],
    vat_kinds: ['Reverse Charge 20 %'],
    vehicle_types: [{name: 'Privatauto', category: 'PKW oder Kombi'}],
    payment_methods: [{kind: 'Bankkonto', opening_balance_cents: null}],
    projects: ['Hauptprojekt'],
    travel: {
        countries: [{country: 'Österreich', day_cents: 3000, night_cents: 1700}],
        domestic: {day_cents: 3000, night_cents: 1700},
    },
    holidays: [{date: '2026-01-01', name: 'Neujahr'}],
    income_tax: {
        stages: [
            {from_cents: 1353900, to_cents: 2199200, rate_per_10000: 2000},
        ],
        tax_free_threshold_cents: 1353900,
        basic_allowance: {limit_cents: 3300000, rate_per_10000: 1500, maximum_cents: 495000},
    },
    social_insurance: {
        amounts_cents: {max_bgl: 808500, kv_min: 3747},
        rates_per_10000: {kv_satz: 680},
    },
};

const summary = {
    year: 2026,
    entry_count: 2,
    asset_count: 1,
    income_cents: 100000,
    expense_cents: 10000,
    afa_cents: 5000,
    profit_cents: 85000,
};

const monthData = {
    year: 2026,
    month: 5,
    lines: [{
        type: 'A', day: 5, description: 'Software', amount_cents: 10000,
        business_amount_cents: 10000, vat_kind: null, receipt_no: null,
        warnings: [], hints: ['Prüfen Sie die Belegnummer.'],
    }],
    totals: {income_cents: 0, expense_cents: 10000, warehouse_cents: 0, vat_cents: 0, hours_minutes: 90},
    checks: [{
        code: 'BE-ART', ok: false, message: 'Beleg fehlt', hint: 'Ergänzen Sie den Beleg im Tab Belege.',
    }],
    social_insurance: {amounts_cents: {max_bgl: 808500}, rates_per_10000: {kv_satz: 680}},
    income_tax: {profit_cents: 85000, tax_cents: 0},
    report: {status: 'open', closed_at: null},
    signature: {status: 'none', provider: null, is_test: false},
};

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

// Records every location the router reports. A `replace` navigation produces a
// new key, so a second write from the URL-normalisation effect is observable.
const locationKeys: string[] = [];

function LocationEcho() {
    const location = useLocation();
    locationKeys.push(location.key);
    return <output data-testid="location-search">{location.search}</output>;
}

function effectiveSearch(): URLSearchParams {
    return new URLSearchParams(screen.getByTestId('location-search').textContent ?? '');
}

function mockHooks(overrides: {
    billing?: typeof billingDetails | undefined;
    summaryData?: typeof summary;
    noSummary?: boolean;
    noBilling?: boolean;
    activeYears?: number[];
    pinnedYears?: number[];
    bookableYears?: number[];
    lastPinnedYear?: number;
    defaultYear?: number;
    entryMonths?: number[];
    closedMonths?: {year: number; month: number}[];
} = {}) {
    vi.mocked(usePermissions).mockReturnValue(permissions(true));
    vi.mocked(useBrand).mockReturnValue({
        brand: 'test-brand',
        config: null,
        logoSrc: '/brands/test-brand/android-chrome-192x192.png',
        svgUrl: '/brands/test-brand/safari-pinned-tab.svg',
        portalName: 'Test-Portal',
        impressumUrl: null,
        features: {},
        theme: { light: 'rp-light', dark: 'rp-dark' },
        primaryColor: '#1E5631',
        secondaryColor: '#A4B494',
    });
    vi.mocked(useBillingDetails).mockReturnValue({
        billingDetails: overrides.noBilling ? undefined : (overrides.billing ?? billingDetails),
        isLoading: false,
        updateBillingDetails: vi.fn(),
    });
    vi.mocked(useEaYears).mockReturnValue(swrResult<ReturnType<typeof useEaYears>>({
        pinned_years: overrides.pinnedYears ?? [2024, 2025, 2026],
        bookable_years: overrides.bookableYears ?? [2026],
        last_pinned_year: overrides.lastPinnedYear ?? 2026,
        default_year: overrides.defaultYear ?? 2026,
        active_years: overrides.activeYears ?? [2024, 2025, 2026],
        // #430: ohne das Feld bleibt die Payload ein Altstand ohne
        // Abschlusszustände; erst ein gesetztes Feld (auch leer) aktiviert
        // den frühesten offenen Monat.
        ...(overrides.closedMonths !== undefined ? {closed_months: overrides.closedMonths} : {}),
    }));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(reference));
    vi.mocked(useEaSettings).mockReturnValue(swrResult<ReturnType<typeof useEaSettings>>({business_year: 2026, default_business_share: 100, sv_mode: 'gsvg', kleinunternehmer: false}));
    vi.mocked(useEaSummary).mockReturnValue(
        overrides.noSummary
            ? ({data: undefined, error: new Error('boom'), isLoading: false, mutate: vi.fn()} as unknown as ReturnType<typeof useEaSummary>)
            : swrResult<ReturnType<typeof useEaSummary>>(overrides.summaryData ?? summary),
    );
    const entryMonths = overrides.entryMonths ?? [5];
    vi.mocked(useEaEntries).mockReturnValue(swrResult<ReturnType<typeof useEaEntries>>({
        entries: entryMonths.map((month, index) => ({
            id: index + 1, year: 2026, month, direction: 'expense' as const, kind_type: 'Software',
            e1a_code: '9190', business_share: 100, amount_cents: 10000, business_amount_cents: 10000,
            vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: null, note: null,
        })),
        totals: {income_cents: 0, expense_cents: 10000 * entryMonths.length},
    }));
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>(monthData));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    vi.mocked(useEaHelpTexts).mockReturnValue(swrResult<ReturnType<typeof useEaHelpTexts>>({help: [
        {kz: '9216', bezeichnung: 'Ergonomisches Mobiliar', hilfetext: 'Ausgaben bis höchstens 300 Euro.', portal_note: null},
        {kz: '9215', bezeichnung: 'Arbeitsplatzpauschale', hilfetext: ' betragen diese höchstens 12.816 Euro (ändert sich jedes Jahr).', portal_note: null},
        {kz: '9217', bezeichnung: 'Arbeitsplatzpauschale', hilfetext: 'Große Pauschale.', portal_note: null},
        {kz: '9225', bezeichnung: 'Pflichtversicherungen', hilfetext: 'SVA-Beträge.', portal_note: 'Bei berechneter Sozialversicherung wird KZ 9225 nicht zusätzlich erfasst (EUE-023, EUE-115): keine Doppelzählung.'},
    ]}));
    vi.mocked(useEaHours).mockReturnValue(swrResult<ReturnType<typeof useEaHours>>({hours: [], total_minutes: 0}));
    vi.mocked(useEaWarehouse).mockReturnValue(swrResult<ReturnType<typeof useEaWarehouse>>({entries: [], total_cents: 0}));
    vi.mocked(useEaSignatures).mockReturnValue(swrResult<ReturnType<typeof useEaSignatures>>({signatures: []}));
    vi.mocked(useEaAnalytics).mockReturnValue(swrResult<ReturnType<typeof useEaAnalytics>>({by_customer: [], by_project: [], by_month: []}));
    const emptyMatrix = {types: [], month_totals: {}, total_cents: 0, booked_cents: 0, delta_cents: 0, match: true};
    vi.mocked(useEaIncomeTypeAnalytics).mockReturnValue(swrResult<ReturnType<typeof useEaIncomeTypeAnalytics>>({year: 2026, kind: 'income', ...emptyMatrix}));
    vi.mocked(useEaExpenseTypeAnalytics).mockReturnValue(swrResult<ReturnType<typeof useEaExpenseTypeAnalytics>>({year: 2026, kind: 'expense', ...emptyMatrix}));
    vi.mocked(useEaPaymentReconciliation).mockReturnValue(swrResult<ReturnType<typeof useEaPaymentReconciliation>>({year: 2026, methods: []}));
}

function eaTree(initialEntry = '/steuern') {
    return (
        <MemoryRouter initialEntries={[initialEntry]}>
            <UIProvider>
                <ManagementEaView/>
            </UIProvider>
            <LocationEcho/>
        </MemoryRouter>
    );
}

function renderView(initialEntry = '/steuern') {
    return renderWithProviders(eaTree(initialEntry));
}

const main = () => within(screen.getByRole('main', {name: 'Buchhaltung'}));

/** Runs the test callback with only `Date` faked, so timers stay real. */
async function withFakeDate(isoDate: string, run: () => void | Promise<void>) {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date(isoDate));
    try {
        await run();
    } finally {
        vi.useRealTimers();
    }
}

describe('ManagementEaView', () => {
    beforeEach(() => {
        locationKeys.length = 0;
    });

    it('shows the standalone cockpit with all twelve tabs, the year selector and the booking tab by default', () => {
        mockHooks();

        renderView();

        const view = main();

        expect(screen.getByRole('heading', {name: 'Einnahmen Ausgaben Rechnung · Test-Portal', level: 1})).toBeVisible();
        expect(screen.getByRole('tablist')).toBeVisible();
        expect(screen.getAllByRole('tab')).toHaveLength(12);
        expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2026');
        expect(screen.getByText(/Wirtschaftsjahr 2026/)).toBeVisible();
        expect(view.getByRole('heading', {name: 'Buchungen', level: 2})).toBeVisible();
        expect(view.getByRole('heading', {name: 'Übersicht 2026'})).toBeVisible();
        expect(screen.getByRole('link', {name: 'Zurück zum Portal'})).toHaveAttribute('href', '/');
    });

    // #400: der ganzseitige Drop braucht einen sichtbaren Einstieg im Kopf —
    // beschriftet, 44 px, und startet über denselben Intake wie der Drop.
    it('bietet im Kopf einen 44-px-Button, der über den Picker denselben Intake startet (#400)', async () => {
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview',
            filename: 'beleg.png',
            mime: 'image/png',
            size: 4,
            booking_source: null,
            suggestions: null,
        } as never);
        renderView('/steuern?bereich=steuer');

        const button = screen.getByTestId('ea-header-upload-button');
        expect(button).toBeVisible();
        expect(button).toHaveTextContent('Beleg hochladen');
        expect(button.className).toContain('min-h-11');
        // Der Kopf-Einstieg liegt außerhalb von <main>; die Datei wird auch
        // auf einem fremden Tab eingestuft (gleicher Pfad wie der Fullpage-Drop).
        expect(main().queryByTestId('ea-header-upload-button')).not.toBeInTheDocument();

        const file = new File(['png'], 'kopf-beleg.png', {type: 'image/png'});
        fireEvent.change(screen.getByTestId('ea-header-file-input'), {target: {files: [file]}});

        await waitFor(() => expect(classifyEaIntakeFile).toHaveBeenCalledWith(file));
    });

    it('weist eine unzulässige Datei am Kopf-Picker ohne Klassifikation ab (#400)', async () => {
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockClear();
        renderView('/steuern?bereich=steuer');

        const file = new File(['txt'], 'notizen.txt', {type: 'text/plain'});
        fireEvent.change(screen.getByTestId('ea-header-file-input'), {target: {files: [file]}});

        expect(await screen.findByText('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.')).toBeInTheDocument();
        expect(classifyEaIntakeFile).not.toHaveBeenCalled();
    });

    it('does not render a year-warning banner while the selected year has pinned rules (EUE-002/003)', () => {
        mockHooks();

        renderView();

        expect(main().queryByRole('alert')).not.toBeInTheDocument();
        expect(main().queryByText(/Die Regeln für/)).not.toBeInTheDocument();
    });

    it('warns with both years when the selected year has no pinned rules yet (EUE-002/003)', () => {
        withFakeDate('2027-02-10T12:00:00', () => {
            mockHooks({activeYears: [2026]});

            renderView('/steuern?jahr=2027');

            const alert = main().getByRole('alert');
            expect(alert).toHaveTextContent('2027');
            expect(alert).toHaveTextContent('2026');
            expect(alert).toHaveTextContent('noch nicht eingepflegt');
            expect(screen.queryByText(/Lifetime/)).not.toBeInTheDocument();
            expect(screen.queryByText(/Lizenz/)).not.toBeInTheDocument();
            expect(screen.queryByText(/neueste Version/)).not.toBeInTheDocument();
        });
    });

    it('keeps the offline fallback banner-free at the pinned year', () => {
        mockHooks();
        vi.mocked(useEaYears).mockReturnValue({
            data: undefined, error: new Error('offline'), isLoading: false, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaYears>);

        renderView();

        expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2026');
        expect(main().queryByRole('alert')).not.toBeInTheDocument();
    });

    it('falls back to 2026 when the year parameter is unknown and corrects the URL', () => {
        mockHooks();

        renderView('/steuern?jahr=1999');

        expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2026');
        expect(screen.getByText(/Wirtschaftsjahr 2026/)).toBeVisible();
        expect(effectiveSearch().get('jahr')).toBe('2026');
    });

    it('uses a valid bookable year parameter for the header and the selector', () => {
        mockHooks({activeYears: [2025, 2026], bookableYears: [2025, 2026]});

        renderView('/steuern?jahr=2025');

        expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2025');
        expect(screen.getByText(/Wirtschaftsjahr 2025/)).toBeVisible();
    });

    it('offers only bookable years: 2024/2025 stay rule basis, 2026 is selectable', async () => {
        await withFakeDate('2026-05-10T12:00:00', () => {
            mockHooks({activeYears: [2025, 2026], bookableYears: [2026]});

            renderView();

            const selector = screen.getByRole('combobox', {name: 'Jahr'});
            const options = Array.from(selector.querySelectorAll('option')).map((option) => option.value);
            expect(options).toEqual(['2026']);
            expect(selector).toHaveValue('2026');
        });
    });

    it('does not write the URL before years and entries are loaded (#76)', () => {
        mockHooks();
        vi.mocked(useEaYears).mockReturnValue(
            {data: undefined, error: undefined, isLoading: true, mutate: vi.fn()} as unknown as ReturnType<typeof useEaYears>,
        );
        vi.mocked(useEaEntries).mockReturnValue(
            {data: undefined, error: undefined, isLoading: true, mutate: vi.fn()} as unknown as ReturnType<typeof useEaEntries>,
        );

        renderView();

        expect(screen.getByText(/Wirtschaftsjahr 2026/)).toBeVisible();
        expect(screen.getByTestId('location-search').textContent).toBe('');
        expect(new Set(locationKeys).size).toBe(1);
    });

    it('keeps a deep-linked year once years and entries have loaded (#76)', () => {
        const yearOptions = {activeYears: [2027], bookableYears: [2026], lastPinnedYear: 2026, defaultYear: 2027};
        mockHooks(yearOptions);
        vi.mocked(useEaYears).mockReturnValue(
            {data: undefined, error: undefined, isLoading: true, mutate: vi.fn()} as unknown as ReturnType<typeof useEaYears>,
        );
        vi.mocked(useEaEntries).mockReturnValue(
            {data: undefined, error: undefined, isLoading: true, mutate: vi.fn()} as unknown as ReturnType<typeof useEaEntries>,
        );
        const view = renderView('/steuern?bereich=buchungen&jahr=2027&monat=5');

        // Noch keine Daten: die URL bleibt, wie sie ist.
        expect(screen.getByTestId('location-search')).toHaveTextContent('?bereich=buchungen&jahr=2027&monat=5');

        mockHooks(yearOptions);
        view.rerender(eaTree('/steuern?bereich=buchungen&jahr=2027&monat=5'));

        const selector = screen.getByRole('combobox', {name: 'Jahr'});
        const options = Array.from(selector.querySelectorAll('option')).map((option) => option.value);
        expect(options).toContain('2027');
        expect(selector).toHaveValue('2027');
        expect(screen.getByText(/Wirtschaftsjahr 2027/)).toBeVisible();
        expect(effectiveSearch().get('jahr')).toBe('2027');
        expect(new Set(locationKeys).size).toBe(1);
    });

    it('corrects an unknown year to default_year instead of the offline fallback (#76)', () => {
        mockHooks({activeYears: [2026, 2027], bookableYears: [2026], lastPinnedYear: 2026, defaultYear: 2027});

        renderView('/steuern?jahr=1999');

        expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2027');
        expect(screen.getByText(/Wirtschaftsjahr 2027/)).toBeVisible();
        expect(effectiveSearch().get('jahr')).toBe('2027');
    });

    it('keeps a booked year selectable beyond the pinned bookable base', async () => {
        await withFakeDate('2026-05-10T12:00:00', async () => {
            mockHooks({activeYears: [2026, 2027], bookableYears: [2026]});
            vi.mocked(useEaEntries).mockClear();

            renderView();

            const selector = screen.getByRole('combobox', {name: 'Jahr'});
            const options = Array.from(selector.querySelectorAll('option')).map((option) => option.value);
            expect(options).toEqual(['2026', '2027']);

            await userEvent.selectOptions(selector, '2027');

            const calls = vi.mocked(useEaEntries).mock.calls;
            expect(calls[calls.length - 1]?.[0]).toBe(2027);
            expect(effectiveSearch().get('jahr')).toBe('2027');
            expect(screen.getByText(/Wirtschaftsjahr 2027/)).toBeVisible();
        });
    });

    it('always offers the current year even when no year has bookings', async () => {
        await withFakeDate('2026-05-10T12:00:00', () => {
            mockHooks({activeYears: []});

            renderView();

            const options = Array.from(screen.getByRole('combobox', {name: 'Jahr'}).querySelectorAll('option'))
                .map((option) => option.value);
            expect(options).toEqual(['2026']);
            expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2026');
        });
    });

    it('offers the new current year after the pinned rule year ends', async () => {
        await withFakeDate('2027-01-01T12:00:00', () => {
            mockHooks({activeYears: [], bookableYears: [2026], defaultYear: 2027});

            renderView();

            const selector = screen.getByRole('combobox', {name: 'Jahr'});
            expect(Array.from(selector.querySelectorAll('option')).map((option) => option.value)).toEqual(['2026', '2027']);
            expect(selector).toHaveValue('2027');
        });
    });

    it('takes the visible years and the default year from the API response', async () => {
        await withFakeDate('2026-05-10T12:00:00', () => {
            mockHooks();
            vi.mocked(useEaYears).mockReturnValue(swrResult<ReturnType<typeof useEaYears>>({
                pinned_years: [2024, 2025, 2026, 2027],
                bookable_years: [2025, 2026],
                last_pinned_year: 2027,
                default_year: 2025,
                active_years: [2025],
            }));

            renderView();

            const selector = screen.getByRole('combobox', {name: 'Jahr'});
            const options = Array.from(selector.querySelectorAll('option')).map((option) => option.value);
            expect(options).toEqual(['2025', '2026']);
            expect(selector).toHaveValue('2025');
            expect(screen.getByText(/Wirtschaftsjahr 2025/)).toBeVisible();
        });
    });

    it('writes the effective state into the URL for a bare /steuern entry (#76)', () => {
        withFakeDate('2026-05-10T12:00:00', () => {
            mockHooks();

            renderView();

            const search = effectiveSearch();
            expect(search.get('bereich')).toBe('buchungen');
            expect(search.get('jahr')).toBe('2026');
            expect(search.get('monat')).toBe('5');
            expect(screen.getByRole('heading', {name: 'Mai 2026'})).toBeVisible();
        });
    });

    it('keeps a valid deep link stable without a second history entry (#76)', () => {
        mockHooks();

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(new Set(locationKeys).size).toBe(1);
        expect(screen.getByTestId('location-search')).toHaveTextContent('?bereich=buchungen&jahr=2026&monat=5');
    });

    it('corrects an invalid month parameter to the rendered month (#76)', () => {
        withFakeDate('2026-05-10T12:00:00', () => {
            mockHooks();

            renderView('/steuern?monat=99');

            expect(screen.getByRole('heading', {name: 'Mai 2026'})).toBeVisible();
            expect(effectiveSearch().get('monat')).toBe('5');
        });
    });

    it('keeps a month choice that landed after render instead of writing the stale month back', () => {
        withFakeDate('2026-12-10T12:00:00', () => {
            mockHooks();
            const originalHref = window.location.href;
            // Der Memory-Router-Snapshot rendert noch Dezember (ohne `monat`),
            // die Browser-Adresse trägt aber schon den September-Klick. Die
            // Normalisierung darf den alten Wert nicht zurückschreiben.
            window.history.replaceState({}, '', '/?bereich=buchungen&jahr=2026&monat=9');
            try {
                renderView('/steuern?bereich=buchungen');

                expect(screen.getByRole('heading', {name: 'September 2026'})).toBeVisible();
                expect(effectiveSearch().get('monat')).toBe('9');
                expect(effectiveSearch().get('jahr')).toBe('2026');
            } finally {
                window.history.replaceState({}, '', originalHref);
            }
        });
    });

    it('offers the running year beyond the last pinned year and defaults to the API default (#78)', () => {
        withFakeDate('2027-01-15T12:00:00', () => {
            mockHooks({activeYears: [2026]});

            renderView();

            const selector = screen.getByRole('combobox', {name: 'Jahr'});
            const options = Array.from(selector.querySelectorAll('option')).map((option) => option.value);
            expect(options).toEqual(['2026', '2027']);
            expect(selector).toHaveValue('2026');
            expect(main().queryByRole('alert')).not.toBeInTheDocument();
        });
    });

    it('shows the rules hint once the running year beyond the pinned basis is selected (#75/#78)', async () => {
        await withFakeDate('2027-01-15T12:00:00', async () => {
            mockHooks({activeYears: [2026]});

            renderView();

            await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Jahr'}), '2027');

            const alert = screen.getByText(/Die Regeln für 2027/).closest('[role="alert"]');
            expect(alert).toHaveTextContent('2027');
            expect(alert).toHaveTextContent('2026');
            expect(effectiveSearch().get('jahr')).toBe('2027');
        });
    });

    it('falls back to the last pinned year when no year option is available (#78)', () => {
        withFakeDate('2024-01-15T12:00:00', () => {
            mockHooks({pinnedYears: [2025, 2026], lastPinnedYear: 2026, defaultYear: 2026, activeYears: []});

            renderView();

            const selector = screen.getByRole('combobox', {name: 'Jahr'});
            const options = Array.from(selector.querySelectorAll('option')).map((option) => option.value);
            expect(options).toEqual(['2026']);
            expect(selector).toHaveValue('2026');
        });
    });

    it('keeps the running month when it has bookings (#77)', () => {
        withFakeDate('2026-03-15T12:00:00', () => {
            mockHooks({entryMonths: [2, 3]});

            renderView();

            expect(screen.getByRole('heading', {name: 'März 2026'})).toBeVisible();
            expect(effectiveSearch().get('monat')).toBe('3');
        });
    });

    it('keeps the running month even when it has no bookings (#77, Test-User-Blocker #3)', () => {
        withFakeDate('2026-03-15T12:00:00', () => {
            mockHooks({entryMonths: [1, 2]});

            renderView();

            expect(screen.getByRole('heading', {name: 'März 2026'})).toBeVisible();
            expect(effectiveSearch().get('monat')).toBe('3');
        });
    });

    it('falls back to the running month when the year has no bookings (#77)', () => {
        withFakeDate('2026-03-15T12:00:00', () => {
            mockHooks({entryMonths: []});

            renderView();

            expect(screen.getByRole('heading', {name: 'März 2026'})).toBeVisible();
            const month = Number(effectiveSearch().get('monat'));
            expect(month).toBeGreaterThanOrEqual(1);
            expect(month).toBeLessThanOrEqual(12);
            expect(month).toBe(3);
        });
    });

    // #430: ohne Deep-Link folgt das Jahr dem frühesten offenen Monat —
    // am 1.1.2027 ist das der noch offene Dezember 2026, auch wenn der
    // API-Default schon 2027 lautet.
    it('wählt ohne Deep-Link den frühesten offenen Monat über die Jahresgrenze (#430)', async () => {
        await withFakeDate('2027-01-01T12:00:00', () => {
            mockHooks({
                activeYears: [2026],
                defaultYear: 2027,
                closedMonths: Array.from({length: 11}, (_, index) => ({year: 2026, month: index + 1})),
            });

            renderView();

            expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2026');
            expect(screen.getByRole('heading', {name: 'Dezember 2026'})).toBeVisible();
            expect(effectiveSearch().get('jahr')).toBe('2026');
            expect(effectiveSearch().get('monat')).toBe('12');
        });
    });

    // #430: sobald der Dezember abgeschlossen ist, ist der Januar der
    // nächste offene Monat.
    it('wählt nach dem Dezember-Abschluss den Jänner als nächsten offenen Monat (#430)', async () => {
        await withFakeDate('2027-01-01T12:00:00', () => {
            mockHooks({
                activeYears: [2026],
                defaultYear: 2027,
                closedMonths: Array.from({length: 12}, (_, index) => ({year: 2026, month: index + 1})),
            });

            renderView();

            expect(screen.getByRole('combobox', {name: 'Jahr'})).toHaveValue('2027');
            expect(screen.getByRole('heading', {name: 'Jänner 2027'})).toBeVisible();
            expect(effectiveSearch().get('jahr')).toBe('2027');
            expect(effectiveSearch().get('monat')).toBe('1');
        });
    });

    // #430/#76: ein Deep-Link wird vom neuen Standard nie überschrieben,
    // auch wenn ein früherer Monat noch offen ist.
    it('überschreibt einen Monats-Deep-Link nie mit dem frühesten offenen Monat (#430)', async () => {
        await withFakeDate('2027-01-01T12:00:00', () => {
            mockHooks({
                activeYears: [2026],
                defaultYear: 2027,
                closedMonths: Array.from({length: 11}, (_, index) => ({year: 2026, month: index + 1})),
            });

            renderView('/steuern?bereich=buchungen&jahr=2027&monat=3');

            expect(screen.getByRole('heading', {name: 'März 2027'})).toBeVisible();
            expect(screen.getByTestId('location-search')).toHaveTextContent('?bereich=buchungen&jahr=2027&monat=3');
            expect(new Set(locationKeys).size).toBe(1);
        });
    });

    it('offers all twelve months and keeps an empty month selectable (Test-User-Blocker #3)', async () => {
        await withFakeDate('2026-03-15T12:00:00', async () => {
            mockHooks({entryMonths: [2]});

            renderView();

            for (let value = 1; value <= 12; value += 1) {
                expect(screen.getByTestId(`ea-month-option-${value}`)).toBeVisible();
            }
            expect(screen.getByTestId('ea-month-option-2').querySelector('[data-testid="ea-month-indicator"]'))
                .not.toBeNull();
            expect(screen.getByTestId('ea-month-option-10')).toHaveTextContent('leer');

            await userEvent.click(screen.getByTestId('ea-month-option-10'));

            expect(screen.getByRole('heading', {name: 'Oktober 2026'})).toBeVisible();
            expect(effectiveSearch().get('monat')).toBe('10');
        });
    });

    it('keeps a deep link to an empty month stable (Test-User-Blocker #3)', () => {
        mockHooks({entryMonths: [2]});

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=10');

        expect(screen.getByRole('heading', {name: 'Oktober 2026'})).toBeVisible();
        expect(screen.getByTestId('location-search')).toHaveTextContent('monat=10');
    });

    it('explains that every month is selectable and marks the booked ones (Test-User-Blocker #3)', () => {
        mockHooks();

        renderView();

        expect(screen.getByText('Alle Monate des Jahres sind wählbar; ein Marker kennzeichnet Monate mit Buchungen.'))
            .toBeVisible();
    });

    it('collapses the twelve month cards behind one summary row below lg (#155/#167)', async () => {
        await withFakeDate('2026-03-15T12:00:00', async () => {
            mockHooks({entryMonths: [2]});

            renderView();

            const toggle = screen.getByTestId('ea-months-toggle');
            const list = screen.getByTestId('ea-month-list');

            // Der Umschalter ist unterhalb von `lg` sichtbar, die Liste startet
            // eingeklappt (`hidden` + `lg:block`), damit der Inhalt im ersten
            // Viewport beginnt — auf dem Telefon (#155) und im Tablet-Band
            // 768–1023 px (#167), wo die Leiste über `<main>` stapelt. Ab `lg`
            // bleibt die Liste über `lg:block` dauerhaft sichtbar und der
            // Umschalter ist ausgeblendet — das Desktop-Layout bleibt unverändert.
            // Das `complementary`-Landmark trägt auch schmal einen Namen, weil die
            // sichtbare h2 dort durch die Zeile ersetzt ist.
            expect(toggle).toHaveClass('lg:hidden');
            expect(toggle).toHaveAttribute('aria-expanded', 'false');
            expect(toggle).toHaveAttribute('aria-controls', 'ea-month-list');
            expect(toggle).toHaveTextContent('Monate');
            expect(toggle).toHaveTextContent('März 2026');
            expect(screen.getByRole('complementary', {name: 'Monate'})).toBeInTheDocument();
            expect(list).toHaveClass('hidden');
            expect(list).toHaveClass('lg:block');
            expect(screen.getByRole('heading', {name: 'Monate'})).toHaveClass('lg:block');

            await userEvent.click(toggle);

            expect(toggle).toHaveAttribute('aria-expanded', 'true');
            expect(list).not.toHaveClass('hidden');
            expect(within(list).getByTestId('ea-month-option-1')).toBeInTheDocument();
            expect(within(list).getByTestId('ea-month-option-12')).toBeInTheDocument();

            await userEvent.click(within(list).getByTestId('ea-month-option-10'));

            expect(screen.getByRole('heading', {name: 'Oktober 2026'})).toBeVisible();
            expect(effectiveSearch().get('monat')).toBe('10');
            // Nach der Auswahl klappt die Leiste wieder zu, damit die Liste den
            // Inhalt nicht erneut nach unten schiebt; der Fokus bleibt am
            // Umschalter, statt mit der eingeklappten Auswahl auf `body` zu fallen.
            expect(toggle).toHaveAttribute('aria-expanded', 'false');
            expect(list).toHaveClass('hidden');
            expect(toggle).toHaveFocus();
        });
    });

    it('reicht Jahr und Monat aus dem Cockpit an den Reisen-Tab weiter (#97)', async () => {
        await withFakeDate('2026-05-10T12:00:00', async () => {
            mockHooks();

            renderView();

            await userEvent.click(screen.getByRole('tab', {name: 'Reisen'}));

            expect(main().getByText('Reisen des Brands für Mai 2026. Sie zählen im Monatsbericht als Ausgabe.'))
                .toBeVisible();
        });
    });

    it('places the tab row above the month rail and the month KPIs', () => {
        mockHooks();

        renderView();

        const tablist = screen.getByRole('tablist');
        const monthRail = screen.getByRole('heading', {name: 'Monate'});
        expect(tablist.compareDocumentPosition(monthRail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(screen.getByText('Monatsübersicht')).toBeVisible();
    });

    it('opens a dedicated expense and income dialog from the booking list', async () => {
        mockHooks();

        renderView();

        const view = main();

        expect(screen.queryByRole('button', {name: '+ Buchung'})).not.toBeInTheDocument();
        await userEvent.click(view.getByRole('button', {name: '+ Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Neue Ausgabe'});
        expect(dialog).toBeVisible();
        expect(within(dialog).getByLabelText('Betrag (€)')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
        await userEvent.click(within(dialog).getByRole('button', {name: 'Abbrechen'}));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

        await userEvent.click(view.getByRole('button', {name: '+ Einnahme'}));
        expect(screen.getByRole('dialog', {name: 'Neue Einnahme'})).toBeVisible();
    });

    it('öffnet den Leistungstausch-Dialog und speichert beide Seiten mit einer Anfrage (D-115)', async () => {
        mockHooks();
        vi.mocked(createEaLeistungstausch).mockReset();
        vi.mocked(createEaLeistungstausch).mockResolvedValue({
            income: {} as EaEntry,
            expense: {} as EaEntry,
        });

        renderView();

        const view = main();
        await userEvent.click(view.getByRole('button', {name: '+ Leistungstausch'}));

        const dialog = screen.getByRole('dialog', {name: 'Neuer Leistungstausch'});
        expect(dialog).toBeVisible();
        // D-115: beide Seiten sind mit Leistungstausch und 100 % vorbelegt.
        expect(within(dialog).getByLabelText('Kategorie Einnahme')).toHaveValue('Leistungstausch');
        expect(within(dialog).getByLabelText('Kategorie Ausgabe')).toHaveValue('Leistungstausch');
        expect(within(dialog).getByLabelText('Beträge gleich')).toBeChecked();

        await userEvent.type(within(dialog).getByLabelText('Betrag (€)'), '250');
        await userEvent.type(within(dialog).getByLabelText('Beschreibung'), 'Tausch Fotoshooting');
        await userEvent.click(within(dialog).getByRole('button', {name: 'Leistungstausch speichern'}));

        expect(createEaLeistungstausch).toHaveBeenCalledTimes(1);
        expect(createEaLeistungstausch).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            description: 'Tausch Fotoshooting',
            income: expect.objectContaining({
                type: 'Leistungstausch',
                amount_cents: 25000,
                business_share: 100,
            }),
            expense: expect.objectContaining({
                type: 'Leistungstausch',
                amount_cents: 25000,
                business_share: 100,
            }),
        }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('closes the entry dialog on Escape and keeps Tab focus inside it', async () => {
        mockHooks();

        renderView();

        await userEvent.click(screen.getByRole('button', {name: '+ Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Neue Ausgabe'});
        // BE-14: der Anfangsfokus liegt auf dem ersten Feld (Monat), nicht auf
        // dem Schließen-Knopf — die Falle hält Tab trotzdem im Dialog.
        expect(within(dialog).getByLabelText('Monat')).toHaveFocus();

        for (let index = 0; index < 12; index += 1) {
            await userEvent.tab();
            expect(dialog.contains(document.activeElement)).toBe(true);
        }

        await userEvent.keyboard('{Escape}');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('sendet Kategorie und führende KZ-Ziffern eines beschreibenden E1a-Labels (D-107)', async () => {
        mockHooks();
        vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>({
            ...reference,
            expense_kinds: [
                {type: 'Software', e1a: '9190 - Provisionen und Lizenzen', share_percent: null},
            ],
        }));
        vi.mocked(createEaEntry).mockClear();

        renderView();

        await userEvent.click(screen.getByRole('button', {name: '+ Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Neue Ausgabe'});
        // D-107: ein Pflicht-Select „Kategorie" ersetzt Art-Select und Freitext.
        const category = within(dialog).getByLabelText('Kategorie');
        expect(category).toBeRequired();
        await userEvent.selectOptions(category, 'Software');
        await userEvent.type(within(dialog).getByLabelText('Betrag (€)'), '100');
        await userEvent.type(within(dialog).getByLabelText('Beschreibung'), 'Software-Abo');
        await userEvent.click(within(dialog).getByRole('button', {name: 'Buchung speichern'}));

        expect(createEaEntry).toHaveBeenCalledWith(expect.objectContaining({
            kind_type: 'Software',
            category: 'Software',
            e1a_code: '9190',
            amount_cents: 10000,
        }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it('opens every tab and shows its German heading', async () => {
        mockHooks();

        renderView();

        const view = main();

        await userEvent.click(screen.getByRole('tab', {name: 'Wareneingang'}));
        expect(view.getByRole('heading', {name: 'Wareneingang', level: 2})).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Belege'}));
        expect(view.getByRole('heading', {name: 'Belege', level: 2})).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Anlagenverzeichnis'}));
        expect(view.getByRole('heading', {name: 'Anlagenverzeichnis', level: 2})).toBeVisible();
        expect(view.getByRole('heading', {name: 'Anlagegruppen'})).toBeVisible();
        expect(view.queryByRole('heading', {name: 'Nutzungseinlagen', level: 2})).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('tab', {name: 'Nutzungseinlagen'}));
        expect(view.getByRole('heading', {name: 'Nutzungseinlagen', level: 2})).toBeVisible();
        expect(view.queryByRole('heading', {name: 'Anlagenverzeichnis', level: 2})).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('tab', {name: 'Monat'}));
        expect(view.getByRole('heading', {name: 'Monatsabschluss', level: 2})).toBeVisible();
        expect(view.getByRole('heading', {name: 'Stundenbuch', level: 2})).toBeVisible();
        expect(view.getByText('💡 Ergänzen Sie den Beleg im Tab Belege.')).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Auswertungen'}));
        expect(view.getByRole('heading', {name: 'Auswertungen', level: 2})).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Reisen'}));
        expect(view.getByRole('heading', {name: 'Reisekosten', level: 2})).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Steuer'}));
        expect(view.getByRole('heading', {name: 'Einkommensteuer', level: 2})).toBeVisible();
        expect(view.getAllByText('Ergonomisches Mobiliar').length).toBeGreaterThan(0);
        expect(view.getAllByText('Arbeitsplatzpauschale').length).toBeGreaterThan(0);
        expect(view.getByText('9215 / 9217')).toBeVisible();
        await userEvent.click(view.getAllByRole('button', {name: 'Hilfe zu Kennzahl 9215'})[0]);
        expect(view.getAllByRole('tooltip')[0]).toHaveTextContent(/12\.816 Euro \(ändert sich jedes Jahr\)/);
        expect(view.queryByText(/Zelle/)).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('tab', {name: 'USt'}));
        expect(view.getByRole('heading', {name: 'Umsatzsteuer', level: 2})).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Signatur'}));
        expect(view.getByRole('heading', {name: 'Signatur', level: 2})).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Einstellungen'}));
        expect(view.getByRole('heading', {name: 'Unternehmensdaten', level: 2})).toBeVisible();
        expect(view.getByText('Musterfoto GmbH')).toBeVisible();
        expect(view.getByText('742')).toBeVisible();
        expect(view.getByRole('heading', {name: 'Stammdaten und Kataloge', level: 2})).toBeVisible();
        expect(view.getByText('Inland: 30,00 € Tag und 17,00 € Nächtigung.')).toBeVisible();

        await userEvent.click(screen.getByRole('tab', {name: 'Buchungen'}));
        expect(view.getByRole('heading', {name: 'Buchungen', level: 2})).toBeVisible();
    });

    // #200: der Hinweis steht direkt an den editierbaren Super-Admin-Feldern
    // und nennt die echte Regel: nur neue Buchungen übernehmen Änderungen.
    it('erklärt Super-Admins: bestehende Buchungen behalten ihre Werte (#200)', async () => {
        mockHooks();

        renderView();

        const view = main();
        await userEvent.click(screen.getByRole('tab', {name: 'Einstellungen'}));
        expect(view.getByTestId('ea-settings-validity'))
            .toHaveTextContent('Änderungen gelten für neue Buchungen; bestehende Buchungen behalten ihre gespeicherten Werte. 2026 ist die gepinnte Regelbasis für die Buchungsjahre.');
        expect(view.queryByTestId('ea-settings-readonly')).not.toBeInTheDocument();
    });

    it('rendert den Deep-Link bereich=nutzungseinlagen als eigenen Tab', () => {
        mockHooks();

        renderView('/steuern?bereich=nutzungseinlagen&jahr=2026&monat=5');

        const view = main();
        expect(view.getByRole('heading', {name: 'Nutzungseinlagen', level: 2})).toBeVisible();
        expect(view.queryByRole('heading', {name: 'Anlagenverzeichnis', level: 2})).not.toBeInTheDocument();
        expect(screen.getByRole('tab', {name: 'Nutzungseinlagen'})).toHaveAttribute('aria-selected', 'true');
    });

    it('shows a placeholder instead of technical or empty internals when settings are missing', async () => {
        mockHooks({noBilling: true});

        renderView();

        const view = main();
        await userEvent.click(screen.getByRole('tab', {name: 'Einstellungen'}));
        expect(view.getAllByText('—').length).toBeGreaterThan(0);
        expect(view.queryByText(/Paritätsvektoren/)).not.toBeInTheDocument();
        expect(view.queryByText(/Cent/)).not.toBeInTheDocument();
    });

    it('offers a concrete solution action when the summary cannot be loaded', () => {
        mockHooks({noSummary: true});

        renderView();

        const view = main();
        expect(view.getByRole('heading', {name: 'Übersicht nicht verfügbar'})).toBeVisible();
        expect(view.getByRole('button', {name: 'Erneut laden'})).toBeVisible();
    });

    it('marks the EUR tablist with the scoped ea-tabs class for the contrast override', () => {
        mockHooks();

        renderView();

        const tablist = screen.getByRole('tablist');
        expect(tablist).toHaveClass('ea-tabs');
        // #155: zwölf Tabs passen nicht in 390 px. Die Leiste bleibt ein
        // nativer horizontaler Scroll-Container; die Pfeil-Affordanz hängt an
        // einer Messung im Browser und ist deshalb hier nicht assertierbar.
        expect(tablist).toHaveClass('overflow-x-auto');
        expect(tablist).toHaveClass('min-w-0');
    });

    it('binds the title separator and portal name in a nowrap span so the dot cannot wrap alone', () => {
        mockHooks();

        renderView();

        const heading = screen.getByRole('heading', {level: 1});
        const separator = within(heading).getByText('· Test-Portal');
        expect(separator).toHaveClass('whitespace-nowrap');
        expect(separator.tagName).toBe('SPAN');
        expect(heading).toHaveTextContent('Einnahmen Ausgaben Rechnung · Test-Portal');
    });
});

describe('normalizedEaSearch (#76)', () => {
    it('preserves a valid tab from the current URL — a late normalisation must not revert a click', () => {
        // Der Normalisierungs-Effekt läuft mit einem Render-Snapshot, in dem
        // `tab` noch "buchungen" war. Ein gültiger `bereich` im aktuellen
        // Router-State ("anlagen") muss erhalten bleiben.
        const current = new URLSearchParams('bereich=buchungen&jahr=1999&monat=99&extra=keep');
        // Die Browser-Adresse hat bereits den angeklickten Tab, der
        // Render-Snapshot (`current`) dagegen noch den alten.
        const liveBereich = 'anlagen';

        const next = normalizedEaSearch(current, 2026, 5, liveBereich);

        expect(next.get('bereich')).toBe('anlagen');
        expect(next.get('jahr')).toBe('2026');
        expect(next.get('monat')).toBe('5');
        expect(next.get('extra')).toBe('keep');
    });

    it('corresponds to the rendered fallback for a missing or invalid tab', () => {
        expect(normalizedEaSearch(new URLSearchParams(''), 2026, 5, null).get('bereich')).toBe('buchungen');
        expect(normalizedEaSearch(new URLSearchParams('bereich=unbekannt'), 2026, 5, 'unbekannt').get('bereich')).toBe('buchungen');
    });

    it('preserves the nutzungseinlagen tab in the normalized search', () => {
        const next = normalizedEaSearch(
            new URLSearchParams('bereich=nutzungseinlagen&jahr=2026&monat=5'),
            2026,
            5,
            'nutzungseinlagen',
        );

        expect(next.get('bereich')).toBe('nutzungseinlagen');
    });

    it('keeps the list scope parameter when normalizing (#264)', () => {
        const next = normalizedEaSearch(
            new URLSearchParams('bereich=belege&jahr=2026&monat=5&zeitraum=jahr'),
            2026,
            5,
            'belege',
        );

        expect(next.get('bereich')).toBe('belege');
        expect(next.get('zeitraum')).toBe('jahr');
    });
});

/** #182: every month card carries the month's balance, income and expenses. */
function monthCardEntry(overrides: Partial<EaEntry>): EaEntry {
    return {
        id: 1, year: 2026, month: 3, direction: 'expense', kind_type: 'Software',
        e1a_code: '9190', business_share: 100, amount_cents: 10000, business_amount_cents: 10000,
        vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: null,
        note: null, checks: [],
        ...overrides,
    };
}

function mockMonthEntries(entries: EaEntry[], totals = {income_cents: 0, expense_cents: 0}) {
    vi.mocked(useEaEntries).mockReturnValue(
        swrResult<ReturnType<typeof useEaEntries>>({entries, totals}),
    );
}

describe('ManagementEaView Monatskarten mit Saldo, Einnahmen und Ausgaben (#182)', () => {
    beforeEach(() => {
        locationKeys.length = 0;
    });

    it('nennt in jeder Monatskarte Saldo, Einnahmen und Ausgaben aus business_amount_cents', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 50000, business_amount_cents: 50000}),
            // 40 % privat: betrieblich sind 12.000 von 20.000 Cent.
            monthCardEntry({id: 2, month: 3, direction: 'expense', amount_cents: 20000, business_amount_cents: 12000, business_share: 60}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const card = screen.getByTestId('ea-month-option-3');
        expect(within(card).getByText('Saldo')).toBeVisible();
        expect(within(card).getByText('Einnahmen')).toBeVisible();
        // MS-09/#452: die Karten nennen ihren Geltungsbereich (betrieblich);
        // die Summe umfasst alle Ausgaben-Buchungen, AfA-Buchungen eingeschlossen.
        expect(within(card).getByText('Ausgaben betrieblich')).toBeVisible();

        expect(screen.getByTestId('ea-month-income-3')).toHaveAttribute('data-cents', '50000');
        expect(screen.getByTestId('ea-month-income-3')).toHaveTextContent(/500,00\s€/);
        expect(screen.getByTestId('ea-month-expense-3')).toHaveAttribute('data-cents', '12000');
        expect(screen.getByTestId('ea-month-expense-3')).toHaveTextContent(/120,00\s€/);
        expect(screen.getByTestId('ea-month-balance-3')).toHaveAttribute('data-cents', '38000');
        expect(screen.getByTestId('ea-month-balance-3')).toHaveTextContent(/380,00\s€/);

        // Ein leerer Monat bleibt mit allen drei Werten sichtbar, nicht als „—".
        expect(screen.getByTestId('ea-month-balance-4')).toHaveAttribute('data-cents', '0');
        expect(screen.getByTestId('ea-month-income-4')).toHaveAttribute('data-cents', '0');
        expect(screen.getByTestId('ea-month-expense-4')).toHaveAttribute('data-cents', '0');
    });

    it('zeigt die drei Werte auf jedem Tab, nicht nur auf Buchungen', async () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 50000, business_amount_cents: 50000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        for (const tab of ['Belege', 'Monat', 'Reisen', 'Steuer', 'Buchungen']) {
            await userEvent.click(screen.getByRole('tab', {name: tab}));

            const card = screen.getByTestId('ea-month-option-3');
            expect(within(card).getByText('Saldo')).toBeVisible();
            expect(within(card).getByText('Einnahmen')).toBeVisible();
            expect(within(card).getByText('Ausgaben betrieblich')).toBeVisible();
            expect(screen.getByTestId('ea-month-balance-3')).toHaveAttribute('data-cents', '50000');
        }
    });

    it('färbt den Saldo nach Vorzeichen statt per Opacity (#177)', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 50000, business_amount_cents: 50000}),
            monthCardEntry({id: 2, month: 4, direction: 'expense', amount_cents: 10000, business_amount_cents: 10000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const positive = screen.getByTestId('ea-month-balance-3');
        expect(positive).toHaveAttribute('data-cents', '50000');
        expect(positive).toHaveClass('text-emerald-700');
        expect(positive).not.toHaveClass('opacity-60');

        const negative = screen.getByTestId('ea-month-balance-4');
        expect(negative).toHaveAttribute('data-cents', '-10000');
        expect(negative).toHaveClass('text-rose-700');
        expect(negative).toHaveTextContent(/-100,00\s€/);

        // Null ist neutral, nicht grün und nicht rot.
        const neutral = screen.getByTestId('ea-month-balance-5');
        expect(neutral).toHaveAttribute('data-cents', '0');
        expect(neutral).toHaveClass('text-base-content');
        expect(neutral).not.toHaveClass('text-emerald-700');
        expect(neutral).not.toHaveClass('text-rose-700');
    });

    // F1: die Gewinn-KPI in der Monatsübersicht folgt derselben
    // Vorzeichen-Färbung wie die Salden — nicht pauschal primär/grün.
    function profitKpiValue(pattern: RegExp): HTMLElement {
        // Die Monats-KPI-Karte steht im selben Grid wie „Einnahmen betrieblich";
        // die Übersichts-Karte (Auswertungen) trägt denselben Label-Text.
        const incomeCard = screen.getByText('Einnahmen betrieblich').parentElement as HTMLElement;
        const grid = incomeCard.parentElement as HTMLElement;
        const card = within(grid).getByText('Gewinn').parentElement as HTMLElement;
        return within(card).getByText(pattern);
    }

    it('färbt einen negativen Monats-Gewinn rot statt primär (F1)', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 10000, business_amount_cents: 10000}),
            monthCardEntry({id: 2, month: 3, direction: 'expense', amount_cents: 25000, business_amount_cents: 25000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const profit = profitKpiValue(/-150,00\s€/);
        expect(profit).toHaveClass('text-rose-700');
        expect(profit).not.toHaveClass('text-primary');
        expect(profit).not.toHaveClass('text-emerald-700');
    });

    it('färbt einen positiven Monats-Gewinn grün und einen leeren Monat neutral (F1)', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 50000, business_amount_cents: 50000}),
            monthCardEntry({id: 2, month: 3, direction: 'expense', amount_cents: 10000, business_amount_cents: 10000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const profit = profitKpiValue(/400,00\s€/);
        expect(profit).toHaveClass('text-emerald-700');
        expect(profit).not.toHaveClass('text-primary');
    });

    it('färbt einen leeren Monats-Gewinn neutral (F1)', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 50000, business_amount_cents: 50000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=4');

        const profit = profitKpiValue(/^0,00\s€$/);
        expect(profit).toHaveClass('text-base-content');
        expect(profit).not.toHaveClass('text-primary');
        expect(profit).not.toHaveClass('text-emerald-700');
        expect(profit).not.toHaveClass('text-rose-700');
    });

    // #452: die Monatsübersicht-Karte summiert alle Ausgaben-Buchungen —
    // AfA-Buchungen (hier Art „AfA") eingeschlossen — und heißt schlicht
    // „Ausgaben betrieblich"; der Gewinn bleibt Einnahmen minus diese Summe.
    it('beschriftet die Ausgaben-KPI als betrieblich und summiert AfA-Buchungen mit (#452)', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 10000, business_amount_cents: 10000}),
            monthCardEntry({id: 2, month: 3, direction: 'expense', kind_type: 'AfA', e1a_code: '9130', amount_cents: 25000, business_amount_cents: 25000}),
            monthCardEntry({id: 3, month: 3, direction: 'expense', amount_cents: 5000, business_amount_cents: 5000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const incomeCard = screen.getByText('Einnahmen betrieblich').parentElement as HTMLElement;
        const grid = incomeCard.parentElement as HTMLElement;
        const expenseCard = within(grid).getByText('Ausgaben betrieblich').parentElement as HTMLElement;
        expect(within(expenseCard).getByText(/300,00\s€/)).toBeVisible();
        expect(screen.queryByText('Ausgaben betrieblich ohne AfA')).not.toBeInTheDocument();
        expect(profitKpiValue(/-200,00\s€/)).toBeVisible();
    });
});

/** #204: die Jahreskarte fasst dieselbe Cent-Quelle wie die Monatskarten zusammen. */
describe('ManagementEaView Jahreskarte (#204)', () => {
    beforeEach(() => {
        locationKeys.length = 0;
    });

    it('summiert Saldo, Einnahmen, Ausgaben und Buchungszahl über mehrere Monate', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 3, direction: 'income', amount_cents: 50000, business_amount_cents: 50000}),
            // 40 % privat: betrieblich sind 12.000 von 20.000 Cent.
            monthCardEntry({id: 2, month: 3, direction: 'expense', amount_cents: 20000, business_amount_cents: 12000, business_share: 60}),
            monthCardEntry({id: 3, month: 7, direction: 'income', amount_cents: 30000, business_amount_cents: 30000}),
            monthCardEntry({id: 4, month: 9, direction: 'expense', amount_cents: 5000, business_amount_cents: 5000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const list = screen.getByTestId('ea-month-list');
        const card = within(list).getByTestId('ea-year-total');

        // Direkt nach dem Einleitungssatz und vor den Monatskarten.
        expect(within(list)
            .getByText('Alle Monate des Jahres sind wählbar; ein Marker kennzeichnet Monate mit Buchungen.')
            .nextElementSibling).toBe(card);

        expect(within(card).getByText('Gesamtjahr 2026')).toBeVisible();
        expect(within(card).getByTestId('ea-year-indicator')).toHaveTextContent('4');
        expect(card).toHaveTextContent('4 Buchungen');

        expect(within(card).getByTestId('ea-year-income')).toHaveAttribute('data-cents', '80000');
        expect(within(card).getByTestId('ea-year-income')).toHaveTextContent(/800,00\s€/);
        expect(within(card).getByTestId('ea-year-expense')).toHaveAttribute('data-cents', '17000');
        expect(within(card).getByTestId('ea-year-expense')).toHaveTextContent(/170,00\s€/);
        expect(within(card).getByTestId('ea-year-balance')).toHaveAttribute('data-cents', '63000');
        expect(within(card).getByTestId('ea-year-balance')).toHaveTextContent(/630,00\s€/);
        expect(within(card).getByTestId('ea-year-balance')).toHaveClass('text-emerald-700');
    });

    it('bleibt bei einem leeren Jahr mit 0,00 € und 0 Buchungen sichtbar', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=3');

        const card = within(screen.getByTestId('ea-month-list')).getByTestId('ea-year-total');

        expect(card).toBeVisible();
        expect(within(card).getByText('Gesamtjahr 2026')).toBeVisible();
        expect(card).toHaveTextContent('0 Buchungen');
        expect(within(card).queryByTestId('ea-year-indicator')).not.toBeInTheDocument();

        for (const testId of ['ea-year-income', 'ea-year-expense', 'ea-year-balance']) {
            expect(within(card).getByTestId(testId)).toHaveAttribute('data-cents', '0');
            expect(within(card).getByTestId(testId)).toHaveTextContent(/^0,00\s€$/);
        }
        expect(within(card).getByTestId('ea-year-balance')).toHaveClass('text-base-content');
    });

    it('färbt einen negativen Jahres-Saldo rot (#177)', () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({id: 1, month: 2, direction: 'income', amount_cents: 10000, business_amount_cents: 10000}),
            monthCardEntry({id: 2, month: 11, direction: 'expense', amount_cents: 25000, business_amount_cents: 25000}),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=2');

        const balance = screen.getByTestId('ea-year-balance');
        expect(balance).toHaveAttribute('data-cents', '-15000');
        expect(balance).toHaveTextContent(/-150,00\s€/);
        expect(balance).toHaveClass('text-rose-700');
        expect(balance).not.toHaveClass('text-emerald-700');
        expect(screen.getByTestId('ea-year-total')).toHaveTextContent('2 Buchungen');
    });
});

describe('Buchungsfläche als Drop-Ziel (#298)', () => {
    it('klassifiziert einen Drop auf den Kennzahlen der Monatsübersicht', async () => {
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview', filename: 'kennzahlen.pdf', mime: 'application/pdf',
            size: 8, booking_source: null,
        });

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=12');

        const overview = main().getByText('Monatsübersicht').closest('section');
        expect(overview).not.toBeNull();
        const file = new File(['%PDF-1.4'], 'kennzahlen.pdf', {type: 'application/pdf'});
        fireEvent.dragOver(overview as Element, {dataTransfer: {files: []}});
        fireEvent.drop(overview as Element, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(classifyEaIntakeFile).toHaveBeenCalledWith(file));
        expect(screen.getByTestId('ea-intake-preview-dialog')).toBeInTheDocument();
    });

    it('klassifiziert einen Drop auf einem anderen Tab über die Fullpage-Dropzone (#308)', async () => {
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview', filename: 'anlagen.pdf', mime: 'application/pdf',
            size: 8, booking_source: null,
        });
        vi.mocked(classifyEaIntakeFile).mockClear();

        renderView('/steuern?bereich=anlagen&jahr=2026&monat=12');

        const overview = main().getByText('Monatsübersicht').closest('section');
        expect(overview).not.toBeNull();
        const file = new File(['%PDF-1.4'], 'anlagen.pdf', {type: 'application/pdf'});
        fireEvent.dragOver(overview as Element, {dataTransfer: {files: []}});
        expect(main().getByTestId('ea-fullpage-drop-overlay')).toBeInTheDocument();
        fireEvent.drop(overview as Element, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(classifyEaIntakeFile).toHaveBeenCalledWith(file));
        expect(screen.getByTestId('ea-intake-preview-dialog')).toBeInTheDocument();
        expect(main().queryByTestId('ea-fullpage-drop-overlay')).not.toBeInTheDocument();
    });
});

describe('ManagementEaView Monats-Export-Links (#317/#320, D-135, D-136)', () => {
    beforeEach(() => {
        vi.mocked(prepareEaClosing).mockReset();
        vi.mocked(apiDownload).mockReset();
    });

    /**
     * D-136: der Download hängt an lesbaren signierten Bytes, nicht am Status —
     * eine nach der Signatur geänderte Monatsfassung bleibt downloadbar.
     */
    function mockMonthState(
        status: string,
        signedPdf: boolean | undefined,
        dirty = false,
        required: 'initial' | 'correction' | null = null,
    ) {
        vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>({
            ...monthData,
            report: {...monthData.report, status, dirty, closed_at: dirty ? null : monthData.report.closed_at},
            signature: {...monthData.signature, signed_pdf: signedPdf, required},
        }));
    }

    it('bietet bei offenen Monat ohne signierte Fassung nur den initialen Signier-Knopf', () => {
        mockHooks();
        mockMonthState('open', false, false, 'initial');

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const view = main();
        const sign = view.getByTestId('ea-month-sign');
        expect(sign).toBeVisible();
        // MS-06: die Monatssteuerungs-Aktionen halten 44 px auf Touch.
        expect(sign).toHaveClass('min-h-11', 'md:min-h-0');
        expect(sign).toBeEnabled();
        expect(sign).toHaveTextContent('Monat signieren');
        expect(view.queryByTestId('ea-export-month-signed')).not.toBeInTheDocument();

        // #392-F1: das Monats-ZIP ist ein Button (Vorbereitung vor Download).
        const all = view.getByRole('button', {name: 'Alles als ZIP herunterladen'});
        expect(all).toHaveAttribute('title', expect.stringContaining('ZIP-Archiv'));
    });

    it('bietet nach dem Abschluss mit signierter Fassung nur den Download-Link', () => {
        mockHooks();
        mockMonthState('closed', true);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const view = main();
        const signed = view.getByTestId('ea-export-month-signed');
        expect(signed).toBeVisible();
        expect(signed).toHaveAttribute('href', '/api/management/ea/export/month?year=2026&month=5&scope=signed');
        expect(signed).toHaveAttribute('title', expect.stringContaining('Signierten Monatsbericht'));
        expect(signed).not.toHaveAttribute('target');
        expect(view.queryByTestId('ea-month-sign')).not.toBeInTheDocument();
        expect(view.getByTestId('ea-export-month-all')).toBeVisible();
    });

    it('nimmt den gerade gewählten Monat in beide Export-URLs auf', async () => {
        mockHooks();
        mockMonthState('closed', true);
        vi.mocked(prepareEaClosing).mockResolvedValue({
            prepared: {ang: 0, ne: 0, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 0, ne_sammel: 0, afa_sammel: 0},
            year: 2026, month: 11,
        });
        vi.mocked(apiDownload).mockResolvedValue({
            blob: new Blob(['zip'], {type: 'application/zip'}),
            filename: 'EA-Monat-2026-11.zip',
        });

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=11');

        expect(main().getByRole('link', {name: 'Signiertes PDF herunterladen'}))
            .toHaveAttribute('href', '/api/management/ea/export/month?year=2026&month=11&scope=signed');

        // #392-F1: erst die Monatsvorbereitung, dann der ZIP-Download.
        await userEvent.click(main().getByRole('button', {name: 'Alles als ZIP herunterladen'}));
        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(
            '/api/management/ea/export/month?year=2026&month=11&scope=all',
            {accept: 'application/zip, application/octet-stream'},
        ));
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 11);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(apiDownload).mock.invocationCallOrder[0]);
    });

    // #392-F1: schlägt die Monatsvorbereitung fehl, erscheint die deutsche
    // Servermeldung am ZIP-Knopf und der Download unterbleibt (Spiegel zum
    // Jahres-PDF-Fehlerfall in EaAnalyticsPanel.test.tsx).
    it('zeigt die deutsche Sperre der Monatsvorbereitung am ZIP-Knopf und lädt nicht herunter', async () => {
        mockHooks();
        mockMonthState('open', false, false, 'initial');
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Monat gesperrt.'),
            {
                status: 409,
                info: {message: 'Der Monat 11/2026 ist signiert und kann nicht vorbereitet werden.'},
            },
        ));

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=11');
        await userEvent.click(main().getByRole('button', {name: 'Alles als ZIP herunterladen'}));

        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 11);
        expect(await main().findByTestId('ea-export-month-all-error')).toHaveTextContent(
            'Der Monat 11/2026 ist signiert und kann nicht vorbereitet werden.',
        );
        expect(apiDownload).not.toHaveBeenCalled();
    });

    it('bietet bei einem dirty Monat sowohl die historisch signierte PDF als auch die Berichtigung an (D-136)', () => {
        mockHooks();
        mockMonthState('open', true, true, 'correction');

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const view = main();
        expect(view.getByTestId('ea-export-month-signed')).toHaveAttribute(
            'href', '/api/management/ea/export/month?year=2026&month=5&scope=signed');
        expect(view.getByTestId('ea-month-sign')).toHaveTextContent('Berichtigung signieren');
        expect(view.getByText('Änderungen nach Signatur')).toBeVisible();
        expect(view.queryByText('Monat nicht signiert')).not.toBeInTheDocument();
    });

    it('erkennt die Berichtigung an signature.required, auch wenn dirty noch nicht gesetzt ist', () => {
        mockHooks();
        mockMonthState('open', true, false, 'correction');

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(main().getByTestId('ea-month-sign')).toHaveTextContent('Berichtigung signieren');
        expect(main().getByTestId('ea-export-month-signed')).toBeVisible();
    });

    it('bietet den Download bei lesbaren signierten Bytes auch ohne abgeschlossenen Status an (D-136)', () => {
        mockHooks();
        mockMonthState('open', true);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(main().getByTestId('ea-export-month-signed')).toBeVisible();
    });

    it('bietet den Download-Link nicht, solange keine lesbare signierte Fassung vorliegt (D-135)', () => {
        mockHooks();
        mockMonthState('closed', false);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(main().getByTestId('ea-month-sign')).toBeVisible();
        expect(main().queryByTestId('ea-export-month-signed')).not.toBeInTheDocument();
    });

    it('erzeugt beim Berichtigung-Knopf die Audit-PDF und öffnet den Korrektur-Dialog (D-136)', async () => {
        mockHooks();
        mockMonthState('open', true, true, 'correction');
        vi.mocked(createEaCorrectionDocument).mockReset().mockResolvedValue({
            document: {id: 42} as unknown as EaDocument,
        });

        renderView('/steuern?bereich=monat&jahr=2026&monat=5');

        await userEvent.click(main().getByTestId('ea-month-sign-correction'));

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'berichtigung', year: 2026, month: 5});
        expect(await screen.findByRole('dialog', {name: 'Berichtigung signieren'})).toBeVisible();
        expect(screen.getByTestId('ea-monthly-signature-download')).toHaveTextContent('Berichtigung herunterladen');
    });

    it('lässt den Header-Knopf bei dirty Monat die Berichtigung erzeugen und auf /documents/{id}/signed hochladen (D-136)', async () => {
        mockHooks();
        mockMonthState('open', true, true, 'correction');
        vi.mocked(createEaCorrectionDocument).mockReset().mockResolvedValue({
            document: {id: 42} as unknown as EaDocument,
        });
        vi.mocked(apiUpload).mockReset().mockResolvedValue({
            document: {id: 42} as unknown as EaDocument,
        } as EaDocumentResponse);
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset();

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const headerButton = main().getByTestId('ea-month-sign');
        expect(headerButton).toHaveTextContent('Berichtigung signieren');
        await userEvent.click(headerButton);

        expect(createEaCorrectionDocument).toHaveBeenCalledWith({kind: 'berichtigung', year: 2026, month: 5});
        const dialog = await screen.findByRole('dialog', {name: 'Berichtigung signieren'});
        const signed = new File(['%PDF-1.4 signed'], 'berichtigung.pdf', {type: 'application/pdf'});
        fireEvent.change(within(dialog).getByTestId('ea-monthly-signature-file'), {target: {files: [signed]}});

        await waitFor(() => expect(apiUpload).toHaveBeenCalledWith(
            '/api/management/ea/documents/42/signed',
            expect.any(FormData),
        ));
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
    });

    it('lässt den Header-Knopf im Initialfall den Monatsbericht-Signierpfad aufrufen', async () => {
        mockHooks();
        mockMonthState('open', false, false, 'initial');
        vi.mocked(createEaCorrectionDocument).mockReset();

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        await userEvent.click(main().getByTestId('ea-month-sign'));

        expect(await screen.findByRole('dialog', {name: 'Monat signieren'})).toBeVisible();
        expect(createEaCorrectionDocument).not.toHaveBeenCalled();
    });

    it('zeigt die deutsche Sperre der Abschlussvorbereitung im initialen Monats-Dialog (#384)', async () => {
        mockHooks();
        vi.mocked(prepareEaClosing).mockReset().mockRejectedValue(Object.assign(
            new Error('Monat gesperrt.'),
            {
                status: 409,
                info: {error: 'Der Monat 05/2026 ist signiert und kann nicht vorbereitet werden.'},
            },
        ));
        vi.mocked(apiDownload).mockReset();

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');
        await userEvent.click(main().getByTestId('ea-month-sign'));

        const dialog = await screen.findByRole('dialog', {name: 'Monat signieren'});
        await userEvent.click(within(dialog).getByTestId('ea-monthly-signature-download'));

        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2026, 5);
        expect(within(dialog).getByTestId('ea-monthly-signature-download-error')).toHaveTextContent(
            'Der Monat 05/2026 ist signiert und kann nicht vorbereitet werden.',
        );
        expect(apiDownload).not.toHaveBeenCalled();
    });

    it('zeigt die deutsche 422 des Berichtigungs-Aufbaus im geöffneten Dialog (D-136)', async () => {
        mockHooks();
        mockMonthState('open', true, true, 'correction');
        vi.mocked(createEaCorrectionDocument).mockReset().mockRejectedValue(Object.assign(
            new Error('Keine Änderungen seit der Signatur.'),
            {
                status: 422,
                info: {
                    message: 'Seit der Signatur des Monatsberichts gibt es keine Änderungen. Es wird kein Berichtigungs-PDF erzeugt.',
                    error: 'Keine Änderungen seit der Signatur.',
                },
            },
        ));

        renderView('/steuern?bereich=monat&jahr=2026&monat=5');

        await userEvent.click(main().getByTestId('ea-month-sign-correction'));

        const dialog = await screen.findByRole('dialog', {name: 'Berichtigung signieren'});
        expect(within(dialog).getByTestId('ea-monthly-signature-download-error')).toHaveTextContent(
            'Seit der Signatur des Monatsberichts gibt es keine Änderungen.',
        );
        expect(within(dialog).getByTestId('ea-monthly-signature-download')).toBeDisabled();
    });

    // MS-17: ein Doppelklick auf „Berichtigung signieren“ erzeugt kein
    // zweites Berichtigungs-Dokument — beide Einstiege sperren währenddessen.
    it('sperrt beide Berichtigung-Einstiege, während die Berichtigung entsteht (MS-17)', async () => {
        mockHooks();
        mockMonthState('open', true, true, 'correction');
        let resolveCorrection: (value: {document: EaDocument}) => void = () => undefined;
        vi.mocked(createEaCorrectionDocument).mockReset().mockReturnValue(
            new Promise((resolve) => { resolveCorrection = resolve; }),
        );

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');
        const headerButton = main().getByTestId('ea-month-sign');
        await userEvent.click(headerButton);

        expect(createEaCorrectionDocument).toHaveBeenCalledTimes(1);
        expect(headerButton).toBeDisabled();

        resolveCorrection({document: {id: 42} as unknown as EaDocument});
        expect(await screen.findByRole('dialog', {name: 'Berichtigung signieren'})).toBeVisible();
        expect(createEaCorrectionDocument).toHaveBeenCalledTimes(1);
    });

    // MS-21: der Interne-Ausgabe-Einstieg nennt die Berichtigungspflicht,
    // bevor die Buchung den signierten Monat dirty macht.
    it('warnt am Interne-Ausgabe-Knopf vor der Berichtigungspflicht im signierten Monat (MS-21)', () => {
        mockHooks();
        mockMonthState('closed', true, false, null);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(main().getByTestId('ea-month-interne-ausgabe-hint')).toBeVisible();
        expect(main().getByTestId('ea-month-interne-ausgabe-hint')).toHaveTextContent(
            'Eine interne Ausgabe ändert den signierten Monat und macht eine Berichtigung erforderlich.',
        );
    });

    it('zeigt den Berichtigungshinweis im offenen Monat ohne Signatur nicht (MS-21)', () => {
        mockHooks();
        mockMonthState('open', false, false, 'initial');

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(main().queryByTestId('ea-month-interne-ausgabe-hint')).not.toBeInTheDocument();
    });
});

// NAV-03/04/05/08/11: APG-Tabs mit Roving Tabindex und Panelbezug, Ladezustand
// statt Nullwerten in der Shell, kein doppelter Einstellungen-Einstieg.
describe('ManagementEaView Shell-Tabs und Ladezustand (NAV)', () => {
    it('aktiviert per Pfeiltaste den nächsten Bereich und führt den Fokus mit (NAV-03)', async () => {
        mockHooks();
        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const active = screen.getByRole('tab', {name: 'Buchungen'});
        expect(active).toHaveAttribute('tabindex', '0');
        expect(screen.getByRole('tab', {name: 'Wareneingang'})).toHaveAttribute('tabindex', '-1');

        active.focus();
        await userEvent.keyboard('{ArrowRight}');

        const next = screen.getByRole('tab', {name: 'Wareneingang'});
        expect(next).toHaveAttribute('aria-selected', 'true');
        expect(next).toHaveFocus();
    });

    it('verknüpft Tabs und Panels und beschreibt die Bereiche (NAV-03/NAV-11)', () => {
        mockHooks();
        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const tab = screen.getByRole('tab', {name: 'Buchungen'});
        expect(tab).toHaveAttribute('aria-controls', 'ea-tabpanel-buchungen');
        expect(document.getElementById('ea-tab-desc-buchungen'))
            .toHaveTextContent('Einnahmen und Ausgaben erfassen und pflegen');

        const panel = screen.getByRole('tabpanel', {name: 'Buchungen'});
        expect(panel).toHaveAttribute('id', 'ea-tabpanel-buchungen');
    });

    it('zeigt Anlagegruppen direkt im Nutzungseinlagen-Tab statt eines Verweises', () => {
        mockHooks();
        renderView('/steuern?bereich=nutzungseinlagen&jahr=2026&monat=5');

        const panel = main().getByRole('tabpanel', {name: 'Nutzungseinlagen'});
        expect(within(panel).getByTestId('ea-asset-groups-panel'))
            .toHaveAttribute('data-scope', 'nutzungseinlage');
        expect(screen.queryByTestId('ea-asset-groups-link')).not.toBeInTheDocument();
    });

    it('zeigt Anlagegruppen im Anlagenverzeichnis-Tab', () => {
        mockHooks();
        renderView('/steuern?bereich=anlagen&jahr=2026&monat=5');

        const panel = main().getByRole('tabpanel', {name: 'Anlagenverzeichnis'});
        expect(within(panel).getByTestId('ea-asset-groups-panel'))
            .toHaveAttribute('data-scope', 'business');
    });

    it('hat keinen zweiten Einstellungen-Knopf im Kopf (NAV-08)', () => {
        mockHooks();
        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(screen.queryByRole('button', {name: 'Einstellungen'})).not.toBeInTheDocument();
        expect(screen.getByRole('tab', {name: 'Einstellungen'})).toBeInTheDocument();
    });

    it('zeigt in den Kennzahlen „wird geladen“ statt 0,00 €, solange Buchungen fehlen (NAV-05)', () => {
        mockHooks();
        vi.mocked(useEaEntries).mockReturnValue({
            data: undefined, error: undefined, isLoading: true, mutate: vi.fn(),
        } as unknown as ReturnType<typeof useEaEntries>);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        expect(screen.getByTestId('ea-year-balance')).toHaveTextContent('wird geladen …');
        expect(screen.getByTestId('ea-month-balance-5')).toHaveTextContent('wird geladen …');
    });

    it('zeigt ein Fehlerbanner mit Retry, wenn die Shell-Daten nicht laden (NAV-05)', async () => {
        mockHooks();
        const mutate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useEaEntries).mockReturnValue({
            data: undefined, error: new Error('offline'), isLoading: false, mutate,
        } as unknown as ReturnType<typeof useEaEntries>);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const banner = screen.getByTestId('ea-shell-load-error');
        expect(banner).toBeVisible();
        await userEvent.click(within(banner).getByRole('button', {name: 'Erneut laden'}));
        expect(mutate).toHaveBeenCalledTimes(1);
    });
});

describe('Reisekosten-Ziel aus dem Upload-Intake (#305)', () => {
    it('reicht die geprüfte Datei an den Reisen-Tab weiter, ohne vorher zu schreiben', async () => {
        vi.mocked(createEaEntry).mockClear();
        vi.mocked(uploadEaDocument).mockClear();
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview', filename: 'reise-beleg.pdf', mime: 'application/pdf',
            size: 8, booking_source: null,
        });

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const file = new File(['%PDF-1.4'], 'reise-beleg.pdf', {type: 'application/pdf'});
        fireEvent.change(main().getByLabelText('Datei auswählen'), {target: {files: [file]}});

        await waitFor(() => expect(classifyEaIntakeFile).toHaveBeenCalledWith(file));
        const preview = screen.getByTestId('ea-intake-preview-dialog');
        await userEvent.click(within(preview).getByTestId('ea-intake-action-travel'));

        await waitFor(() => expect(main().getByTestId('ea-travel-intake-file'))
            .toHaveTextContent('reise-beleg.pdf'));
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });

    it('nimmt die geprüfte Datei auch im bereits geöffneten Reisen-Tab an', async () => {
        vi.mocked(createEaEntry).mockClear();
        vi.mocked(uploadEaDocument).mockClear();
        vi.mocked(classifyEaIntakeFile).mockClear();
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'preview', filename: 'direkt-reisen.pdf', mime: 'application/pdf',
            size: 8, booking_source: null,
        });

        renderView('/steuern?bereich=reisen&jahr=2026&monat=5');

        // Das Panel ist hier bereits gemountet; ein Drop darf nicht an einem
        // Mount-Snapshot des Belegs vorbeilaufen.
        expect(main().getByRole('heading', {name: 'Reisekosten', level: 2})).toBeVisible();
        expect(main().queryByTestId('ea-travel-intake-file')).not.toBeInTheDocument();

        const overview = main().getByText('Monatsübersicht').closest('section');
        expect(overview).not.toBeNull();
        const file = new File(['%PDF-1.4'], 'direkt-reisen.pdf', {type: 'application/pdf'});
        fireEvent.dragOver(overview as Element, {dataTransfer: {files: []}});
        fireEvent.drop(overview as Element, {dataTransfer: {files: [file]}});

        await waitFor(() => expect(classifyEaIntakeFile).toHaveBeenCalledWith(file));
        const preview = screen.getByTestId('ea-intake-preview-dialog');
        await userEvent.click(within(preview).getByTestId('ea-intake-action-travel'));

        expect(main().getByTestId('ea-travel-intake-file')).toHaveTextContent('direkt-reisen.pdf');
        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(createEaEntry).not.toHaveBeenCalled();
    });
});

describe('Signierte Monats-PDF mit Duplikat-Treffer aus dem Intake (#403)', () => {
    const strongHit = {
        id: 88,
        original_name: 'Monatsbericht-2026-10.pdf',
        year: 2026,
        month: 10,
        receipt_no: null,
        sha256_match: false,
        text_score: 0.9,
        amount_cents: 234500,
        similarity: 'very_likely' as const,
        reasons: ['text_similarity'],
        requires_choice: true,
        month_locked: true,
        linked_entry_ids: [],
        linked_entries: [],
    };

    async function openMonthlyPreview() {
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'signed_monthly',
            year: 2026,
            month: 11,
            document_name: 'Monatsbericht-2026-11.pdf',
            similar_documents: [strongHit],
        });
        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const file = new File(['%PDF-1.4'], 'Monatsbericht-2026-11.pdf', {type: 'application/pdf'});
        fireEvent.change(screen.getByTestId('ea-header-file-input'), {target: {files: [file]}});

        await waitFor(() => expect(classifyEaIntakeFile).toHaveBeenCalledWith(file));
        const preview = await screen.findByTestId('ea-intake-preview-dialog');
        return {file, preview};
    }

    it('lädt die neue Monatsdatei erst nach „trotzdem hochladen“ genau einmal hoch', async () => {
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset().mockResolvedValue({document: {id: 99}} as never);
        const {file, preview} = await openMonthlyPreview();

        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
        expect(within(preview).getByTestId('ea-intake-similar-88')).toHaveTextContent('Monatsbericht-2026-10.pdf');
        expect(within(preview).getByTestId('ea-intake-action-upload-monthly')).toBeVisible();

        await userEvent.click(within(preview).getByTestId('ea-intake-action-upload-monthly'));

        await waitFor(() => expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledTimes(1));
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({year: 2026, month: 11, file});
        expect(await screen.findByText(
            'Die signierte Monatsbericht-PDF Monatsbericht-2026-11.pdf für 11/2026 wurde hochgeladen.',
        )).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByTestId('ea-intake-preview-dialog')).not.toBeInTheDocument());
    });

    it('zeigt bei Ablehnung des Monats-Uploads die deutsche Servermeldung als Toast', async () => {
        const cause = Object.assign(new Error('already signed'), {
            info: {error: 'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.'},
            status: 409,
        });
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset().mockRejectedValue(cause);
        const {preview} = await openMonthlyPreview();

        await userEvent.click(within(preview).getByTestId('ea-intake-action-upload-monthly'));

        expect(await screen.findByText('Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.'))
            .toBeInTheDocument();
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledTimes(1);
        await waitFor(() => expect(screen.queryByTestId('ea-intake-preview-dialog')).not.toBeInTheDocument());
    });

    it('lädt bei „Abbrechen“ nichts hoch', async () => {
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset().mockResolvedValue({document: {id: 99}} as never);
        const {preview} = await openMonthlyPreview();

        await userEvent.click(within(preview).getByRole('button', {name: 'Abbrechen'}));

        await waitFor(() => expect(screen.queryByTestId('ea-intake-preview-dialog')).not.toBeInTheDocument());
        expect(uploadSignedMonthlyEaDocument).not.toHaveBeenCalled();
    });

    // #402/Item 14: der Auto-Zweig ohne ähnlichen Treffer — die Erkennung
    // allein lädt hoch, ganz ohne Vorschau-Dialog und Auswahl-Klick.
    it('lädt ohne ähnlichen Treffer automatisch hoch, ganz ohne Vorschau (#402)', async () => {
        mockHooks();
        vi.mocked(classifyEaIntakeFile).mockResolvedValue({
            kind: 'signed_monthly',
            year: 2026,
            month: 11,
            document_name: 'Monatsbericht-2026-11.pdf',
            similar_documents: [],
        });
        vi.mocked(uploadSignedMonthlyEaDocument).mockReset().mockResolvedValue({document: {id: 99}} as never);
        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        const file = new File(['%PDF-1.4'], 'Monatsbericht-2026-11.pdf', {type: 'application/pdf'});
        fireEvent.change(screen.getByTestId('ea-header-file-input'), {target: {files: [file]}});

        await waitFor(() => expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledTimes(1));
        expect(uploadSignedMonthlyEaDocument).toHaveBeenCalledWith({year: 2026, month: 11, file});
        expect(screen.queryByTestId('ea-intake-preview-dialog')).not.toBeInTheDocument();
        expect(await screen.findByText(
            'Die signierte Monatsbericht-PDF Monatsbericht-2026-11.pdf für 11/2026 wurde hochgeladen.',
        )).toBeInTheDocument();
        await waitFor(() => expect(screen.queryByTestId('ea-intake-preview-dialog')).not.toBeInTheDocument());
    });
});

describe('ManagementEaView Steuer-Tab und Rechnungskorrektur (AW-01/RE-05)', () => {
    beforeEach(() => {
        locationKeys.length = 0;
    });

    // AW-01: der Gewinn-Vorbehalt des ESt-Panels ist Mount-Zustand. Ohne
    // `key={year}` (wie beim USt-Panel) behielt ein Jahreswechsel den Gewinn
    // des Vorjahres, obwohl `defaultProfitCents` schon das neue Jahr trug.
    it('zieht beim Jahreswechsel den Gewinn des neuen Jahres in die ESt (AW-01)', async () => {
        mockHooks({activeYears: [2025, 2026], bookableYears: [2025, 2026]});
        vi.mocked(useEaSummary).mockImplementation((year?: number) =>
            swrResult<ReturnType<typeof useEaSummary>>({
                ...summary,
                year: year ?? 2026,
                profit_cents: (year ?? 2026) === 2026 ? 85000 : 12345,
            }));

        renderView('/steuern?bereich=steuer&jahr=2026&monat=5');

        expect(screen.getByLabelText('Gewinn (€)')).toHaveValue('850,00');

        await userEvent.selectOptions(screen.getByRole('combobox', {name: 'Jahr'}), '2025');

        expect(screen.getByLabelText('Gewinn (€)')).toHaveValue('123,45');
    });

    // RE-05: die Kappung braucht die Jahresbuchungen; ohne `entries` kennt
    // der Dialog nur den Ursprungsbetrag und verweist auf den Server.
    it('übergibt dem Korrektur-Dialog alle Jahresbuchungen zur Kappung (RE-05)', async () => {
        mockHooks({entryMonths: []});
        mockMonthEntries([
            monthCardEntry({
                id: 1, month: 5, direction: 'income',
                amount_cents: 120000, business_amount_cents: 120000,
                receipt_no: 'P-2026-0005-0001', correctable: true,
            }),
            monthCardEntry({
                id: 2, month: 5, direction: 'expense',
                amount_cents: -30000, business_amount_cents: -30000,
                category: 'Rechnungskorrektur', receipt_no: 'P-2026-0005-0001',
                external_id: 'invoice-correction:P-2026-0005-0001:30000:2026-5-4',
            }),
        ]);

        renderView('/steuern?bereich=buchungen&jahr=2026&monat=5');

        // BE-07: kontextreicher Name („Korrektur: Art, Nummer, Betrag“).
        await userEvent.click(screen.getAllByRole('button', {name: /^Korrektur:/})[0]!);

        const dialog = await screen.findByRole('dialog', {name: 'Rechnungskorrektur'});
        expect(within(dialog).getByText('Bereits korrigiert')).toBeVisible();
        expect(within(dialog).getByText(/300,00\s*€/)).toBeVisible();
        expect(within(dialog).getByText('Noch möglich')).toBeVisible();
        expect(within(dialog).getAllByText(/900,00\s*€/).length).toBeGreaterThanOrEqual(1);
        expect(within(dialog).queryByText(/Bereits gebuchte Teilrückzahlungen werden vom Server/))
            .not.toBeInTheDocument();
    });
});
