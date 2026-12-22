import { beforeEach, describe, expect, it, vi } from 'vitest';
import useSWR from 'swr';
import { apiMutate } from '../../api';
import { revalidateEa } from '../useEa';
import {
    createEaTravelTrip,
    deleteEaTravelTrip,
    isDuplicateTravelReceiptNo,
    useEaTravelTrips,
    type EaTravelTrip,
} from '../eaTravelApi';

/**
 * #240 — `eaTravelApi` lief bisher nur als Mock in den Panel-Tests. Der
 * Payload, der Pfad und die Revalidierung sind jetzt direkt abgesichert:
 * ein stiller URL-/Payload-Drift fällt sonst erst im gebuchten Monat auf.
 */
vi.mock('../../api', () => ({apiMutate: vi.fn(), fetcher: vi.fn()}));
vi.mock('swr', () => ({default: vi.fn()}));
vi.mock('../useEa', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../useEa')>();
    return {...actual, revalidateEa: vi.fn()};
});

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(revalidateEa).mockResolvedValue(undefined);
});

describe('createEaTravelTrip (#240)', () => {
    it('sends the complete payload unchanged and revalidates EAR', async () => {
        vi.mocked(apiMutate).mockResolvedValue({trip: {id: 7}, receipt_no: 'A-2026-0007'});

        const payload = {
            year: 2026,
            month: 5,
            vehicle: 'PKW',
            kilometres: 120,
            passengers: 1,
            country: 'Österreich',
            purpose: 'Geschäftlich' as const,
            days: 2,
            meals: 1,
            with_receipts: true,
            business_share: 100,
            receipt_no: 'A-2026-0007',
            night_receipt_no: null,
        };

        const result = await createEaTravelTrip(payload);

        expect(apiMutate).toHaveBeenCalledWith('/api/management/ea/travel', 'POST', payload);
        expect(revalidateEa).toHaveBeenCalledTimes(1);
        expect(result.receipt_no).toBe('A-2026-0007');
    });
});

describe('deleteEaTravelTrip (#240)', () => {
    it('deletes by id in the path and revalidates EAR', async () => {
        vi.mocked(apiMutate).mockResolvedValue(undefined);

        await deleteEaTravelTrip(42);

        expect(apiMutate).toHaveBeenCalledWith('/api/management/ea/travel/42', 'DELETE');
        expect(revalidateEa).toHaveBeenCalledTimes(1);
    });
});

describe('isDuplicateTravelReceiptNo (#448)', () => {
    // Nur id und Belegnummer sind für die Dublettenprüfung relevant.
    const trips = [
        { id: 7, receipt_no: 'RE-1' },
        { id: 8, receipt_no: 'RE-2' },
    ] as EaTravelTrip[];

    it('erlaubt die eigene Belegnummer beim Bearbeiten, blockiert fremde Duplikate (#448)', () => {
        expect(isDuplicateTravelReceiptNo('RE-1', trips, 7)).toBe(false);
        expect(isDuplicateTravelReceiptNo('RE-1', trips, null)).toBe(true);
        expect(isDuplicateTravelReceiptNo('  RE-1  ', trips, 8)).toBe(true);
        expect(isDuplicateTravelReceiptNo('RE-9', trips, null)).toBe(false);
        expect(isDuplicateTravelReceiptNo('', trips, null)).toBe(false);
    });
});

describe('useEaTravelTrips (#240)', () => {
    it('omits the month parameter when no month is selected', () => {
        useEaTravelTrips(2026);

        expect(vi.mocked(useSWR).mock.calls[0][0])
            .toBe('/api/management/ea/travel?year=2026');
    });

    it('scopes the list to the cockpit month when one is given', () => {
        useEaTravelTrips(2026, 9);

        expect(vi.mocked(useSWR).mock.calls[0][0])
            .toBe('/api/management/ea/travel?year=2026&month=9');
    });
});
