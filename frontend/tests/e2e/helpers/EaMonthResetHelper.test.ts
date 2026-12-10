import { describe, expect, it, vi } from 'vitest';
import type { APIRequestContext } from '@playwright/test';
import { resetEaMonth, resetEaYear } from './EaMonthResetHelper';

type PostResult = {
    ok: () => boolean;
    status: () => number;
    text: () => Promise<string>;
    json: () => Promise<unknown>;
};

const response = (ok: boolean, status: number, body: unknown): PostResult => ({
    ok: () => ok,
    status: () => status,
    text: async () => JSON.stringify(body),
    json: async () => body,
});

const requestWith = (result: PostResult): APIRequestContext => ({
    post: vi.fn(async () => result),
} as unknown as APIRequestContext);

const success = {
    success: true,
    message: 'Der Monat 12/2026 wurde zurückgesetzt.',
    deleted: {
        entries: 1, documents: 1, monthly_reports: 1, signatures: 1,
        warehouse_entries: 0, travel_trips: 0, hours: 0, invoice_preparations: 0,
    },
};

describe('EaMonthResetHelper', () => {
    it('posts year and month to the month reset route', async () => {
        const request = requestWith(response(true, 200, success));

        await expect(resetEaMonth(request, {Accept: 'application/json'}, 2026, 12))
            .resolves.toEqual(success);

        expect(request.post).toHaveBeenCalledWith('/api/test/ea/reset-month', {
            headers: {Accept: 'application/json'},
            data: {year: 2026, month: 12},
        });
    });

    it('posts only the year to the year reset route', async () => {
        const request = requestWith(response(true, 200, {...success, message: 'Das Jahr 2026 wurde zurückgesetzt.'}));

        await resetEaYear(request, {}, 2026);

        expect(request.post).toHaveBeenCalledWith('/api/test/ea/reset-year', {
            headers: {},
            data: {year: 2026},
        });
    });

    it('fails with status and server message when the endpoint rejects the reset', async () => {
        const request = requestWith(response(false, 404, {message: 'Nicht gefunden'}));

        await expect(resetEaMonth(request, {}, 2026, 12))
            .rejects.toThrow(/failed with 404: .*Nicht gefunden/);
    });

    it('fails when the response does not report success', async () => {
        const request = requestWith(response(true, 200, {...success, success: false}));

        await expect(resetEaMonth(request, {}, 2026, 12))
            .rejects.toThrow(/did not report success/);
    });
});
