import useSWR from 'swr';
import {apiMutate, fetcher} from '../api';
import {revalidateEa, type EaTravelDayRow, type EaTravelNightRow} from './useEa';

/**
 * EAR · Reisekosten-Persistenz (D-83a/D-99).
 *
 * All amounts are whole cents, exactly as the API delivers them; the UI divides
 * by 100 only for display. The list is brand-scoped server-side, and a write
 * revalidates every EAR key so the month report (`FR` line) and the entries
 * reflect the new trip without a page reload.
 */

const SWR_OPTIONS = {revalidateOnFocus: false} as const;

/** One stored trip as `EaTravelController::serialize()` returns it. */
export interface EaTravelTrip {
    id: number;
    year: number;
    month: number | null;
    receipt_no: string | null;
    vehicle: string;
    kilometres: number;
    start_km: number | null;
    end_km: number | null;
    passengers: number;
    country: string;
    purpose: string | null;
    e1a_code: string | null;
    deductible: boolean;
    days: number;
    /** Issue #285: null bei Bestandsreisen ohne Aufteilung (kein Backfill). */
    nights: number | null;
    business_days: number | null;
    business_nights: number | null;
    day_plan: EaTravelDayRow[] | null;
    night_plan: EaTravelNightRow[] | null;
    night_business_cents: number | null;
    meals: number;
    with_receipts: boolean;
    /** Kompatibilitätsfeld, serverseitig aus business_cents abgeleitet. */
    business_share: number;
    kilometre_cents: number;
    day_cents: number;
    night_cents: number;
    total_cents: number;
    business_cents: number;
    /** EUE-081: optionale Ist-Kosten in ganzen Cent; null heißt Pauschale. */
    actual_drive_cents: number | null;
    actual_night_cents: number | null;
    note: string | null;
    /** #305: optionale Belegdatei — eigene Spalte, nicht die Belegnummer. */
    document_id: number | null;
    /** Dateiname der verknüpften Belegdatei, nur für die Anzeige. */
    document_name: string | null;
}

export interface EaTravelTripsResponse {
    trips: EaTravelTrip[];
    /** Whole cents over all trips of the query scope. */
    total_cents: number;
    business_cents: number;
}

/**
 * #448: pre-submit mirror of the brand-wide unique receipt number in
 * `EaTravelController` — a supplied number that a loaded trip already carries
 * is blocked before saving; the trip being edited (`editingTripId`) keeps its
 * own number. The panel currently only creates trips, so it passes `null`;
 * the API remains the authority for numbers outside the loaded month.
 */
export const isDuplicateTravelReceiptNo = (
    receiptNo: string,
    trips: readonly EaTravelTrip[],
    editingTripId: number | null,
): boolean => {
    const candidate = receiptNo.trim();
    return candidate !== ''
        && trips.some((trip) => trip.id !== editingTripId && trip.receipt_no === candidate);
};

/**
 * `GET /ea/travel` — stored trips of the current brand. The cockpit always
 * passes its month so the list matches the month report.
 */
export function useEaTravelTrips(year: number, month?: number) {
    const suffix = month === undefined ? '' : `&month=${month}`;
    return useSWR<EaTravelTripsResponse>(
        `/api/management/ea/travel?year=${year}${suffix}`,
        fetcher,
        SWR_OPTIONS,
    );
}

/**
 * `POST /ea/travel` payload. It carries the same inputs as `travel/calc`; the
 * server recomputes the row, so a stale client result can never become a
 * booking. `receipt_no` is optional: an empty or omitted number is assigned by
 * the server when the trip is saved.
 */
export interface EaTravelTripPayload {
    year: number;
    month?: number;
    vehicle: string;
    kilometres: number;
    passengers: number;
    country: string;
    purpose?: 'Geschäftlich' | 'Privat';
    days: number;
    /** Issue #285: ganze Nächte und Geschäftseinheiten statt Prozent. */
    nights?: number;
    business_days?: number;
    business_nights?: number;
    meals: number;
    with_receipts: boolean;
    /** EUE-071: Hin-/Rückfahrt und Fahrtzeit in ganzen Minuten (beschreibend). */
    travel_minutes?: number;
    ledger_minutes?: number;
    chained_leg?: boolean;
    outbound_return?: boolean;
    /** EUE-081: optionale Ist-Kosten, ausschließlich ganze Cent. */
    actual_drive_cents?: number;
    /** Sammelbetrag oder Cent je Nacht (null = Pauschale in der Nacht). */
    actual_night_cents?: number | Array<number | null>;
    receipt_no: string | null | undefined;
    /** D-126: own receipt for the overnight part; omitted/`null` keeps it in the trip booking. */
    night_receipt_no?: string | null;
    note?: string | null;
    /**
     * #305: ID einer bereits hochgeladenen Belegdatei. Wird nur beim
     * ausdrücklichen Speichern gesetzt; die Belegnummer bleibt unberührt.
     */
    document_id?: number | null;
}

/** `POST /ea/travel` answer: the assigned number is returned at both levels. */
export interface EaTravelSaveResponse {
    trip: EaTravelTrip;
    receipt_no?: string | null;
}

export async function createEaTravelTrip(payload: EaTravelTripPayload): Promise<EaTravelSaveResponse> {
    const result = await apiMutate<EaTravelSaveResponse>('/api/management/ea/travel', 'POST', payload);
    await revalidateEa();
    return result;
}

/** `DELETE /ea/travel/{id}` — brand-scoped; the audit log keeps the record. */
export async function deleteEaTravelTrip(id: number): Promise<void> {
    await apiMutate(`/api/management/ea/travel/${id}`, 'DELETE');
    await revalidateEa();
}
