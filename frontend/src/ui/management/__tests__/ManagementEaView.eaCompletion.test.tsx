import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import UIProvider from '../../components/UIProvider';
import { apiDownload } from '../../../api';
import { useBrand } from '../../../logic/useBrand';
import { useBillingDetails } from '../../../logic/useLicenseTerms';
import { usePermissions, type Permissions } from '../../../logic/usePermissions';
import {
    createEaInterneAusgabe,
    prepareEaClosing,
    saveEaSettings,
    useEaAnalytics,
    useEaAusfuellhilfe,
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
    useEaYears,
    type EaClosingPreparationResponse,
} from '../../../logic/useEa';
import { renderWithProviders } from '../../../test-setup';
import ManagementEaView from '../ManagementEaView';

vi.mock('../../../logic/useBrand', () => ({useBrand: vi.fn()}));
// #168: Einstellungs- und Arten-Formular lesen die Rolle.
vi.mock('../../../logic/usePermissions', () => ({usePermissions: vi.fn()}));

vi.mock('../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api')>();
    return {...actual, apiDownload: vi.fn()};
});
vi.mock('../../../logic/useLicenseTerms', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useLicenseTerms')>();
    return {...actual, useBillingDetails: vi.fn()};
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
        useEaAnalytics: vi.fn(),
        useEaAusfuellhilfe: vi.fn(),
        useEaIncomeTypeAnalytics: vi.fn(),
        useEaExpenseTypeAnalytics: vi.fn(),
        useEaPaymentReconciliation: vi.fn(),
        createEaEntry: vi.fn(),
        createEaCorrectionDocument: vi.fn(),
        closeEaMonth: vi.fn(),
        uploadEaDocument: vi.fn(),
        deleteEaDocument: vi.fn(),
        eaDocumentDownloadUrl: vi.fn(() => '/api/management/ea/documents/1/download'),
        createEaHour: vi.fn(),
        createEaWarehouse: vi.fn(),
        createEaSignature: vi.fn(),
        fetchEaComparison: vi.fn(),
        calculateEaVat: vi.fn(),
        calculateEaTravel: vi.fn(),
        calculateEaIncomeTax: vi.fn(),
        createEaInterneAusgabe: vi.fn(),
        importEaEntries: vi.fn(),
        saveEaSettings: vi.fn(),
        prepareEaClosing: vi.fn(),
    };
});

const preparationResponse: EaClosingPreparationResponse = {
    prepared: {ang: 1, ne: 1, ne_group: 0, ia: 0, wechsel: 0, nea: 0, r: 0, afa: 1, ne_sammel: 0, afa_sammel: 0},
    year: 2026,
    month: null,
};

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

function swrResult<R>(data: unknown): R {
    return {data, error: undefined, isLoading: false, mutate: vi.fn()} as unknown as R;
}

