// Deterministic fixture for the #467 UI-review state: the public sign view of
// a consumer contract (is_consumer_contract) with its optional, independent
// early-performance declarations.
//
// The helper is per-worker cached: every call logs the harness admin in once,
// and the data persists for the worker's route.

import type { APIRequestContext } from '@playwright/test';
import { browserAuthHeadersFromRequest } from '../e2e/helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../e2e/helpers/E2ESessionHelper';
import { MailpitHelper } from '../e2e/helpers/MailpitHelper';

const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin@example.com';

type SeededConsumer = {
    contractId: string;
    personalToken: string;
};

type IdResponse = { contract?: { id?: unknown } };
type OpenResponse = { join_link?: unknown };
type JoinResponse = { success?: unknown; name?: unknown; roles?: unknown };

let consumerCache: SeededConsumer | null = null;

export async function seedConsumerContractSign(request: APIRequestContext): Promise<SeededConsumer> {
    if (consumerCache) return consumerCache;

    const helper = new E2ESessionHelper(request);
    const cookie = await helper.loginAs(ADMIN_EMAIL);
    const headers = {
        Accept: 'application/json',
        Cookie: cookie,
        ...await browserAuthHeadersFromRequest(request),
    };
    const suffix = Math.random().toString(36).slice(2, 8);
    const roleName = `Verbraucher-${suffix}`;

    const post = async (url: string, data: Record<string, unknown>): Promise<unknown> => {
        const response = await request.post(url, { data, headers });
        if (!response.ok()) {
            throw new Error(`UI-review consumer seed: POST ${url} failed (${response.status()}): ${await response.text()}`);
        }
        return await response.json();
    };

    // `items: []` mirrors the identity seed: a consumer contract for the
    // public sign view only, no pricing rows needed.
    const contractResponse = await post('/api/management/contracts', {
        available_roles: [roleName],
        allow_multiple_roles_per_signer: false,
        terms_html: `<p>Verbrauchervertrag ${suffix}</p>`,
        items: [],
        discounts: [],
        is_consumer_contract: true,
    }) as IdResponse;
    const contractId = contractResponse.contract?.id;
    if (typeof contractId !== 'string') {
        throw new Error('UI-review consumer seed: contract response has no id');
    }

    const opened = await post(`/api/management/contracts/${contractId}/open`, {}) as OpenResponse;
    const joinToken = typeof opened.join_link === 'string'
        ? opened.join_link.split('/contracts/join/')[1]
        : undefined;
    if (!joinToken) {
        throw new Error('UI-review consumer seed: open did not return a join token');
    }

    const signerEmail = `signer-verbraucher-${suffix}@example.com`;
    const joinedResponse = await request.post(`/api/contracts/join/${joinToken}`, {
        data: { name: `UIReview Verbraucherin ${suffix}`, email: signerEmail, roles: [roleName] },
        headers: { Accept: 'application/json', ...await browserAuthHeadersFromRequest(request) },
    });
    if (!joinedResponse.ok()) {
        throw new Error(`UI-review consumer seed: join failed (${joinedResponse.status()}): ${await joinedResponse.text()}`);
    }
    const joined = await joinedResponse.json() as JoinResponse;
    if (joined.success !== true) {
        throw new Error('UI-review consumer seed: join response did not confirm success');
    }
    const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
    if (!personalToken) throw new Error(`UI-review consumer seed: no signing link was mailed to ${signerEmail}`);

    consumerCache = { contractId, personalToken };

    return consumerCache;
}
