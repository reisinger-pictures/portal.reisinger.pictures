import { test, expect, type APIRequestContext } from '@playwright/test';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';
import { MailpitHelper } from '../helpers/MailpitHelper';

/**
 * Austrian FAGG consumer withdrawal (V108).
 *
 * The contract provisioning is real. The sign POST and the withdrawal form
 * endpoints are stubbed: the audit write and the signed-link validation are
 * backend behaviour with deterministic backend tests, while this spec pins the
 * German UI states, the optional declarations and the neutral lookup answer.
 * Magic links from e-mail are navigated directly (E2E rule exception).
 * All locators are scoped to <main>.
 */

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const WITHDRAWAL_QUERY = 'expires=1767225600&signature=e2e-signature';

async function createSignLink(
    request: APIRequestContext,
    helper: E2ESessionHelper,
    cookie: string,
    classification = 'consumer_distance',
): Promise<string> {
    const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
    const suffix = Math.random().toString(36).substring(2, 10);
    const roleName = `Widerruf-${suffix}`;

    const createRes = await request.post('/api/management/contracts', {
        data: {
            available_roles: [roleName],
            allow_multiple_roles_per_signer: false,
            terms_html: `<p>Widerrufsvertrag ${suffix}</p>`,
            items: [{ type: 'item', description: 'Shooting', notes: '', qty: 1, price: 14900 }],
            discounts: [],
            legal_classification: classification,
        },
        headers,
    });
    expect(createRes.ok()).toBeTruthy();
    const { contract } = await createRes.json() as { contract: { id: string } };
    helper.trackContract(contract.id);

    const openRes = await request.post(`/api/management/contracts/${contract.id}/open`, { headers });
    expect(openRes.ok()).toBeTruthy();
    const { join_link } = await openRes.json() as { join_link: string };
    const joinToken = join_link.split('/contracts/join/')[1];
    expect(joinToken).toBeDefined();

    const signerEmail = `anna-${suffix}@example.com`;
    const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
        data: { name: 'Anna Verbraucherin', email: signerEmail, roles: [roleName] },
        headers: { Accept: 'application/json', ...browserAuthHeaders(cookie) },
    });
    expect(joinRes.ok()).toBeTruthy();
    const joinData = await joinRes.json() as { success?: unknown; name?: unknown; roles?: unknown };
    expect(joinData.success).toBe(true);
    expect(joinData).not.toHaveProperty('personal_token');
    const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
    expect(personalToken).toBeDefined();
    return `/contracts/sign/${personalToken}`;
}

