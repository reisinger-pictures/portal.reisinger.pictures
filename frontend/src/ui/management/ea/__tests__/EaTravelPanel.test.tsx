import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
    calculateEaTravel,
    uploadEaDocument,
    type EaReference,
    type EaTravelDayRow,
    type EaTravelNightRow,
    type EaTravelResult,
} from '../../../../logic/useEa';
import {
    createEaTravelTrip,
    deleteEaTravelTrip,
    isDuplicateTravelReceiptNo,
    useEaTravelTrips,
    type EaTravelTrip,
} from '../../../../logic/eaTravelApi';
import { renderWithProviders } from '../../../../test-setup';
import EaTravelPanel from '../EaTravelPanel';

const {confirmMock} = vi.hoisted(() => ({confirmMock: vi.fn()}));

// #209: the panel uses the project dialog, not window.confirm.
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
    return {
        ...actual,
        calculateEaTravel: vi.fn(),
        uploadEaDocument: vi.fn(),
    };
});

vi.mock('../../../../logic/eaTravelApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../../logic/eaTravelApi')>();
    return {
        ...actual,
        createEaTravelTrip: vi.fn(),
        deleteEaTravelTrip: vi.fn(),
        useEaTravelTrips: vi.fn(),
    };
});

function swrResult<R>(data: unknown, mutate: () => Promise<unknown> = vi.fn()): R {
    return {data, error: undefined, isLoading: false, mutate} as unknown as R;
}

const reference = {
    business_year: 2026,
    expense_kinds: [],
    income_kinds: [],
    vat_kinds: [],
    vehicle_types: [{name: 'Pkw', category: 'car'}],
    payment_methods: [],
    projects: [],
    travel: {
        countries: [{country: 'Österreich', day_cents: 3000, night_cents: 1700}],
        domestic: {day_cents: 3000, night_cents: 1700},
    },
    holidays: [],
    income_tax: {
        stages: [],
        tax_free_threshold_cents: 1353900,
        basic_allowance: {limit_cents: 3300000, rate_per_10000: 1500, maximum_cents: 495000},
    },
    social_insurance: {amounts_cents: {}, rates_per_10000: {}},
} as unknown as EaReference;

const dayPlan = (days: number, businessDays: number): EaTravelDayRow[] =>
    Array.from({length: days}, (_, index) => ({
        day: index + 1,
        business: index < businessDays,
        cents: index < businessDays ? 1500 : 0,
        reason: index < businessDays ? null : 'Privat – kein Abzug',
    }));

const nightPlan = (nights: number, businessNights: number): EaTravelNightRow[] =>
    Array.from({length: nights}, (_, index) => ({
        night: index + 1,
        business: index < businessNights,
        actual_cents: null,
        cents: index < businessNights ? 1700 : 0,
        reason: index < businessNights ? null : 'Privat – kein Abzug',
    }));

const calculated: EaTravelResult = {
    year: 2026,
    kilometres: 100,
    kilometre_cents: 5000,
    day_cents: 1500,
    night_cents: 0,
    total_cents: 6500,
    business_cents: 6500,
    days: 1,
    nights: 0,
    business_days: 1,
    business_nights: 0,
    day_plan: dayPlan(1, 1),
    night_plan: nightPlan(0, 0),
    deductible: true,
    business_share: 100,
};

const splitResult = (overrides: Partial<EaTravelResult> = {}): EaTravelResult => ({
    ...calculated,
    days: 10,
    nights: 6,
    business_days: 4,
    business_nights: 5,
    day_cents: 6000,
    night_cents: 8500,
    total_cents: 21300,
    business_cents: 21300,
    day_plan: dayPlan(10, 4),
    night_plan: nightPlan(6, 5),
    ...overrides,
});

const savedTrip = (overrides: Partial<EaTravelTrip> = {}): EaTravelTrip => ({
    id: 7,
    year: 2026,
    month: 1,
    receipt_no: 'RE-1',
    vehicle: 'Pkw',
    kilometres: 120,
    start_km: null,
    end_km: null,
    passengers: 0,
    country: 'Österreich',
    purpose: null,
    e1a_code: '9160',
    deductible: true,
    days: 1,
    nights: null,
    business_days: null,
    business_nights: null,
    day_plan: null,
    night_plan: null,
    night_business_cents: null,
    meals: 0,
    with_receipts: true,
    business_share: 100,
    kilometre_cents: 5000,
    day_cents: 3000,
    night_cents: 0,
    total_cents: 8000,
    business_cents: 8000,
    actual_drive_cents: null,
    actual_night_cents: null,
    note: null,
    document_id: null,
    document_name: null,
    ...overrides,
});

function renderPanel(
    trips: EaTravelTrip[],
    mutate: () => Promise<unknown> = vi.fn(),
    ref: EaReference = reference,
    intakeFile: File | null = null,
) {
    vi.mocked(useEaTravelTrips).mockReturnValue(swrResult<ReturnType<typeof useEaTravelTrips>>(
        {
            trips,
            total_cents: trips.reduce((sum, trip) => sum + trip.total_cents, 0),
            business_cents: trips.reduce((sum, trip) => sum + trip.business_cents, 0),
        },
        mutate,
    ));
    return renderWithProviders(<EaTravelPanel reference={ref} year={2026} month={3} intakeFile={intakeFile}/>);
}

async function calculate(user: ReturnType<typeof userEvent.setup>) {
    const button = screen.getByRole('button', {name: 'Reisekosten berechnen'});
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    await screen.findByText('Betrieblicher Anteil');
}

async function setNumber(user: ReturnType<typeof userEvent.setup>, label: string, value: string) {
    // The label keeps its validation message, so query once before typing.
    const input = screen.getByLabelText(label);
    await user.clear(input);
    await user.type(input, value);
}

