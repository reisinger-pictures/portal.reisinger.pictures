import {type APIRequestContext, type APIResponse} from '@playwright/test';
import {browserAuthHeaders} from './BrowserAuthHeaders';
import {E2ESessionHelper} from './E2ESessionHelper';
import {MailpitHelper} from './MailpitHelper';

/**
 * A real electronic withdrawal (§ 13a FAGG), created through the public flow.
 *
 * The admin view and the desktop withdrawal form are only worth testing if the
 * row they act on came from the product and not from a seeded shortcut: this
 * fixture creates a consumer contract, opens it, joins and signs a signer,
 * asks the public lookup for the mailed signed link and returns it. With
 * `submit` it also opens that signed link and records the declaration, which
 * is what creates the admin-visible request row. Nothing is mocked; the only
 * external dependency is Mailpit, which the E2E stack already uses for every
 * magic-link spec.
 */
export interface ElectronicWithdrawalFixture {
    contractId: string;
    contractNumber: string;
    signerName: string;
    signerEmail: string;
    /** The mailed frontend URL including the signed query string. */
    withdrawalLink: string;
}

export interface ElectronicWithdrawalFixtureOptions {
    /**
     * Submit the withdrawal after the lookup. A `ContractWithdrawalRequest`
     * row is only created by the submit endpoint, and the admin list reads
     * exclusively that table, so admin-facing specs need this step. The form
     * spec deliberately leaves it off: it exercises the form and persistence
     * itself.
     */
    submit?: boolean;
}

const uniqueSuffix = (): string =>
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

const requireString = (value: unknown, message: string): string => {
    if (typeof value !== 'string' || value.trim() === '') throw new Error(message);
    return value;
};

const requireOk = async (response: APIResponse, label: string): Promise<void> => {
    if (!response.ok()) {
        throw new Error(`${label} failed: ${response.status()} ${await response.text()}`);
    }
};

export async function createElectronicWithdrawal(
    request: APIRequestContext,
    helper: E2ESessionHelper,
    cookie: string,
    options: ElectronicWithdrawalFixtureOptions = {},
): Promise<ElectronicWithdrawalFixture> {
    const suffix = uniqueSuffix();
    const roleName = `Widerruf-${suffix}`;
    const signerName = `Widerruf E2E ${suffix}`;
    const signerEmail = `widerruf-${suffix}@example.com`;
    // `loginAs` leaves the session in the request jar, so every mutation -
    // including the public join/sign/lookup calls - is cookie-authenticated
    // and must carry the browser Origin/CSRF headers (ProtectApiMutations).
    const adminHeaders = {Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie)};
    const publicMutationHeaders = {Accept: 'application/json', ...browserAuthHeaders(cookie)};

    const createRes = await request.post('/api/management/contracts', {
        data: {
            available_roles: [roleName],
            allow_multiple_roles_per_signer: false,
            terms_html: `<p>Widerrufsvertrag ${suffix}</p>`,
            items: [{type: 'item', description: 'Shooting', notes: '', qty: 1, price: 14900}],
            discounts: [],
            legal_classification: 'consumer_distance',
        },
        headers: adminHeaders,
    });
    await requireOk(createRes, 'Creating the withdrawal contract');
    const created = await createRes.json() as {contract?: {id?: string}};
    const contractId = requireString(created.contract?.id, 'Contract fixture returned no contract id');
    helper.trackContract(contractId);

    const openRes = await request.post(`/api/management/contracts/${contractId}/open`, {headers: adminHeaders});
    await requireOk(openRes, 'Opening the withdrawal contract');
    const opened = await openRes.json() as {
        join_link?: string;
        contract?: {contract_number?: string | null};
    };
    const joinToken = requireString(opened.join_link, 'Open response carried no join_link')
        .split('/contracts/join/')[1];
    if (!joinToken) throw new Error('join_link did not contain a join token');
    const contractNumber = requireString(
        opened.contract?.contract_number,
        'Open response carried no contract_number',
    );

    const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
        data: {name: signerName, email: signerEmail, roles: [roleName]},
        headers: publicMutationHeaders,
    });
    await requireOk(joinRes, 'Joining the withdrawal contract');
    const joined = await joinRes.json() as {success?: unknown; name?: unknown; roles?: unknown};
    if (joined.success !== true) throw new Error('Join response did not confirm success');
    const personalToken = requireString(
        await new MailpitHelper(request).extractContractSignToken(signerEmail),
        `No personal signing link was mailed to ${signerEmail}`,
    );

    const contentRes = await request.get(`/api/contracts/sign/${personalToken}`, {
        headers: {Accept: 'application/json'},
    });
    await requireOk(contentRes, 'Reading the signing view');
    const content = await contentRes.json() as {contract?: {content_version?: number}};
    const contentVersion = content.contract?.content_version;
    if (typeof contentVersion !== 'number') throw new Error('Sign view carried no content_version');

    const signRes = await request.post(`/api/contracts/sign/${personalToken}`, {
        data: {accept_contract: true, content_version: contentVersion},
        headers: publicMutationHeaders,
    });
    await requireOk(signRes, 'Signing the withdrawal contract');

    const mailpit = new MailpitHelper(request);
    // The signature confirmation goes to the same address as the withdrawal
    // link. Clearing the mailbox first makes the following read unambiguous.
    await mailpit.deleteMessagesFor(signerEmail);

    const lookupRes = await request.post('/api/contracts/withdraw/lookup', {
        data: {contract_reference: contractNumber, email: signerEmail},
        headers: publicMutationHeaders,
    });
    if (lookupRes.status() !== 202) {
        throw new Error(`Withdrawal lookup failed: ${lookupRes.status()} ${await lookupRes.text()}`);
    }

    const mailedLink = await mailpit.extractLinkForEmail(
        signerEmail,
        /(https?:\/\/[^\s"'<>]*\/vertrag-widerrufen\/[0-9a-fA-F-]+\?[^\s"'<>]+)/,
    );
    if (!mailedLink) throw new Error(`No withdrawal link was mailed to ${signerEmail}`);
    const withdrawalLink = mailedLink.replaceAll('&amp;', '&');

    if (options.submit) {
        // The signed query is bound to the relative API path, so the frontend
        // URL can be forwarded byte-identically to the form endpoints.
        const signedQuery = new URL(withdrawalLink).search;
        const formPath = `/api/contracts/withdraw/${encodeURIComponent(contractId)}${signedQuery}`;

        const showRes = await request.get(formPath, {headers: {Accept: 'application/json'}});
        await requireOk(showRes, 'Opening the signed withdrawal link');

        const submitRes = await request.post(formPath, {
            data: {name: signerName, email: signerEmail, confirm: true},
            headers: publicMutationHeaders,
        });
        await requireOk(submitRes, 'Submitting the withdrawal');
    }

    return {
        contractId,
        contractNumber,
        signerName,
        signerEmail,
        withdrawalLink,
    };
}