function mockHooks(isSuperAdmin = true) {
    vi.mocked(usePermissions).mockReturnValue(permissions(isSuperAdmin));
    vi.mocked(useBrand).mockReturnValue({
        brand: 'test-brand',
        config: null,
        logoSrc: '/brands/test-brand/android-chrome-192x192.png',
        svgUrl: '/brands/test-brand/safari-pinned-tab.svg',
        portalName: 'Test-Portal',
        impressumUrl: null,
        features: {},
        theme: {light: 'rp-light', dark: 'rp-dark'},
        primaryColor: '#1E5631',
        secondaryColor: '#A4B494',
    });
    vi.mocked(useBillingDetails).mockReturnValue({
        billingDetails: undefined,
        isLoading: false,
        updateBillingDetails: vi.fn(),
    });
    vi.mocked(useEaYears).mockReturnValue(swrResult<ReturnType<typeof useEaYears>>({
        pinned_years: [2024, 2025, 2026],
        bookable_years: [2026],
        last_pinned_year: 2026,
        default_year: 2026,
        active_years: [2026],
    }));
    vi.mocked(useEaReference).mockReturnValue(swrResult<ReturnType<typeof useEaReference>>(undefined));
    vi.mocked(useEaDocuments).mockReturnValue(swrResult<ReturnType<typeof useEaDocuments>>({documents: []}));
    vi.mocked(useEaWarehouse).mockReturnValue(swrResult<ReturnType<typeof useEaWarehouse>>({entries: [], total_cents: 0}));
    vi.mocked(useEaSignatures).mockReturnValue(swrResult<ReturnType<typeof useEaSignatures>>({signatures: []}));
    vi.mocked(useEaAnalytics).mockReturnValue(swrResult<ReturnType<typeof useEaAnalytics>>({
        by_customer: [], by_project: [], by_month: [],
    }));
    vi.mocked(useEaAusfuellhilfe).mockReturnValue(swrResult<ReturnType<typeof useEaAusfuellhilfe>>({
        year: 2026,
        units: {money: 'cents', time: 'minutes', rate: 'per-10000'},
        notice: '',
        sections: [],
        empty_is_null: true,
    }));
    const emptyMatrix = {types: [], month_totals: {}, total_cents: 0, booked_cents: 0, delta_cents: 0, match: true};
    vi.mocked(useEaIncomeTypeAnalytics).mockReturnValue(swrResult<ReturnType<typeof useEaIncomeTypeAnalytics>>({year: 2026, kind: 'income', ...emptyMatrix}));
    vi.mocked(useEaExpenseTypeAnalytics).mockReturnValue(swrResult<ReturnType<typeof useEaExpenseTypeAnalytics>>({year: 2026, kind: 'expense', ...emptyMatrix}));
    vi.mocked(useEaPaymentReconciliation).mockReturnValue(swrResult<ReturnType<typeof useEaPaymentReconciliation>>({year: 2026, methods: []}));
    vi.mocked(useEaSettings).mockReturnValue(swrResult<ReturnType<typeof useEaSettings>>({
        business_year: 2026,
        default_business_share: 100,
        sv_mode: 'gsvg',
        kleinunternehmer: false,
    }));
    vi.mocked(useEaSummary).mockReturnValue(swrResult<ReturnType<typeof useEaSummary>>({
        year: 2026,
        entry_count: 1,
        asset_count: 0,
        income_cents: 0,
        expense_cents: 10000,
        afa_cents: 0,
        profit_cents: 0,
        open_documents: 3,
        signature_status: 'none',
    }));
    vi.mocked(useEaEntries).mockReturnValue(swrResult<ReturnType<typeof useEaEntries>>({
        entries: [{
            id: 1, year: 2026, month: 5, direction: 'expense', kind_type: 'Software',
            e1a_code: '9190', business_share: 100, amount_cents: 10000, business_amount_cents: 10000,
            vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: null, note: null,
        }],
        totals: {income_cents: 0, expense_cents: 10000},
    }));
    vi.mocked(useEaMonth).mockReturnValue(swrResult<ReturnType<typeof useEaMonth>>({
        year: 2026,
        month: 5,
        lines: [],
        totals: {income_cents: 0, expense_cents: 0, warehouse_cents: 0, vat_cents: 0, hours_minutes: 0},
        checks: [],
        social_insurance: {amounts_cents: {}, rates_per_10000: {}},
        income_tax: {profit_cents: 0, tax_cents: 0},
        report: {status: 'open', closed_at: null},
        signature: {status: 'none', provider: null, is_test: false},
        e1_by_code: {'9040': {income_cents: 10000, expense_cents: 0}},
    }));
    vi.mocked(useEaHours).mockReturnValue(swrResult<ReturnType<typeof useEaHours>>({hours: [], total_minutes: 90}));
    vi.mocked(useEaHelpTexts).mockReturnValue(swrResult<ReturnType<typeof useEaHelpTexts>>({help: []}));
}

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location-search">{location.search}</output>;
}

function renderView(entry = '/steuern') {
    return renderWithProviders(
        <MemoryRouter initialEntries={[entry]}>
            <UIProvider>
                <ManagementEaView/>
                <LocationProbe/>
            </UIProvider>
        </MemoryRouter>,
    );
}