describe('EaTravelPanel (D-99, #120, #127, #285)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.mocked(calculateEaTravel).mockReset();
        vi.mocked(calculateEaTravel).mockResolvedValue(calculated);
        vi.mocked(createEaTravelTrip).mockReset();
        vi.mocked(createEaTravelTrip).mockResolvedValue({trip: savedTrip()});
        vi.mocked(deleteEaTravelTrip).mockReset();
        vi.mocked(deleteEaTravelTrip).mockResolvedValue(undefined);
        vi.mocked(useEaTravelTrips).mockReset();
        confirmMock.mockReset();
    });

    it('ist zunächst ein Rechner ohne Speicher- oder Listeninhalt', () => {
        renderPanel([]);

        expect(screen.getByRole('heading', {name: 'Reisekosten', level: 2})).toBeVisible();
        expect(screen.queryByRole('button', {name: 'Reise speichern'})).not.toBeInTheDocument();
        expect(screen.getByText('Noch keine Reise für diesen Monat gespeichert.')).toBeVisible();
    });

    it('sortiert Fahrzeug und Reiseziel, behält aber das erste Fahrzeug der Referenz (#235)', async () => {
        const user = userEvent.setup();
        const unsortedReference = {
            ...reference,
            vehicle_types: [
                {name: 'Privatauto', category: 'car'},
                {name: 'E-Bike', category: 'bike'},
                {name: 'Fahrrad', category: 'bike'},
            ],
            travel: {
                ...reference.travel,
                countries: [
                    {country: 'Deutschland', day_cents: 3000, night_cents: 1700},
                    {country: 'Österreich', day_cents: 3000, night_cents: 1700},
                    {country: 'Schweiz', day_cents: 3000, night_cents: 1700},
                ],
            },
        } as unknown as EaReference;
        renderPanel([], vi.fn(), unsortedReference);

        const vehicle = screen.getByLabelText('Fahrzeug') as HTMLSelectElement;
        expect(Array.from(vehicle.options).map((option) => option.textContent))
            .toEqual(['E-Bike', 'Fahrrad', 'Privatauto']);
        expect(vehicle.value).toBe('Privatauto');

        const country = screen.getByLabelText('Reiseziel') as HTMLSelectElement;
        expect(Array.from(country.options).map((option) => option.textContent))
            .toEqual(['Österreich', 'Deutschland', 'Schweiz']);

        await calculate(user);
        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({
            vehicle: 'Privatauto',
            country: 'Österreich',
        }));
    });

    it('berechnet mit Jahr und Monat aus dem Cockpit statt mit einer Konstante', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await calculate(user);

        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            month: 3,
            vehicle: 'Pkw',
            country: 'Österreich',
            purpose: 'Geschäftlich',
        }));
        expect(screen.getByText('Reise speichern', {selector: 'h3'})).toBeVisible();
    });

    it('füllt die Nächte mit Reisetage − 1 aus und leitet die Privatwerte ab (#285)', async () => {
        renderPanel([]);

        expect(screen.getByLabelText('Reisetage')).toHaveValue(1);
        expect(screen.getByLabelText('Nächte')).toHaveValue(0);
        expect(screen.getByLabelText('Geschäftliche Tage')).toHaveValue(1);
        expect(screen.getByLabelText('Geschäftliche Nächte')).toHaveValue(0);
        expect(screen.getByTestId('ea-travel-private-days')).toHaveTextContent('Private Tage: 0');
        expect(screen.getByTestId('ea-travel-private-nights')).toHaveTextContent('Private Nächte: 0');

        expect(screen.queryByLabelText('Betriebsanteil (%)')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Betriebliche Zeit (Minuten)')).not.toBeInTheDocument();
    });

    it('übermittelt 10 Tage / 6 Nächte / 4 Geschäftstage / 5 Geschäftsnächte ohne Prozent (#285)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue(splitResult());
        renderPanel([]);

        await setNumber(user, 'Reisetage', '10');
        expect(screen.getByLabelText('Nächte')).toHaveValue(9);
        await setNumber(user, 'Nächte', '6');
        await setNumber(user, 'Geschäftliche Tage', '4');
        await setNumber(user, 'Geschäftliche Nächte', '5');

        expect(screen.getByTestId('ea-travel-private-days')).toHaveTextContent('Private Tage: 6');
        expect(screen.getByTestId('ea-travel-private-nights')).toHaveTextContent('Private Nächte: 1');

        await calculate(user);

        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({
            days: 10,
            nights: 6,
            business_days: 4,
            business_nights: 5,
        }));
        const payload = vi.mocked(calculateEaTravel).mock.calls[0][0] as unknown as Record<string, unknown>;
        expect(payload).not.toHaveProperty('business_share');
        expect(payload).not.toHaveProperty('business_time_minutes');
    });

    it('behält eine vom Nutzer gesetzte Nachtzahl bei späteren Reisetagen (#285, Review F2)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        // Unberührt folgt `Nächte` weiterhin `Reisetage − 1`.
        await setNumber(user, 'Reisetage', '10');
        expect(screen.getByLabelText('Nächte')).toHaveValue(9);

        // Nach einer manuellen Eingabe darf ein späterer Tageswechsel den Wert
        // nicht mehr überschreiben.
        await setNumber(user, 'Nächte', '6');
        await setNumber(user, 'Reisetage', '12');
        expect(screen.getByLabelText('Nächte')).toHaveValue(6);
        expect(screen.getByTestId('ea-travel-private-nights')).toHaveTextContent('Private Nächte: 6');

        await calculate(user);
        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({days: 12, nights: 6}));
    });

    it('zeigt jede Zeile mit Nutzung, Betrag und Grund inline (#285)', async () => {
        const user = userEvent.setup();
        const cappedPlan = dayPlan(10, 4);
        cappedPlan[5] = {day: 6, business: true, cents: 0, reason: 'Nicht vergütet (5-Tage-Regel)'};
        const cappedNights = nightPlan(6, 6);
        cappedNights[5] = {
            night: 6, business: true, actual_cents: null, cents: 0,
            reason: 'Nicht vergütet (15-Nächte-Regel)',
        };
        vi.mocked(calculateEaTravel).mockResolvedValue(splitResult({
            day_plan: cappedPlan,
            night_plan: cappedNights,
            status: 'In diesem Monat sind bereits 10 betriebliche Nächte verbucht; für diese Reise bleiben 5 Nächte.',
        }));
        renderPanel([]);

        await calculate(user);

        expect(screen.getByTestId('ea-travel-day-overview')).toBeVisible();
        expect(screen.getByTestId('ea-travel-night-overview')).toBeVisible();
        expect(screen.getByTestId('ea-travel-day-row-1')).toHaveTextContent('Geschäftlich');
        expect(screen.getByTestId('ea-travel-day-row-5')).toHaveTextContent('Privat – kein Abzug');
        expect(screen.getByTestId('ea-travel-day-row-6')).toHaveTextContent('Nicht vergütet (5-Tage-Regel)');
        expect(screen.getByTestId('ea-travel-night-row-6')).toHaveTextContent('Nicht vergütet (15-Nächte-Regel)');
        expect(screen.getByTestId('ea-travel-day-overview')).toHaveTextContent(
            'Geschäftlich: 4 von 10 Tagen · Privat: 6 Tage · Tagesgeld 60,00 €',
        );
        expect(screen.getByTestId('ea-travel-night-overview')).toHaveTextContent(
            'Geschäftlich: 5 von 6 Nächten · Privat: 1 Nacht · Nächtigung 85,00 €',
        );
        expect(screen.getByTestId('ea-travel-overview-total')).toHaveTextContent(
            'Gesamt 213,00 € · Davon betrieblich 213,00 €',
        );
        expect(screen.getByTestId('ea-travel-rule-status')).toHaveTextContent('bereits 10 betriebliche Nächte verbucht');
    });

    it('rendert die Zeilen auf dem Telefon als Karten mit vollständigen Labels (#285)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue(splitResult());
        renderPanel([]);

        await calculate(user);

        const card = screen.getByTestId('ea-travel-night-card-1');
        expect(card).toHaveTextContent('Nacht');
        expect(card).toHaveTextContent('Nutzung');
        expect(card).toHaveTextContent('Ist-Kosten');
        expect(card).toHaveTextContent('Betrag');
        expect(card).toHaveTextContent('Hinweis');
        expect(screen.getByTestId('ea-travel-day-card-1')).toHaveTextContent('Geschäftlich');
        expect(screen.getByTestId('ea-travel-day-total-mobile')).toBeVisible();
        expect(screen.getByTestId('ea-travel-night-total-mobile')).toBeVisible();
    });

    it('markiert das Ergebnis bei jeder Eingabeänderung als veraltet (#285)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue(splitResult());
        renderPanel([]);

        await setNumber(user, 'Reisetage', '10');
        await setNumber(user, 'Nächte', '6');
        await setNumber(user, 'Geschäftliche Tage', '4');
        await calculate(user);
        expect(screen.queryByTestId('ea-travel-stale')).not.toBeInTheDocument();

        await setNumber(user, 'Geschäftliche Nächte', '4');
        expect(screen.getByTestId('ea-travel-overview')).toBeVisible();
        expect(screen.getByTestId('ea-travel-stale')).toHaveTextContent(/veraltet/);
        expect(screen.getByRole('button', {name: 'Reise speichern'})).toBeDisabled();
        expect(screen.getByTestId('ea-travel-save-blocker')).toHaveTextContent('neu berechnen');

        await calculate(user);
        expect(screen.queryByTestId('ea-travel-stale')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Reise speichern'})).toBeEnabled();

        await user.type(screen.getByLabelText('Ist-Kosten Nacht 1 (€)'), '90,00');
        expect(screen.getByTestId('ea-travel-stale')).toBeVisible();
    });

    it('übermittelt aufgeschlüsselte Ist-Kosten je Nacht in ganzen Cent (#285)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue(splitResult());
        renderPanel([]);

        await setNumber(user, 'Reisetage', '4');
        await setNumber(user, 'Nächte', '3');
        await setNumber(user, 'Geschäftliche Nächte', '3');
        await user.type(screen.getByLabelText('Ist-Kosten Nacht 1 (€)'), '90,00');
        await user.type(screen.getByLabelText('Ist-Kosten Nacht 3 (€)'), '25,00');
        await calculate(user);

        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({
            actual_night_cents: [9000, null, 2500],
        }));
    });

    it('validiert die whole Zahlen der Aufteilung an den Feldern (#285)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await setNumber(user, 'Reisetage', '2');
        await setNumber(user, 'Nächte', '3');
        expect(await screen.findByText('Die Nächte dürfen die Reisetage nicht überschreiten.')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();

        await setNumber(user, 'Nächte', '1');
        await setNumber(user, 'Geschäftliche Tage', '3');
        expect(await screen.findByText('Geschäftliche Tage dürfen die Reisetage nicht überschreiten.')).toBeVisible();

        await setNumber(user, 'Geschäftliche Tage', '2');
        await setNumber(user, 'Geschäftliche Nächte', '2');
        expect(await screen.findByText('Geschäftliche Nächte dürfen die Nächte nicht überschreiten.')).toBeVisible();
        expect(calculateEaTravel).not.toHaveBeenCalled();
    });

    it('setzt bei privater Veranlassung alle Geschäftseinheiten auf 0 (#285)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await setNumber(user, 'Reisetage', '6');
        await setNumber(user, 'Nächte', '5');
        await setNumber(user, 'Geschäftliche Tage', '2');
        await setNumber(user, 'Geschäftliche Nächte', '1');
        await user.selectOptions(screen.getByLabelText('Reiseveranlassung'), 'Privat');

        expect(screen.getByTestId('ea-travel-private-days')).toHaveTextContent('Private Tage: 6');
        expect(screen.getByTestId('ea-travel-private-nights')).toHaveTextContent('Private Nächte: 5');

        await calculate(user);
        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({
            purpose: 'Privat',
            business_days: 0,
            business_nights: 0,
        }));
    });

    it('prüft die Grenzen von Mitfahrern, Tagen und Kilometern am Feld (#120)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        const passengers = screen.getByLabelText('Mitfahrer');
        expect(passengers).toHaveAttribute('max', '6');
        await user.clear(passengers);
        await user.type(passengers, '7');
        expect(await screen.findByText('Bitte 0 bis 6 Mitfahrer angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();

        await user.clear(passengers);
        await user.type(passengers, '6');
        await waitFor(() => expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeEnabled());

        await setNumber(user, 'Reisetage', '0');
        expect(await screen.findByText('Bitte 1 bis 366 Reisetage angeben')).toBeVisible();

        await setNumber(user, 'Reisetage', '2');
        await setNumber(user, 'Kilometer', '-1');
        expect(await screen.findByText('Bitte eine Kilometerzahl zwischen 0 und 1.000.000 angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();
        expect(calculateEaTravel).not.toHaveBeenCalled();
    });

    it('erlaubt das Speichern ohne Belegnummer und zeigt die vom Server vergebene Nummer (#212)', async () => {
        const user = userEvent.setup();
        vi.mocked(createEaTravelTrip).mockResolvedValueOnce({
            trip: savedTrip({receipt_no: null}),
            receipt_no: 'A-2026-001',
        });
        renderPanel([]);

        await calculate(user);

        const saveButton = screen.getByRole('button', {name: 'Reise speichern'});
        expect(saveButton).toBeEnabled();
        expect(screen.queryByText('Bitte eine Belegnummer angeben.')).not.toBeInTheDocument();
        expect(screen.getByTestId('ea-travel-receipt-hint'))
            .toHaveTextContent('Bleibt das Feld leer, vergibt der Server beim Speichern automatisch eine Nummer.');
        expect(screen.queryByTestId('ea-travel-save-blocker')).not.toBeInTheDocument();

        await user.click(saveButton);

        expect(createEaTravelTrip).toHaveBeenCalledWith(expect.objectContaining({
            receipt_no: null,
            nights: 0,
            business_days: 1,
            business_nights: 0,
        }));
        expect(await screen.findByText('Reise gespeichert und gebucht. Belegnummer: A-2026-001.')).toBeVisible();
    });

    it('speichert die geprüfte Reise mit Belegnummer und aktualisiert die Liste', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn().mockResolvedValue(undefined);
        vi.mocked(createEaTravelTrip).mockResolvedValueOnce({
            trip: savedTrip({receipt_no: 'RE-2026-3'}),
            receipt_no: 'RE-2026-3',
        });
        renderPanel([], mutate);

        await calculate(user);
        await user.type(screen.getByLabelText('Belegnummer', {exact: true}), 'RE-2026-3');
        await user.click(screen.getByRole('button', {name: 'Reise speichern'}));

        expect(createEaTravelTrip).toHaveBeenCalledWith(expect.objectContaining({
            year: 2026,
            month: 3,
            vehicle: 'Pkw',
            country: 'Österreich',
            kilometres: 100,
            purpose: 'Geschäftlich',
            receipt_no: 'RE-2026-3',
        }));
        expect(await screen.findByText('Reise gespeichert und gebucht. Belegnummer: RE-2026-3.')).toBeVisible();
        expect(mutate).toHaveBeenCalled();
    });

    // #448: a supplied number that a loaded trip already carries blocks the
    // save before submit; the API stays the authority beyond the loaded month.
    it('blockiert eine doppelte Belegnummer vor dem Speichern (#448)', async () => {
        const user = userEvent.setup();
        renderPanel([savedTrip({receipt_no: 'RE-1'})]);

        await calculate(user);
        await user.type(screen.getByLabelText('Belegnummer', {exact: true}), 'RE-1');

        expect(screen.getByTestId('ea-travel-receipt-duplicate-error'))
            .toHaveTextContent('Diese Belegnummer ist bereits für eine andere Reise vergeben.');
        // A11y: das Duplikat wird dem Eingabefeld zugeordnet (Hint + Fehler).
        const receiptInput = screen.getByLabelText('Belegnummer', {exact: true});
        expect(receiptInput).toHaveAttribute('aria-invalid', 'true');
        expect(receiptInput).toHaveAttribute(
            'aria-describedby',
            'ea-travel-receipt-hint ea-travel-receipt-duplicate-error',
        );
        expect(screen.getByTestId('ea-travel-receipt-hint').id).toBe('ea-travel-receipt-hint');
        expect(screen.getByTestId('ea-travel-receipt-duplicate-error').id)
            .toBe('ea-travel-receipt-duplicate-error');
        const saveButton = screen.getByRole('button', {name: 'Reise speichern'});
        expect(saveButton).toBeDisabled();
        expect(screen.getByTestId('ea-travel-save-blocker'))
            .toHaveTextContent('bereits für eine andere Reise vergeben');

        await user.click(saveButton);
        expect(createEaTravelTrip).not.toHaveBeenCalled();
    });

    it('erlaubt die eigene Belegnummer beim Bearbeiten, blockiert fremde Duplikate (#448)', () => {
        const trips = [
            savedTrip({id: 7, receipt_no: 'RE-1'}),
            savedTrip({id: 8, receipt_no: 'RE-2'}),
        ];

        expect(isDuplicateTravelReceiptNo('RE-1', trips, 7)).toBe(false);
        expect(isDuplicateTravelReceiptNo('RE-1', trips, null)).toBe(true);
        expect(isDuplicateTravelReceiptNo('  RE-1  ', trips, 8)).toBe(true);
        expect(isDuplicateTravelReceiptNo('RE-9', trips, null)).toBe(false);
        expect(isDuplicateTravelReceiptNo('', trips, null)).toBe(false);
    });

    it('bietet bei einer Übernachtung einen eigenen Beleg an und bucht ihn getrennt (#97)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue({
            ...calculated,
            nights: 1,
            business_nights: 1,
            night_cents: 1700,
            total_cents: 8200,
            business_cents: 8200,
            night_plan: nightPlan(1, 1),
        });
        renderPanel([]);

        await setNumber(user, 'Nächte', '1');
        await setNumber(user, 'Geschäftliche Nächte', '1');
        await calculate(user);

        const toggle = screen.getByLabelText('Übernachtung mit eigenem Beleg');
        expect(toggle).not.toBeChecked();
        const saveButton = screen.getByRole('button', {name: 'Reise speichern'});
        await user.type(screen.getByLabelText('Belegnummer', {exact: true}), 'RE-2026-3');
        expect(saveButton).toBeEnabled();

        await user.click(toggle);
        expect(screen.getByTestId('ea-travel-night-receipt-error'))
            .toHaveTextContent('Bitte eine eigene Belegnummer für die Übernachtung angeben.');
        expect(saveButton).toBeDisabled();

        await user.type(screen.getByLabelText('Belegnummer Übernachtung'), 'RE-HOTEL-3');
        expect(screen.queryByTestId('ea-travel-night-receipt-error')).not.toBeInTheDocument();
        expect(saveButton).toBeEnabled();

        await user.click(saveButton);

        expect(createEaTravelTrip).toHaveBeenCalledWith(expect.objectContaining({
            receipt_no: 'RE-2026-3',
            night_receipt_no: 'RE-HOTEL-3',
        }));
        expect(await screen.findByText('Reise gespeichert und gebucht. Belegnummer: RE-1.')).toBeVisible();
    });

    it('sendet nach einer Neuberechnung ohne Nächtigung keine Übernachtungs-Belegenummer (F1)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValueOnce({
            ...calculated,
            nights: 1,
            business_nights: 1,
            night_cents: 1700,
            total_cents: 8200,
            business_cents: 8200,
            night_plan: nightPlan(1, 1),
        });
        renderPanel([]);

        await setNumber(user, 'Nächte', '1');
        await setNumber(user, 'Geschäftliche Nächte', '1');
        await calculate(user);
        await user.type(screen.getByLabelText('Belegnummer', {exact: true}), 'RE-2026-3');
        await user.click(screen.getByLabelText('Übernachtung mit eigenem Beleg'));
        await user.type(screen.getByLabelText('Belegnummer Übernachtung'), 'RE-HOTEL-3');
        expect(screen.getByLabelText('Belegnummer Übernachtung')).toHaveValue('RE-HOTEL-3');

        await setNumber(user, 'Nächte', '0');
        await calculate(user);
        expect(screen.queryByLabelText('Übernachtung mit eigenem Beleg')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', {name: 'Reise speichern'}));

        expect(createEaTravelTrip).toHaveBeenCalledWith(expect.objectContaining({
            receipt_no: 'RE-2026-3',
            night_receipt_no: null,
        }));
        expect(await screen.findByText('Reise gespeichert und gebucht. Belegnummer: RE-1.')).toBeVisible();
    });

    it('listet gespeicherte Reisen und löscht sie nach dem gestalteten Dialog (#209)', async () => {
        const user = userEvent.setup();
        const mutate = vi.fn().mockResolvedValue(undefined);
        const nativeConfirm = vi.spyOn(window, 'confirm');
        confirmMock.mockResolvedValue(true);
        renderPanel([savedTrip()], mutate);

        expect(within(screen.getByTestId('ea-travel-trip-card-7')).getByText('RE-1')).toBeVisible();
        expect(screen.getAllByText(/80,00/).length).toBeGreaterThan(0);

        await user.click(within(screen.getByTestId('ea-travel-trip-card-7'))
            .getByRole('button', {name: 'Reise RE-1 löschen'}));

        expect(confirmMock).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Reise löschen?',
            confirmText: 'Löschen',
            confirmColor: 'error',
        }));
        const options = confirmMock.mock.calls[0][0] as {message: string};
        expect(options.message).toContain('RE-1');
        expect(options.message).toContain('80,00');
        expect(options.message).toContain('Jänner 2026');
        expect(nativeConfirm).not.toHaveBeenCalled();
        expect(deleteEaTravelTrip).toHaveBeenCalledWith(7);
        expect(mutate).toHaveBeenCalled();
    });

    it('zeigt Bestandsreisen ohne Aufteilung als Aggregatzeile (#285)', () => {
        renderPanel([savedTrip({purpose: 'Privat', business_cents: 0})]);

        const row = screen.getByTestId('ea-travel-trip-7');
        expect(within(row).getByText('RE-1')).toBeVisible();
        expect(within(row).getByText('0,00 €')).toBeVisible();
        expect(within(row).getByText('Keine Tages-/Nachtaufteilung gespeichert')).toBeVisible();
    });

    it('zeigt gespeicherte Reisen mobil als Karten mit den wesentlichen Daten (SB-17)', () => {
        renderPanel([savedTrip({
            days: 10, nights: 6, business_days: 4, business_nights: 5,
            day_plan: dayPlan(10, 4), night_plan: nightPlan(6, 5),
        })]);

        const cards = screen.getByTestId('ea-travel-cards');
        const card = within(cards).getByTestId('ea-travel-trip-card-7');
        expect(cards).toHaveClass('md:hidden');
        expect(card).toHaveTextContent('RE-1');
        expect(card).toHaveTextContent('Pkw');
        expect(card).toHaveTextContent('Österreich');
        expect(card).toHaveTextContent('4 Geschäftstage · 5 Geschäftsnächte');
        expect(card).toHaveTextContent('80,00 €');
        expect(within(card).getByRole('button', {name: 'Reise RE-1 löschen'})).toBeVisible();
        expect(screen.getByTestId('ea-travel-trip-7').closest('div')).toHaveClass('hidden', 'md:block');
    });

    it('zeigt die Aufteilung einer gespeicherten Reise in der Liste (#285)', () => {
        renderPanel([savedTrip({
            days: 10, nights: 6, business_days: 4, business_nights: 5,
            day_plan: dayPlan(10, 4), night_plan: nightPlan(6, 5),
        })]);

        expect(screen.getByTestId('ea-travel-trip-split-7'))
            .toHaveTextContent('4 Geschäftstage · 5 Geschäftsnächte');
    });

    it('löscht nicht, wenn der Dialog abgebrochen wird (#209)', async () => {
        const user = userEvent.setup();
        confirmMock.mockResolvedValue(false);
        renderPanel([savedTrip()]);

        await user.click(within(screen.getByTestId('ea-travel-trip-card-7'))
            .getByRole('button', {name: 'Reise RE-1 löschen'}));

        expect(confirmMock).toHaveBeenCalled();
        expect(deleteEaTravelTrip).not.toHaveBeenCalled();
        expect(within(screen.getByTestId('ea-travel-trip-card-7')).getByText('RE-1')).toBeVisible();
    });

    it('zeigt die Hin-/Rückfahrt als Grund in jeder Tageszeile (EUE-071)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue(splitResult({
            outbound_return: true,
            status: 'Hin-/Rückfahrt: kein Tagesgeld',
            day_cents: 0,
            day_plan: dayPlan(10, 4).map((row) => ({...row, cents: 0, reason: 'Hin-/Rückfahrt'})),
        }));
        renderPanel([]);

        await calculate(user);

        expect(screen.getByTestId('ea-travel-outbound-status')).toHaveTextContent('Hin-/Rückfahrt: kein Tagesgeld.');
        expect(screen.getByTestId('ea-travel-day-row-1')).toHaveTextContent('Hin-/Rückfahrt');
    });

    it('übermittelt Ist-Kosten als Euro-Text in ganzen Cent und zeigt sie in Euro (EUE-081)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue({
            ...calculated,
            kilometres: 100,
            kilometre_cents: 25000,
            night_cents: 9000,
            total_cents: 40000,
            business_cents: 40000,
            actual_drive_cents: 25000,
            actual_night_cents: 9000,
        });
        renderPanel([]);

        expect(screen.queryByLabelText(/Cent/)).not.toBeInTheDocument();
        await user.type(screen.getByLabelText('Tatsächliche Fahrtkosten (€)'), '250,00');
        await user.type(screen.getByLabelText('Tatsächliche Nächtigungskosten (€)'), '90,00');
        expect(screen.getByTestId('ea-travel-actual-costs-hint')).toBeVisible();

        await calculate(user);

        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({
            actual_drive_cents: 25000,
            actual_night_cents: 9000,
        }));
        expect(screen.getByTestId('ea-travel-actual-drive')).toHaveTextContent(/Ist-Fahrtkosten: 250,00\s*€\./);
        expect(screen.getByTestId('ea-travel-actual-night')).toHaveTextContent(/Ist-Nächtigungskosten: 90,00\s*€\./);
        expect(screen.getByTestId('ea-travel-result')).toHaveTextContent(/400,00\s*€/);
    });

    it('weist ungültige Ist-Kosten als Eurobetrag zurück (EUE-081)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await user.type(screen.getByLabelText('Tatsächliche Fahrtkosten (€)'), '12.5');

        expect(await screen.findByText(
            'Tatsächliche Fahrtkosten bitte als gültigen Eurobetrag zwischen 0,00 und 10.000.000,00 € angeben',
        )).toBeVisible();
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();
        expect(calculateEaTravel).not.toHaveBeenCalled();
    });

    it('weist gebrochene Fahrtzeiten als ganze Minuten zurück', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await user.type(screen.getByLabelText('Fahrtzeit (Minuten)'), '1.5');

        expect(await screen.findByText('Bitte ganze Minuten für die Fahrtzeit angeben')).toBeVisible();
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();
        expect(calculateEaTravel).not.toHaveBeenCalled();
    });

    it('meldet ein unbekanntes Transportmittel und blockiert das Speichern (#144)', () => {
        renderPanel([], vi.fn(), {
            ...reference,
            vehicle_types: [],
        } as unknown as EaReference);

        expect(screen.getByTestId('ea-travel-vehicle-unknown'))
            .toHaveTextContent('Transportmittel ist im Katalog nicht definiert.');
        const vehicle = screen.getByLabelText('Fahrzeug') as HTMLSelectElement;
        expect(vehicle.tagName).toBe('SELECT');
        expect(vehicle.options).toHaveLength(0);
        expect(vehicle.value).toBe('');
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();
        expect(calculateEaTravel).not.toHaveBeenCalled();
    });

    it('erklärt Aufteilung, Ist-Kosten und Kappung vor der Eingabe (#208/#285)', () => {
        renderPanel([]);

        expect(screen.getByTestId('ea-travel-actual-costs-hint')).toHaveTextContent(
            'Ist-Kosten ersetzen die Pauschale nur in der betreffenden Nacht; es gibt keine prozentuale Aufteilung.',
        );
        expect(screen.getByTestId('ea-travel-split-hint')).toHaveTextContent(
            'Der betriebliche Anteil entsteht aus den Geschäftstagen und Geschäftsnächten; private Tage und Nächte bleiben ohne Abzug.',
        );
        // SB-23: Einführung und Split-Hinweis sagen dasselbe auf dieselbe Weise.
        expect(screen.getByText(/Abzugsfähig sind nur Geschäftstage und Geschäftsnächte; private Tage und Nächte bleiben ohne Abzug\./)).toBeVisible();
        expect(screen.getByText('Das Tagesgeld ist auf 5 Geschäftstage begrenzt.')).toBeVisible();
        expect(screen.getByText('Standard: Reisetage minus 1. Die 15-Nächte-Grenze gilt je Monat.')).toBeVisible();
    });

    it('gliedert die Felder in benannte Abschnitte (#206)', () => {
        renderPanel([]);

        for (const name of [
            'Fahrt', 'Aufenthalt', 'Optionale Ist-Kosten', 'Reiseveranlassung und Speichern',
        ]) {
            expect(screen.getByRole('group', {name})).toBeVisible();
        }
        const aufenthalt = screen.getByRole('group', {name: 'Aufenthalt'});
        expect(within(aufenthalt).getByLabelText('Reisetage')).toBeVisible();
        expect(within(aufenthalt).getByLabelText('Nächte')).toBeVisible();
        expect(within(aufenthalt).getByLabelText('Geschäftliche Tage')).toBeVisible();
        expect(within(aufenthalt).getByLabelText('Geschäftliche Nächte')).toBeVisible();
        expect(screen.queryByText(/\(Optional\)/)).not.toBeInTheDocument();
    });

    it('behält das Ergebnis nach einer Eingabeänderung und markiert es als veraltet (#212)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await calculate(user);
        expect(screen.queryByTestId('ea-travel-stale')).not.toBeInTheDocument();

        await setNumber(user, 'Kilometer', '150');

        expect(screen.getByTestId('ea-travel-result')).toBeVisible();
        expect(screen.getByTestId('ea-travel-stale')).toHaveTextContent(/veraltet/);
        expect(screen.getByRole('button', {name: 'Reise speichern'})).toBeDisabled();

        await calculate(user);
        expect(screen.queryByTestId('ea-travel-stale')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Reise speichern'})).toBeEnabled();
    });

    it('zeigt den Gesamtbetrag zusätzlich zum betrieblichen Anteil (#212)', async () => {
        const user = userEvent.setup();
        vi.mocked(calculateEaTravel).mockResolvedValue({
            ...calculated,
            total_cents: 12345,
            business_cents: 6170,
            business_share: 50,
        });
        renderPanel([]);

        await calculate(user);

        expect(screen.getByTestId('ea-travel-result')).toHaveTextContent('Gesamtbetrag der Reise');
        expect(screen.getByTestId('ea-travel-total')).toHaveTextContent(/123,45\s*€/);
        expect(screen.getByTestId('ea-travel-result')).toHaveTextContent(/61,70\s*€/);
    });

    it('nennt den blockierenden Grund für einen deaktivierten Berechnen-Button (#212)', async () => {
        const user = userEvent.setup();
        renderPanel([]);

        await setNumber(user, 'Mitfahrer', '7');

        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();
        expect(screen.getByTestId('ea-travel-calculate-blocker')).toHaveTextContent('Mitfahrer');
        expect(calculateEaTravel).not.toHaveBeenCalled();
    });
});

