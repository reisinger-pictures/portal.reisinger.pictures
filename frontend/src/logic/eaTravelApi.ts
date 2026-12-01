import useSWR from 'swr';
import {apiMutate, fetcher} from '../api';
import {revalidateEa} from './useEa';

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
    meals: number;
    with_receipts: boolean;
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
}

export interface EaTravelTripsResponse {
    trips: EaTravelTrip[];
    /** Whole cents over all trips of the query scope. */
    total_cents: number;
    business_cents: number;
}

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
    meals: number;
    with_receipts: boolean;
    business_share: number;
    /** EUE-072: aus BT/PT-Zeiten abgeleiteter Anteil im 5-%-Raster. */
    business_time_minutes?: number;
    private_time_minutes?: number;
    /** EUE-071: Hin-/Rückfahrt und Fahrtzeit in ganzen Minuten. */
    travel_minutes?: number;
    ledger_minutes?: number;
    chained_leg?: boolean;
    outbound_return?: boolean;
    /** EUE-081: optionale Ist-Kosten, ausschließlich ganze Cent. */
    actual_drive_cents?: number;
    actual_night_cents?: number;
    receipt_no: string | null | undefined;
    /** D-126: own receipt for the overnight part; omitted/`null` keeps it in the trip booking. */
    night_receipt_no?: string | null;
    note?: string | null;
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
