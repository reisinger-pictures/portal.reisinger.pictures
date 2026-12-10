import type { APIRequestContext } from '@playwright/test';

/**
 * Calls the E2E-only reset endpoint (`local`/`testing` only) for one period of
 * the current brand.
 *
 * The reset is the server-side seam that makes an irreversible month spec
 * repeatable without `migrate:fresh`: it deletes the bookings, receipts
 * (including stored files and OCR analyses), monthly row and signature of the
 * period. A failed call throws with the server's German message so a spec fails
 * on the actual reason instead of on a later, unrelated assertion.
 */
export interface EaResetResult {
    success: boolean;
    message: string;
    deleted: {
        entries: number;
        documents: number;
        monthly_reports: number;
        signatures: number;
        warehouse_entries: number;
        travel_trips: number;
        hours: number;
        invoice_preparations: number;
    };
}

export async function resetEaMonth(
    request: APIRequestContext,
    headers: Record<string, string>,
    year: number,
    month: number,
): Promise<EaResetResult> {
    const response = await request.post('/api/test/ea/reset-month', {
        headers,
        data: {year, month},
    });

    return readReset(response, `Monat ${year}-${month}`);
}

export async function resetEaYear(
    request: APIRequestContext,
    headers: Record<string, string>,
    year: number,
): Promise<EaResetResult> {
    const response = await request.post('/api/test/ea/reset-year', {
        headers,
        data: {year},
    });

    return readReset(response, `Jahr ${year}`);
}

async function readReset(
    response: Awaited<ReturnType<APIRequestContext['post']>>,
    label: string,
): Promise<EaResetResult> {
    if (!response.ok()) {
        throw new Error(
            `E2E reset ${label} failed with ${response.status()}: ${await response.text()}`,
        );
    }

    const body = await response.json() as EaResetResult;
    if (body.success !== true) {
        throw new Error(`E2E reset ${label} did not report success: ${JSON.stringify(body)}`);
    }

    return body;
}