/** #248: the visible select value and the button state must agree. */
describe('EaTravelPanel Fahrzeug-Select (#248)', () => {
    const twoVehicles = {
        ...reference,
        vehicle_types: [
            {name: 'Pkw', category: 'car'},
            {name: 'Motorrad', category: 'bike'},
        ],
    } as unknown as EaReference;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.mocked(calculateEaTravel).mockReset();
        vi.mocked(calculateEaTravel).mockResolvedValue(calculated);
        vi.mocked(createEaTravelTrip).mockReset();
        vi.mocked(deleteEaTravelTrip).mockReset();
        vi.mocked(useEaTravelTrips).mockReset();
    });

    it('zeigt das erste Fahrzeug als sichtbaren Wert und hält den Button aktiv', async () => {
        renderPanel([], vi.fn(), twoVehicles);

        const vehicle = screen.getByLabelText('Fahrzeug') as HTMLSelectElement;
        expect(vehicle.options).toHaveLength(2);
        // #235: the display order is sorted (Motorrad, Pkw); the selected value
        // remains the API-first vehicle, so its index moved to 1.
        expect(Array.from(vehicle.options).map((option) => option.textContent)).toEqual(['Motorrad', 'Pkw']);
        expect(vehicle.value).toBe('Pkw');
        expect(vehicle.selectedIndex).toBe(1);
        const button = screen.getByRole('button', {name: 'Reisekosten berechnen'});
        await waitFor(() => expect(button).toBeEnabled());
    });

    it('bleibt nach Tab-Wechsel und Reload konsistent (#248)', async () => {
        const {unmount} = renderPanel([], vi.fn(), twoVehicles);
        expect((screen.getByLabelText('Fahrzeug') as HTMLSelectElement).value).toBe('Pkw');
        await waitFor(() => expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeEnabled());

        unmount();
        renderPanel([], vi.fn(), twoVehicles);

        expect((screen.getByLabelText('Fahrzeug') as HTMLSelectElement).value).toBe('Pkw');
        await waitFor(() => expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeEnabled());
    });

    it('synchronisiert eine erst nach dem Mount eintreffende Referenz (#248)', async () => {
        vi.mocked(useEaTravelTrips).mockReturnValue(swrResult<ReturnType<typeof useEaTravelTrips>>({
            trips: [], total_cents: 0, business_cents: 0,
        }));
        const {rerender} = renderWithProviders(<EaTravelPanel year={2026} month={3}/>);

        const empty = screen.getByLabelText('Fahrzeug') as HTMLSelectElement;
        expect(empty.options).toHaveLength(0);
        expect(empty.value).toBe('');
        expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeDisabled();

        rerender(<EaTravelPanel reference={twoVehicles} year={2026} month={3}/>);

        expect((screen.getByLabelText('Fahrzeug') as HTMLSelectElement).value).toBe('Pkw');
        await waitFor(() => expect(screen.getByRole('button', {name: 'Reisekosten berechnen'})).toBeEnabled());
    });

    it('ändert die Berechnung nicht: weiterhin das erste Fahrzeug der Referenz (#248)', async () => {
        const user = userEvent.setup();
        renderPanel([], vi.fn());

        const button = screen.getByRole('button', {name: 'Reisekosten berechnen'});
        await waitFor(() => expect(button).toBeEnabled());
        expect((screen.getByLabelText('Fahrzeug') as HTMLSelectElement).value).toBe('Pkw');
        await user.click(button);

        expect(calculateEaTravel).toHaveBeenCalledWith(expect.objectContaining({vehicle: 'Pkw'}));
    });
});

