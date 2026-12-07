// Per-state seed for the action-draft UI (/aktionen) and its deep link. Follows
// the conventions of `seeds.ts`: the harness logs in as the seeded harness
// admin, creates a real draft through the management API, and caches the result
// per Playwright worker so repeated screenshot tests share one login and one
// draft instead of throttling the backend.

import type { APIRequestContext } from '@playwright/test';
import { E2ESessionHelper } from '../e2e/helpers/E2ESessionHelper';
import { browserAuthHeadersFromRequest } from '../e2e/helpers/BrowserAuthHeaders';

/** Short random suffix so repeated runs never collide on unique constraints. */
function uniqueId(): string {
    return Math.random().toString(36).slice(2, 10);
}

/** Admin login of the harness, same defaults as E2ESessionHelper and the spec. */
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin';

let actionDraftCache: Record<string, unknown> | null = null;

/**
 * Filled state of the action-draft list and detail page: one pre-filled
 * business action in "Freigabe ausstehend". The id is read from the RESPONSE,
 * never echoed from the request, so the generic spec can substitute it into
 * `/aktionen/:actionDraftId`.
 */
export async function seedActionDraftUi(request: APIRequestContext): Promise<Record<string, unknown>> {
    if (actionDraftCache) return actionDraftCache;

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const suffix = uniqueId();

    const response = await request.post('/api/management/action-drafts', {
        data: {
            action: 'quote',
            summary: `UIReview Angebot ${suffix}`,
            payload: {
                order_id: `ui-review-order-${suffix}`,
                subject: `UIReview Angebot ${suffix}`,
                body: '<p>Angebot zur Ansicht.</p>',
            },
        },
        headers: {
            'Accept': 'application/json',
            'Cookie': cookie,
            ...await browserAuthHeadersFromRequest(request),
        },
    });

    if (!response.ok()) {
        throw new Error(`UI-review seed: action draft creation failed (${response.status()}): ${await response.text()}`);
    }

    const body = (await response.json()) as { draft?: { id?: string | number } };
    const id = body.draft?.id;
    if (id === undefined || id === null) {
        throw new Error(`UI-review seed: action draft creation returned no draft.id: ${JSON.stringify(body)}`);
    }

    actionDraftCache = { actionDraftId: String(id) };
    return actionDraftCache;
}
