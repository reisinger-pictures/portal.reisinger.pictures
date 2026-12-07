// Per-state seed helper for the Papierkorb UI-review screenshots.
//
// Same conventions as `seeds.ts`: the harness runs against the local dev
// backend, the admin login uses the E2ESessionHelper defaults, mutations carry
// the browser-auth (Origin/XSRF) headers, and the seed is cached per worker so
// one worker performs one login/seed instead of one per screenshot test.

import type { APIRequestContext } from '@playwright/test';
import { E2ESessionHelper } from '../e2e/helpers/E2ESessionHelper';
import { browserAuthHeadersFromRequest } from '../e2e/helpers/BrowserAuthHeaders';

/** Admin login of the harness, same defaults as E2ESessionHelper and the spec. */
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? 'admin';

/** Short random suffix so repeated runs never collide on unique constraints. */
function uniqueId(): string {
    return Math.random().toString(36).slice(2, 10);
}

/**
 * A `type` alias, not an `interface`: only object literal *types* get an
 * implicit index signature, which the manifest's `Record<string, unknown>`
 * seed slot requires.
 */
type SeededTrash = {
    trashProjectId: string;
    trashProjectLabel: string;
};

let trashCache: SeededTrash | null = null;

/**
 * Filled state of `/papierkorb`: one workflow project created through the real
 * management API and then soft-deleted. The page's default domain filter is
 * `workflow_project` (ManagementTrashView.tsx:39), so the row shows without any
 * UI interaction. Both responses are asserted — a failed DELETE would leave no
 * trash row and the capture would silently show the EmptyState instead.
 */
export async function seedTrashUi(request: APIRequestContext): Promise<Record<string, unknown>> {
    if (trashCache) return trashCache;

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL, ADMIN_PASSWORD);
    const headers = {
        'Accept': 'application/json',
        'Cookie': cookie,
        ...await browserAuthHeadersFromRequest(request),
    };

    const label = `UIReview Papierkorb ${uniqueId()}`;

    const created = await request.post('/api/management/workflow/projects', {
        data: {
            client_name: label,
            email: 'ui-review-trash@example.com',
            package: 'UI Review Paket',
            price_cents: 14900,
            payment_status: 'open',
        },
        headers,
    });
    if (!created.ok()) {
        throw new Error(`UI-review trash seed: project creation failed (${created.status()}): ${await created.text()}`);
    }

    const body = (await created.json()) as { project?: { id?: string | number } };
    const id = body.project?.id;
    if (id === undefined || id === null) {
        throw new Error(`UI-review trash seed: project creation returned no id: ${JSON.stringify(body)}`);
    }
    const projectId = String(id);

    const deleted = await request.delete(`/api/management/workflow/projects/${projectId}`, { headers });
    if (!deleted.ok()) {
        throw new Error(`UI-review trash seed: project soft-delete failed (${deleted.status()}): ${await deleted.text()}`);
    }

    trashCache = { trashProjectId: projectId, trashProjectLabel: label };
    return trashCache;
}