/** #305: der geprüfte Beleg wird erst beim ausdrücklichen Speichern verknüpft. */
describe('EaTravelPanel Belegverknüpfung (#305)', () => {
    const intakeFile = (): File => new File(
        ['%PDF-1.4'], 'gepruefter-beleg.pdf', {type: 'application/pdf'},
    );

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.mocked(calculateEaTravel).mockReset();
        vi.mocked(calculateEaTravel).mockResolvedValue(calculated);
        vi.mocked(createEaTravelTrip).mockReset();
        vi.mocked(createEaTravelTrip).mockResolvedValue({
            trip: savedTrip({document_id: 42, document_name: 'gepruefter-beleg.pdf'}),
        });
        vi.mocked(deleteEaTravelTrip).mockReset();
        vi.mocked(deleteEaTravelTrip).mockResolvedValue(undefined);
        vi.mocked(uploadEaDocument).mockReset();
        vi.mocked(uploadEaDocument).mockResolvedValue({
            document: {id: 42, original_name: 'gepruefter-beleg.pdf'},
        } as unknown as Awaited<ReturnType<typeof uploadEaDocument>>);
        vi.mocked(useEaTravelTrips).mockReset();
        confirmMock.mockReset();
    });

    it('lädt den geprüften Beleg nicht ohne ausdrückliches Speichern', async () => {
        const user = userEvent.setup();
        renderPanel([], vi.fn(), reference, intakeFile());

        expect(screen.getByTestId('ea-travel-intake-file')).toHaveTextContent('gepruefter-beleg.pdf');
        await calculate(user);

        expect(uploadEaDocument).not.toHaveBeenCalled();
        expect(createEaTravelTrip).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Belegnummer', {exact: true})).toHaveValue('');
    });

    it('verknüpft den Beleg erst beim Speichern, ohne die Belegnummer vorzubelegen', async () => {
        const user = userEvent.setup();
        renderPanel([], vi.fn(), reference, intakeFile());
        await calculate(user);

        await user.click(screen.getByRole('button', {name: /^Reise speichern$/}));

        await waitFor(() => expect(uploadEaDocument).toHaveBeenCalledWith({
            file: expect.objectContaining({name: 'gepruefter-beleg.pdf'}),
            year: 2026,
            month: 3,
            // Eigene Referenz der Belegdatei, nicht die Reise-Belegnummer.
            receipt_no: expect.stringMatching(/^BD-2026-03-/),
        }));
        await waitFor(() => expect(createEaTravelTrip).toHaveBeenCalledWith(
            expect.objectContaining({document_id: 42, receipt_no: null}),
        ));
        expect(screen.getByTestId('ea-travel-save-message'))
            .toHaveTextContent('Beleg gepruefter-beleg.pdf verknüpft.');
        // Der Beleg ist verbraucht; ein zweites Speichern darf ihn nicht erneut hochladen.
        expect(screen.queryByTestId('ea-travel-intake-file')).not.toBeInTheDocument();
    });

    it('speichert keine Reise, wenn der Beleg-Upload scheitert', async () => {
        const user = userEvent.setup();
        vi.mocked(uploadEaDocument).mockRejectedValue(new Error('Upload fehlgeschlagen'));
        renderPanel([], vi.fn(), reference, intakeFile());
        await calculate(user);

        await user.click(screen.getByRole('button', {name: /^Reise speichern$/}));

        await waitFor(() => expect(screen.getByRole('alert'))
            .toHaveTextContent('Der geprüfte Beleg konnte nicht hochgeladen werden.'));
        expect(createEaTravelTrip).not.toHaveBeenCalled();
    });

    it('verwendet den hochgeladenen Beleg beim Retry nach einem fehlgeschlagenen Reise-Save erneut', async () => {
        const user = userEvent.setup();
        // Wie bei einer doppelten Belegnummer: der Upload ist bereits
        // gespeichert, nur die Reise wird vom Server abgelehnt.
        vi.mocked(createEaTravelTrip).mockRejectedValueOnce(new Error('422 Belegnummer vergeben'));
        renderPanel([], vi.fn(), reference, intakeFile());
        await calculate(user);

        await user.click(screen.getByRole('button', {name: /^Reise speichern$/}));

        await waitFor(() => expect(screen.getByRole('alert'))
            .toHaveTextContent('Die Reise konnte nicht gespeichert werden.'));
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(createEaTravelTrip).toHaveBeenCalledTimes(1);
        // Der Beleg bleibt für den Retry sichtbar und wird nicht erneut
        // hochgeladen.
        expect(screen.getByTestId('ea-travel-intake-file')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: /^Reise speichern$/}));

        await waitFor(() => expect(screen.getByTestId('ea-travel-save-message'))
            .toHaveTextContent('Beleg gepruefter-beleg.pdf verknüpft.'));
        expect(uploadEaDocument).toHaveBeenCalledTimes(1);
        expect(createEaTravelTrip).toHaveBeenCalledTimes(2);
        expect(createEaTravelTrip).toHaveBeenLastCalledWith(expect.objectContaining({document_id: 42}));
        expect(screen.queryByTestId('ea-travel-intake-file')).not.toBeInTheDocument();
    });

    it('übernimmt einen neuen Beleg auch ohne Remount des Panels', async () => {
        const {rerender} = renderPanel([]);
        expect(screen.queryByTestId('ea-travel-intake-file')).not.toBeInTheDocument();

        rerender(<EaTravelPanel reference={reference} year={2026} month={3}
                                intakeFile={intakeFile()} intakeVersion={1}/>);

        expect(screen.getByTestId('ea-travel-intake-file')).toHaveTextContent('gepruefter-beleg.pdf');
    });

    it('zeigt eine gespeicherte Belegverknüpfung in der Reiseliste', () => {
        renderPanel([savedTrip({
            id: 8,
            receipt_no: 'R-LINK',
            document_id: 42,
            document_name: 'beleg.pdf',
        })]);

        expect(screen.getByTestId('ea-travel-trip-document-8')).toHaveTextContent('Beleg: beleg.pdf');
    });
});
