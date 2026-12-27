// Deterministic fixture for the three #351 UI-review states: the contract
// editor's takeover-source chip, the customer identity upload dialog and the
// public sign view's "document on file" hint.
//
// The helper is per-worker cached: every call logs the harness admin in once,
// and the data persists for the worker's three routes.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { APIRequestContext } from '@playwright/test';
import { browserAuthHeadersFromRequest } from '../e2e/helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../e2e/helpers/E2ESessionHelper';
import { MailpitHelper } from '../e2e/helpers/MailpitHelper';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';

type SeededIdentity = {
    contractId: string;
    customerName: string;
    personalToken: string;
};

type IdResponse = { customer?: { id?: unknown }, contract?: { id?: unknown } };
type OpenResponse = { join_link?: unknown };
type JoinResponse = { success?: unknown; name?: unknown; roles?: unknown };

let identityCache: SeededIdentity | null = null;

export async function seedIdentityTakeover(request: APIRequestContext): Promise<SeededIdentity> {
    if (identityCache) return identityCache;

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL);
    const headers = {
        Accept: 'application/json',
        Cookie: cookie,
        ...await browserAuthHeadersFromRequest(request),
    };
    const suffix = Math.random().toString(36).slice(2, 8);
    const customerName = `UIReview Ausweis ${suffix}`;
    const roleName = `Ausweis-${suffix}`;

    const post = async (url: string, data: Record<string, unknown>): Promise<unknown> => {
        const response = await request.post(url, { data, headers });
        if (!response.ok()) {
            throw new Error(`UI-review identity seed: POST ${url} failed (${response.status()}): ${await response.text()}`);
        }
        return await response.json();
    };

    const customerResponse = await post('/api/management/customers', {
        name: customerName,
        email: `ui-review-identity-${suffix}@example.com`,
        birthdate: '1995-05-15',
    }) as IdResponse;
    const customerId = customerResponse.customer?.id;
    if (typeof customerId !== 'string') {
        throw new Error('UI-review identity seed: customer response has no id');
    }

    const document = readFileSync(path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg'));
    const upload = await request.post(`/api/management/customers/${customerId}/identity-document`, {
        headers,
        multipart: { document: { name: 'ausweis.jpg', mimeType: 'image/jpeg', buffer: document } },
    });
    if (!upload.ok()) {
        throw new Error(`UI-review identity seed: identity upload failed (${upload.status()}): ${await upload.text()}`);
    }

    // `items: []` is intentional: the editor's untouched empty row must be
    // dropped before save (the #351 follow-up fix).
    const contractResponse = await post('/api/management/contracts', {
        available_roles: [roleName],
        allow_multiple_roles_per_signer: false,
        terms_html: `<p>Ausweisübernahme ${suffix}</p>`,
        items: [],
        discounts: [],
        identity_document_required: true,
        identity_document_source_customer_id: customerId,
    }) as IdResponse;
    const contractId = contractResponse.contract?.id;
    if (typeof contractId !== 'string') {
        throw new Error('UI-review identity seed: contract response has no id');
    }

    const opened = await post(`/api/management/contracts/${contractId}/open`, {}) as OpenResponse;
    const joinToken = typeof opened.join_link === 'string'
        ? opened.join_link.split('/contracts/join/')[1]
        : undefined;
    if (!joinToken) {
        throw new Error('UI-review identity seed: open did not return a join token');
    }

    const signerEmail = `signer-${suffix}@example.com`;
    const joinedResponse = await request.post(`/api/contracts/join/${joinToken}`, {
        data: { name: customerName, email: signerEmail, roles: [roleName] },
        headers: { Accept: 'application/json', ...await browserAuthHeadersFromRequest(request) },
    });
    if (!joinedResponse.ok()) {
        throw new Error(`UI-review identity seed: join failed (${joinedResponse.status()}): ${await joinedResponse.text()}`);
    }
    const joined = await joinedResponse.json() as JoinResponse;
    if (joined.success !== true) {
        throw new Error('UI-review identity seed: join response did not confirm success');
    }
    const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
    if (!personalToken) throw new Error(`UI-review identity seed: no signing link was mailed to ${signerEmail}`);

    identityCache = { contractId, customerName, personalToken };

    return identityCache;
}