function stubObjectUrl() {
    const createObjectURL = vi.fn(() => 'blob:month-pdf');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
    return {createObjectURL, revokeObjectURL};
}

/**
 * The cockpit defaults to the running month, so month-specific assertions pin
 * the date instead of depending on the day the suite runs.
 */
async function withFakeDate(isoDate: string, run: () => void | Promise<void>) {
    vi.useFakeTimers({toFake: ['Date']});
    vi.setSystemTime(new Date(isoDate));
    try {
        await run();
    } finally {
        vi.useRealTimers();
    }
}

describe('ManagementEaView EAR completion UI', () => {
    beforeEach(() => {
        vi.mocked(apiDownload).mockReset();
        vi.mocked(prepareEaClosing).mockReset().mockResolvedValue(preparationResponse);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('creates month reports implicitly instead of offering a no-op creation action', () => {        mockHooks();
        renderView();

        // Ein offener Monat entsteht beim Abschließen (updateOrCreate) und wird
        // ohne Datensatz als `open` gelesen; ein Knopf "Neuer Monat" hätte
        // keine sichtbare Wirkung. Deshalb bietet die Monatsleiste ihn nicht an.
        expect(screen.queryByRole('button', {name: 'Neuer Monat'})).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Ganzes Jahr anlegen'})).not.toBeInTheDocument();
    });

    it('shows the month header counts and the single sign-month action without a global share banner', () => {
        mockHooks();
        renderView();

        // D-95: the Betriebsanteil help lives in the dialog, not as a page banner.
        expect(screen.queryByText(/Betriebsanteil-Hilfe:/)).not.toBeInTheDocument();
        expect(screen.getByText('0 Belege')).toBeVisible();
        expect(screen.getByText('Stunden: 1 h 30 min')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Monat signieren'})).toBeEnabled();
        expect(screen.queryByRole('button', {name: 'PDF herunterladen'})).not.toBeInTheDocument();
    });

    it('shows the missing receipts of an incomplete month instead of a raw JSON page (#91)', async () => {
        await withFakeDate('2026-05-10T12:00:00', async () => {
            mockHooks();
            vi.mocked(apiDownload).mockRejectedValue(Object.assign(
                new Error('Unvollständige Beleglage: 2 Beleg(e) ohne Dokument.'),
                {
                    status: 422,
                    info: {
                        message: 'Der Monat 05/2026 ist unvollständig: 2 Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor dem Monatsbericht.',
                        error: 'Unvollständige Beleglage: 2 Beleg(e) ohne Dokument.',
                        missing_receipts: ['R-1', 'R-2'],
                        count: 2,
                    },
                },
            ));
            const {createObjectURL} = stubObjectUrl();
            const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

            renderView();
            await userEvent.click(screen.getByRole('button', {name: 'Monat signieren'}));
            const dialog = screen.getByRole('dialog', {name: 'Monat signieren'});
            await userEvent.click(within(dialog).getByTestId('ea-monthly-signature-download'));

            const alert = await within(dialog).findByTestId('ea-monthly-signature-download-error');
            expect(alert).toHaveTextContent('Der Monat 05/2026 ist unvollständig: 2 Beleg(e) fehlen');
            expect(alert).toHaveTextContent('Fehlende Belege: R-1, R-2');
            expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/pdf/month?year=2026&month=5');
            expect(createObjectURL).not.toHaveBeenCalled();
            expect(click).not.toHaveBeenCalled();
            click.mockRestore();
        });
    });

    it('falls back to a German message when the failure carries no JSON body (#91)', async () => {
        mockHooks();
        vi.mocked(apiDownload).mockRejectedValue('boom');

        renderView();
        await userEvent.click(screen.getByRole('button', {name: 'Monat signieren'}));
        const dialog = screen.getByRole('dialog', {name: 'Monat signieren'});
        await userEvent.click(within(dialog).getByTestId('ea-monthly-signature-download'));

        const alert = await within(dialog).findByTestId('ea-monthly-signature-download-error');
        expect(alert).toHaveTextContent('Der Monatsbericht konnte nicht heruntergeladen werden.');
        expect(screen.getByRole('button', {name: 'Monat signieren'})).toBeEnabled();
    });

    it('downloads the month report as a blob with the server filename (#91)', async () => {
        await withFakeDate('2026-05-10T12:00:00', async () => {
            mockHooks();
            const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
            vi.mocked(apiDownload).mockResolvedValue({blob, filename: 'Monatsbericht-2026-5.pdf'});
            const {createObjectURL, revokeObjectURL} = stubObjectUrl();
            const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

            renderView();
            await userEvent.click(screen.getByRole('button', {name: 'Monat signieren'}));
            const dialog = screen.getByRole('dialog', {name: 'Monat signieren'});
            await userEvent.click(within(dialog).getByTestId('ea-monthly-signature-download'));

            await waitFor(() => expect(apiDownload).toHaveBeenCalledWith('/api/management/ea/pdf/month?year=2026&month=5'));
            await waitFor(() => expect(createObjectURL).toHaveBeenCalledWith(blob));
            expect(click).toHaveBeenCalledTimes(1);
            expect(revokeObjectURL).toHaveBeenCalledWith('blob:month-pdf');
            expect(within(dialog).getByTestId('ea-monthly-signature-success')).toHaveTextContent(
                'Der aktuelle Monatsbericht wurde heruntergeladen.',
            );
            expect(within(dialog).queryByTestId('ea-monthly-signature-download-error')).not.toBeInTheDocument();
            click.mockRestore();
        });
    });

    it('shows the business-vs-private bar and the open-documents / unsigned footer', () => {
        mockHooks();
        renderView();

        expect(screen.getByText('Betrieblich', {selector: 'span'})).toBeVisible();
        expect(screen.getByText('Privat', {selector: 'span'})).toBeVisible();
        expect(screen.getByText(/Betriebliche Einnahmen/)).toBeVisible();
        expect(screen.getByText('Offene Belege im Jahr 2026: 3')).toBeVisible();
        expect(screen.getByText('Monat nicht signiert')).toBeVisible();
    });

    it('creates an Interne Ausgabe from the month header dialog', async () => {
        await withFakeDate('2026-05-10T12:00:00', async () => {
            mockHooks();
            vi.mocked(createEaInterneAusgabe).mockResolvedValue({
                entry: {
                    id: 2, year: 2026, month: 5, day: 5, direction: 'expense', kind_type: 'Interne Ausgabe',
                    e1a_code: null, business_share: 100, amount_cents: 1234, business_amount_cents: 1234,
                    vat_kind: null, payment_method: null, project: null, customer: null, receipt_no: null, note: null,
                },
            });
            renderView();

            await userEvent.click(screen.getByRole('button', {name: '+ Interne Ausgabe'}));
            const dialog = screen.getByRole('dialog', {name: 'Interne Ausgabe erstellen'});
            const day = within(dialog).getByLabelText('Tag', {selector: 'input[name="day"]'});
            await userEvent.clear(day);
            await userEvent.type(day, '5');
            await userEvent.type(within(dialog).getByLabelText('Beschreibung'), 'Porto');
            await userEvent.type(within(dialog).getByLabelText('Betrag (€)'), '12,34');
            await userEvent.click(within(dialog).getByRole('button', {name: 'Interne Ausgabe speichern'}));

            expect(createEaInterneAusgabe).toHaveBeenCalledWith({
                year: 2026,
                month: 5,
                day: 5,
                description: 'Porto',
                amount_cents: 1234,
                business_share: 100,
            });
            expect(await within(dialog).findByRole('button', {name: 'PDF der internen Ausgabe herunterladen'})).toBeVisible();
        });
    });

    it('sends the optional own receipt number of the month Interne Ausgabe (#172)', async () => {
        await withFakeDate('2026-05-10T12:00:00', async () => {
            mockHooks();
            vi.mocked(createEaInterneAusgabe).mockResolvedValue({
                entry: {
                    id: 3, year: 2026, month: 5, day: 6, direction: 'expense', kind_type: 'Interne Ausgabe',
                    e1a_code: null, business_share: 100, amount_cents: 2000, business_amount_cents: 2000,
                    vat_kind: null, payment_method: null, project: null, customer: null,
                    receipt_no: 'EB-2026-003', own_receipt_no: 'PAP-2026-6', note: null,
                },
            });
            renderView();

            await userEvent.click(screen.getByRole('button', {name: '+ Interne Ausgabe'}));
            const dialog = screen.getByRole('dialog', {name: 'Interne Ausgabe erstellen'});
            const day = within(dialog).getByLabelText('Tag', {selector: 'input[name="day"]'});
            await userEvent.clear(day);
            await userEvent.type(day, '6');
            await userEvent.type(within(dialog).getByLabelText('Beschreibung'), 'Porto');
            await userEvent.type(within(dialog).getByLabelText('Betrag (€)'), '20');
            await userEvent.type(within(dialog).getByLabelText('Eigene Belegnummer'), 'PAP-2026-6');
            await userEvent.click(within(dialog).getByRole('button', {name: 'Interne Ausgabe speichern'}));

            expect(createEaInterneAusgabe).toHaveBeenCalledWith({
                year: 2026,
                month: 5,
                day: 6,
                description: 'Porto',
                amount_cents: 2000,
                business_share: 100,
                own_receipt_no: 'PAP-2026-6',
            });
        });
    });

    it('rejects an invalid Interne Ausgabe with inline German errors and no API call', async () => {
        mockHooks();
        vi.clearAllMocks();
        renderView();

        await userEvent.click(screen.getByRole('button', {name: '+ Interne Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Interne Ausgabe erstellen'});
        const day = within(dialog).getByLabelText('Tag', {selector: 'input[name="day"]'});
        await userEvent.clear(day);
        await userEvent.type(day, '32');
        await userEvent.type(within(dialog).getByLabelText('Betrag (€)'), 'abc');
        // #175: die Meldungen entstehen beim Ändern des jeweiligen Feldes; ein
        // nie berührtes Feld zeigt seinen Fehler erst nach dem Absenden.
        const description = within(dialog).getByLabelText('Beschreibung');
        await userEvent.type(description, 'x');
        await userEvent.clear(description);

        expect(within(dialog).getByText('Tag zwischen 1 und 31 angeben')).toBeVisible();
        expect(within(dialog).getByText('Bitte eine Beschreibung angeben')).toBeVisible();
        expect(within(dialog).getByText('Bitte einen Betrag wie 1.234,56 angeben')).toBeVisible();
        expect(within(dialog).getByRole('button', {name: 'Interne Ausgabe speichern'})).toBeDisabled();
        expect(createEaInterneAusgabe).not.toHaveBeenCalled();
    });

    it('rejects a Betriebsanteil outside the 5-% steps', async () => {
        mockHooks();
        vi.clearAllMocks();
        renderView();

        await userEvent.click(screen.getByRole('button', {name: '+ Interne Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Interne Ausgabe erstellen'});
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await userEvent.clear(share);
        await userEvent.type(share, '7');
        await userEvent.type(within(dialog).getByLabelText('Beschreibung'), 'Porto');
        await userEvent.type(within(dialog).getByLabelText('Betrag (€)'), '5');
        await userEvent.click(within(dialog).getByRole('button', {name: 'Interne Ausgabe speichern'}));

        expect(within(dialog).getByText('Betriebsanteil in 5-%-Schritten von 0 bis 100 angeben')).toBeVisible();
        expect(createEaInterneAusgabe).not.toHaveBeenCalled();
    });

    it('rejects a zero-amount Interne Ausgabe (backend requires min:1)', async () => {
        mockHooks();
        vi.clearAllMocks();
        renderView();

        await userEvent.click(screen.getByRole('button', {name: '+ Interne Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Interne Ausgabe erstellen'});
        const day = within(dialog).getByLabelText('Tag', {selector: 'input[name="day"]'});
        await userEvent.clear(day);
        await userEvent.type(day, '5');
        await userEvent.type(within(dialog).getByLabelText('Beschreibung'), 'Null');
        const amount = within(dialog).getByLabelText('Betrag (€)');
        await userEvent.type(amount, '0');
        const share = within(dialog).getByLabelText('Betriebsanteil (%)');
        await userEvent.clear(share);
        await userEvent.type(share, '0');
        await userEvent.click(within(dialog).getByRole('button', {name: 'Interne Ausgabe speichern'}));

        expect(within(dialog).getByText('Bitte einen Betrag wie 1.234,56 angeben')).toBeVisible();
        expect(createEaInterneAusgabe).not.toHaveBeenCalled();
    });

    it('saves EAR settings from the Einstellungen tab', async () => {
        mockHooks();
        vi.mocked(saveEaSettings).mockResolvedValue(undefined);
        renderView();

        await userEvent.click(screen.getByRole('tab', {name: 'Einstellungen'}));
        expect(screen.getByRole('heading', {name: 'EAR-Einstellungen'})).toBeVisible();

        await userEvent.click(screen.getByRole('button', {name: 'Einstellungen speichern'}));

        expect(saveEaSettings).toHaveBeenCalledWith({
            default_business_share: 100,
            sv_mode: 'gsvg',
            kleinunternehmer: false,
        });
        expect(await screen.findByText('Die EAR-Einstellungen wurden gespeichert.')).toBeVisible();
    });

    // #168: der gespeicherte Standard-Betriebsanteil hatte keinen Verbraucher;
    // der Buchungsdialog startete immer mit 100 %.
    it('startet neue Buchungen mit dem gespeicherten Standard-Betriebsanteil (#168)', async () => {
        mockHooks();
        vi.mocked(useEaSettings).mockReturnValue(swrResult<ReturnType<typeof useEaSettings>>({
            business_year: 2026,
            default_business_share: 60,
            sv_mode: 'gsvg',
            kleinunternehmer: false,
        }));
        renderView();

        await userEvent.click(screen.getByRole('button', {name: '+ Ausgabe'}));
        const dialog = screen.getByRole('dialog', {name: 'Neue Ausgabe'});
        expect(within(dialog).getByLabelText('Betriebsanteil (%)')).toHaveValue(60);
        expect(within(dialog).getByText('Privatanteil: 40 %')).toBeVisible();
    });

    // #168: das Schreiben der Einstellungen ist super_admin-exklusiv; für jede
    // andere EA-Rolle bleibt das Formular lesbar, aber gesperrt.
    it('rendert die EAR-Einstellungen für Nicht-Super-Admins nur lesbar (#168)', async () => {
        mockHooks(false);
        vi.mocked(saveEaSettings).mockClear();
        renderView();

        await userEvent.click(screen.getByRole('tab', {name: 'Einstellungen'}));
        expect(screen.getByTestId('ea-settings-readonly'))
            .toHaveTextContent('Nur Super-Admins können die EAR-Einstellungen ändern');
        expect(screen.queryByTestId('ea-settings-validity')).not.toBeInTheDocument();
        expect(screen.getByLabelText('Standard-Betriebsanteil (%)')).toBeDisabled();
        expect(screen.getByLabelText('SV-Modus')).toBeDisabled();
        expect(screen.getByLabelText('Kleinunternehmer')).toBeDisabled();
        expect(screen.getByRole('button', {name: 'Einstellungen speichern'})).toBeDisabled();

        await userEvent.click(screen.getByRole('button', {name: 'Einstellungen speichern'}));
        expect(saveEaSettings).not.toHaveBeenCalled();
    });

    it('links one PDF per directory with its own scope and passes month E1A/E1B rows to the tax panel', async () => {
        mockHooks();
        stubObjectUrl();
        vi.mocked(apiDownload).mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: null,
        });
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        renderView();

        await userEvent.click(screen.getByRole('tab', {name: 'Anlagenverzeichnis'}));
        await userEvent.click(screen.getByRole('button', {name: 'Anlagenverzeichnis als PDF'}));
        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(
            '/api/management/ea/pdf/assets?year=2026&scope=business',
        ));
        expect(prepareEaClosing).toHaveBeenCalledOnce();
        expect(prepareEaClosing).toHaveBeenCalledWith(2026);
        expect(vi.mocked(prepareEaClosing).mock.invocationCallOrder[0])
            .toBeLessThan(vi.mocked(apiDownload).mock.invocationCallOrder[0]);
        expect(screen.getAllByRole('button', {name: /als PDF/})).toHaveLength(1);

        await userEvent.click(screen.getByRole('tab', {name: 'Nutzungseinlagen'}));
        await userEvent.click(screen.getByRole('button', {name: 'Nutzungseinlagen als PDF'}));
        await waitFor(() => expect(apiDownload).toHaveBeenCalledWith(
            '/api/management/ea/pdf/assets?year=2026&scope=nutzungseinlage',
        ));
        expect(prepareEaClosing).toHaveBeenCalledTimes(2);
        expect(screen.getAllByRole('button', {name: /als PDF/})).toHaveLength(1);
        expect(screen.queryByRole('button', {name: 'Anlagenverzeichnis als PDF'})).not.toBeInTheDocument();

        await userEvent.click(screen.getByRole('tab', {name: 'Steuer'}));
        // AW-12: die Überschrift trägt den Zeitraum der Monatsdaten.
        expect(screen.getByRole('heading', {name: /E1A\/E1B je Kennzahl/})).toBeVisible();
        // #252: the Kennzahl keeps its group prefix so 9135 stays unambiguous.
        expect(screen.getByText('E1A 9040')).toBeVisible();
        click.mockRestore();
    });

    it('shows the German closing-preparation failure without downloading a directory PDF', async () => {
        mockHooks();
        vi.mocked(prepareEaClosing).mockRejectedValue(Object.assign(
            new Error('Jahr nicht buchbar.'),
            {
                status: 422,
                info: {message: 'Das Jahr 2026 ist nicht als Buchungsjahr verfügbar.'},
            },
        ));
        renderView();

        await userEvent.click(screen.getByRole('tab', {name: 'Anlagenverzeichnis'}));
        await userEvent.click(screen.getByRole('button', {name: 'Anlagenverzeichnis als PDF'}));

        expect(await screen.findByTestId('ea-pdf-assets-error')).toHaveTextContent(
            'Das Jahr 2026 ist nicht als Buchungsjahr verfügbar.',
        );
        expect(apiDownload).not.toHaveBeenCalled();
    });

    it('opens the FinanzOnline transfer aid as its own addressable dialog (#495/#496)', async () => {
        mockHooks();
        renderView();
        const user = userEvent.setup();

        await user.click(screen.getByRole('tab', {name: 'Steuer'}));
        await user.click(screen.getByRole('button', {name: 'Übertragungshilfe öffnen'}));

        const dialog = await screen.findByRole('dialog', {name: 'Werte für FinanzOnline'});
        expect(dialog).toBeInTheDocument();
        expect(screen.getByTestId('location-search')).toHaveTextContent('dialog=ausfuellhilfe');

        // Die Adresse bleibt beim Tab-Wechsel gültig (nur `bereich` ändert sich).
        await user.click(screen.getByRole('tab', {name: 'Anlagenverzeichnis'}));
        expect(screen.getByTestId('location-search')).toHaveTextContent('dialog=ausfuellhilfe');

        await user.click(within(dialog).getByRole('button', {name: 'Schließen'}));
        await waitFor(() => expect(
            screen.queryByRole('dialog', {name: 'Werte für FinanzOnline'}),
        ).not.toBeInTheDocument());
        expect(screen.getByTestId('location-search')).not.toHaveTextContent('dialog=ausfuellhilfe');
    });

    it('opens the transfer aid directly from its deep link (#495/#496)', () => {
        mockHooks();
        renderView('/steuern?dialog=ausfuellhilfe');

        expect(screen.getByRole('dialog', {name: 'Werte für FinanzOnline'})).toBeInTheDocument();
        expect(screen.getByTestId('location-search')).toHaveTextContent('dialog=ausfuellhilfe');
    });
});