test.describe('Consumer withdrawal', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('consumer signs without any early-performance declaration', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const signPath = await createSignLink(request, helper, cookie);

        let signPayload: unknown = null;
        await page.route('**/api/contracts/sign/**', async route => {
            if (route.request().method() === 'POST') {
                signPayload = route.request().postDataJSON() as unknown;
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: true, message: 'Vertrag erfolgreich unterschrieben' }),
                });
                return;
            }
            await route.continue();
        });

        await page.goto(signPath);
        const main = page.locator('main');

        // The frozen instruction and the prominent withdrawal entry point.
        const withdrawal = main.getByTestId('contract-withdrawal');
        await expect(withdrawal).toBeVisible();
        await expect(withdrawal.getByRole('link', { name: 'Vertrag widerrufen' }))
            .toHaveAttribute('href', /\/vertrag-widerrufen$/);
        await expect(withdrawal).toContainText('Die Rücktrittsfrist beginnt mit der Unterzeichnung.');
        await expect(withdrawal).toContainText('nicht vorgeschrieben');

        // Both declarations exist, are unchecked and are never required.
        const declarations = main.getByTestId('contract-early-performance-consent').getByRole('checkbox');
        await expect(declarations).toHaveCount(2);
        await expect(declarations.first()).not.toBeChecked();
        await expect(declarations.last()).not.toBeChecked();
        await expect(declarations.first()).not.toHaveAttribute('required', '');

        const signButton = main.getByRole('button', { name: /Zahlungspflichtig abschließen/ });
        await expect(signButton).toBeDisabled();
        await main.locator('label').filter({ hasText: 'Ich habe den oben angezeigten Vertrag' })
            .locator('input[type="checkbox"]').check();
        await expect(signButton).toBeEnabled();

        await signButton.click();
        await expect(main.getByText('Vertrag unterschrieben!')).toBeVisible();
        expect(signPayload).toMatchObject({
            accept_contract: true,
            early_performance_requested: false,
            early_performance_acknowledged: false,
        });
    });

    test('both declarations toggle independently and travel in the sign payload', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const signPath = await createSignLink(request, helper, cookie);

        let signPayload: unknown = null;
        await page.route('**/api/contracts/sign/**', async route => {
            if (route.request().method() === 'POST') {
                signPayload = route.request().postDataJSON() as unknown;
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: true, message: 'Vertrag erfolgreich unterschrieben' }),
                });
                return;
            }
            await route.continue();
        });

        await page.goto(signPath);
        const main = page.locator('main');
        const block = main.getByTestId('contract-early-performance-consent');
        const requestBox = block.getByRole('checkbox').first();
        const acknowledgementBox = block.getByRole('checkbox').last();

        await requestBox.check();
        await expect(requestBox).toBeChecked();
        await expect(acknowledgementBox).not.toBeChecked();

        await acknowledgementBox.check();
        await expect(requestBox).toBeChecked();
        await expect(acknowledgementBox).toBeChecked();

        // Unchecking one must not touch the other.
        await requestBox.uncheck();
        await expect(requestBox).not.toBeChecked();
        await expect(acknowledgementBox).toBeChecked();
        await requestBox.check();

        await main.locator('label').filter({ hasText: 'Ich habe den oben angezeigten Vertrag' })
            .locator('input[type="checkbox"]').check();
        await main.getByRole('button', { name: /Zahlungspflichtig abschließen/ }).click();

        await expect(main.getByText('Vertrag unterschrieben!')).toBeVisible();
        expect(signPayload).toMatchObject({
            accept_contract: true,
            early_performance_requested: true,
            early_performance_acknowledged: true,
        });
    });

    test('electronic withdrawal: neutral lookup, signed link, confirmation and idempotent repeat', { tag: ['@feature:contracts'] }, async ({ page }) => {
        await page.route('**/api/contracts/withdraw/lookup', async route => {
            await route.fulfill({
                status: 202,
                contentType: 'application/json',
                body: JSON.stringify({ success: true }),
            });
        });

        let submitCount = 0;
        let alreadySubmitted = false;
        let contractWithdrawnAt: string | null = null;
        // The signed link is the credential; its query string stays untouched.
        await page.route('**/api/contracts/withdraw/*?expires=*', async route => {
            if (route.request().method() === 'GET') {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        contract_number: 'RF-2026-0007',
                        concluded_at: '2026-01-03T10:00:00+01:00',
                        contract_withdrawn_at: contractWithdrawnAt,
                        signer: { name: 'Anna Verbraucherin', email: 'anna@example.com' },
                        withdrawal_instruction_version: '2026-12-12',
                        withdrawal_instruction_text: null,
                        withdrawal_model_form_text: null,
                        period: {
                            starts_at: '2026-01-03T10:00:00+01:00',
                            ends_at: '2026-01-17T10:00:00+01:00',
                            ends_at_label: '17.01.2026',
                        },
                        function_url: 'https://portal.example.test/vertrag-widerrufen',
                    }),
                });
                return;
            }
            submitCount += 1;
            if (alreadySubmitted) {
                // The server answers a repeat submission idempotently.
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: true, already_submitted: true }),
                });
                return;
            }
            alreadySubmitted = true;
            contractWithdrawnAt = '2026-01-03T10:15:00+01:00';
            await route.fulfill({
                status: 201,
                contentType: 'application/json',
                body: JSON.stringify({
                    id: 'withdrawal-1',
                    status: 'received',
                    received_at: '2026-01-03T10:15:00+01:00',
                    contract_reference: 'RF-2026-0007',
                    consumer_name: 'Anna Verbraucherin',
                    consumer_email: 'anna@example.com',
                }),
            });
        });

        // Entry point on the public withdrawal page.
        await page.goto('/widerruf');
        await page.locator('main').getByRole('link', { name: 'Vertrag widerrufen' }).click();

        const main = page.locator('main');
        await expect(main.getByRole('heading', { name: 'Vertrag widerrufen' })).toBeVisible();
        await main.getByLabel('Vertragsnummer').fill('RF-2026-0007');
        await main.getByLabel('E-Mail-Adresse').fill('anna@example.com');
        await main.getByRole('button', { name: 'Bestätigungslink anfordern' }).click();

        // Neutral answer: no hint whether the contract exists.
        await expect(main.getByTestId('withdrawal-lookup-confirmation')).toContainText(
            'Wenn die Angaben zu einem Vertrag mit Rücktrittsrecht passen, haben wir Ihnen einen Bestätigungslink per E-Mail geschickt.',
        );
        await expect(main.getByText(/Vertrag gefunden/i)).toHaveCount(0);

        // The mailed signed link is a magic link and is opened directly.
        await page.goto(`/vertrag-widerrufen/${CONTRACT_ID}?${WITHDRAWAL_QUERY}`);
        await expect(main.getByTestId('withdrawal-contract-reference')).toHaveText('RF-2026-0007');
        await expect(main.getByTestId('withdrawal-ends-at')).toHaveText('17.01.2026');
        await expect(main.getByLabel('Name')).toHaveValue('Anna Verbraucherin');
        await expect(main.getByLabel('E-Mail-Adresse')).toHaveValue('anna@example.com');

        await main.getByRole('checkbox', { name: 'Ich widerrufe diesen Vertrag hiermit verbindlich.' }).check();
        await main.getByRole('button', { name: 'Widerruf bestätigen' }).click();

        await expect(main.getByTestId('withdrawal-confirmation')).toContainText(
            'Ihr Widerruf ist eingegangen. Sie erhalten unverzüglich eine Bestätigung per E-Mail.',
        );
        expect(submitCount).toBe(1);

        // Reopening the link and submitting again must not create a second
        // request server-side; the conflict is shown as a receipt, not an error.
        await page.goto(`/vertrag-widerrufen/${CONTRACT_ID}?${WITHDRAWAL_QUERY}`);
        // A declaration already received ends the contract as a whole (#476).
        await expect(main.getByTestId('withdrawal-contract-already-withdrawn')).toContainText(
            'Der Widerruf wirkt für den gesamten Vertrag.',
        );
        await main.getByRole('checkbox', { name: 'Ich widerrufe diesen Vertrag hiermit verbindlich.' }).check();
        await main.getByRole('button', { name: 'Widerruf bestätigen' }).click();

        await expect(main.getByTestId('withdrawal-confirmation')).toBeVisible();
        expect(submitCount).toBe(2);
    });

    test.describe('mobile', () => {
        test.use({ viewport: { width: 390, height: 844 } });

        test('withdrawal form is usable on a phone', { tag: ['@feature:contracts', '@mobile'] }, async ({ page }) => {
            test.skip(
                test.info().project.name !== 'Mobile Chrome',
                'Viewport is pinned to 390×844; the Desktop run would duplicate the same measurement.',
            );

            await page.route('**/api/contracts/withdraw/*?expires=*', async route => {
                if (route.request().method() === 'GET') {
                    await route.fulfill({
                        status: 200,
                        contentType: 'application/json',
                        body: JSON.stringify({
                            contract_number: 'RF-2026-0008',
                            concluded_at: '2026-01-03T10:00:00+01:00',
                            signer: { name: 'Anna Verbraucherin', email: 'anna@example.com' },
                            withdrawal_instruction_version: '2026-12-12',
                            withdrawal_instruction_text: null,
                            withdrawal_model_form_text: null,
                            period: {
                                starts_at: '2026-01-03T10:00:00+01:00',
                                ends_at: '2026-01-17T10:00:00+01:00',
                                ends_at_label: '17.01.2026',
                            },
                            function_url: 'https://portal.example.test/vertrag-widerrufen',
                        }),
                    });
                    return;
                }
                await route.fulfill({
                    status: 201,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        id: 'withdrawal-2',
                        status: 'received',
                        received_at: '2026-01-03T10:15:00+01:00',
                        contract_reference: 'RF-2026-0008',
                        consumer_name: 'Anna Verbraucherin',
                        consumer_email: 'anna@example.com',
                    }),
                });
            });

            await page.goto(`/vertrag-widerrufen/${CONTRACT_ID}?${WITHDRAWAL_QUERY}`);
            const main = page.locator('main');

            await expect(main.getByTestId('withdrawal-contract-reference')).toBeVisible();

            for (const field of [main.getByLabel('Name'), main.getByLabel('E-Mail-Adresse')]) {
                expect((await field.boundingBox())?.height ?? 0, 'Eingabefelder müssen mindestens 44 px hoch sein.')
                    .toBeGreaterThanOrEqual(44);
            }
            const submit = main.getByRole('button', { name: 'Widerruf bestätigen' });
            expect((await submit.boundingBox())?.height ?? 0, 'Der Bestätigen-Button muss mindestens 44 px hoch sein.')
                .toBeGreaterThanOrEqual(44);

            await main.getByRole('checkbox', { name: 'Ich widerrufe diesen Vertrag hiermit verbindlich.' }).check();
            await submit.click();

            await expect(main.getByTestId('withdrawal-confirmation')).toBeVisible();
        });
    });
});
