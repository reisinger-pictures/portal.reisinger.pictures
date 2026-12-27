import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect, type APIRequestContext } from '@playwright/test';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';
import { MailpitHelper } from '../helpers/MailpitHelper';

const SYNTHETIC_IDENTITY_FIXTURE = path.resolve(
    process.cwd(), '../backend/tests/Fixtures/identity/max-mustermann.jpg',
);

/** Create and open an identity-gated contract, joined by a synthetic signer. */
async function createIdentitySignLink(
    helper: E2ESessionHelper,
    request: APIRequestContext,
    signerName: string,
): Promise<string> {
    const admin = await helper.createIsolatedUser('super_admin');
    const cookie = await helper.loginAs(admin.email);
    const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
    const suffix = Math.random().toString(36).substring(2, 10);
    const roleName = `Ausweis-${suffix}`;

    const createRes = await request.post('/api/management/contracts', {
        data: {
            available_roles: [roleName],
            allow_multiple_roles_per_signer: false,
            terms_html: `<p>Ausweisprüfung ${suffix}</p>`,
            items: [],
            discounts: [],
            identity_document_required: true,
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

    const signerEmail = `max-${suffix}@example.com`;
    const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
        data: { name: signerName, email: signerEmail, roles: [roleName] },
        // The shared request context carries the admin session cookie, so the
        // mutation needs the same CSRF header as the management calls above.
        headers: { Accept: 'application/json', ...browserAuthHeaders(cookie) },
    });
    expect(joinRes.ok()).toBeTruthy();
    expect((await joinRes.json()).success).toBe(true);
    const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
    if (!personalToken) throw new Error(`No personal signing link was mailed to ${signerEmail}`);
    return personalToken;
}

/**
 * Issue #344: UI gating of the public sign view. The personal signing link is
 * an invite link, so the direct navigation is deliberate. OCR and the sign
 * response are stubbed here: both are covered by deterministic backend tests,
 * while this spec pins the German UI states without depending on Tesseract.
 * All locators are scoped to <main>.
 */
test.describe('Contract identity upload gate', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Flag on: upload step unlocks signing only after verification', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const roleName = `Ausweis-${suffix}`;

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: [roleName],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Ausweisprüfung ${suffix}</p>`,
                items: [],
                discounts: [],
                identity_document_required: true,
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
            data: { name: 'Anna Model', email: signerEmail, roles: [roleName] },
            // The shared request context carries the admin session cookie, so the
            // mutation needs the same CSRF header as the management calls above.
            headers: { Accept: 'application/json', ...browserAuthHeaders(cookie) },
        });
        expect(joinRes.ok()).toBeTruthy();
        expect((await joinRes.json()).success).toBe(true);
        const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
        expect(personalToken).toBeDefined();

        // The first upload is rejected like a wrong document, the second one
        // succeeds. Both answers are stubbed: OCR runs in backend tests.
        let rejectNextUpload = true;

        await page.route('**/api/contracts/sign/**', async route => {
            const url = route.request().url();
            if (url.endsWith('/identity-document')) {
                if (rejectNextUpload) {
                    rejectNextUpload = false;
                    await route.fulfill({
                        status: 422,
                        contentType: 'application/json',
                        body: JSON.stringify({ reason: 'name_mismatch' }),
                    });
                    return;
                }
                await route.fulfill({
                    status: 201,
                    contentType: 'application/json',
                    body: JSON.stringify({ document: {
                        id: 1,
                        status: 'verified',
                        checked_at: new Date().toISOString(),
                        name_matches: true,
                        birthdate_valid: true,
                        age_ok: true,
                    } }),
                });
                return;
            }
            if (route.request().method() === 'POST') {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: true, message: 'Vertrag erfolgreich unterschrieben' }),
                });
                return;
            }
            await route.continue();
        });

        await page.goto(`/contracts/sign/${personalToken}`);

        const main = page.locator('main');
        await expect(main.getByTestId('identity-upload')).toBeVisible();
        // Derselbe Satz steht auch im Pflicht-Erklärer über dem Upload; der
        // Upload-Hinweis selbst ist das hier geprüfte Element (Strict-Mode).
        await expect(main.getByTestId('identity-upload')
            .getByText('Die automatische Prüfung ersetzt keine manuelle Kontrolle durch das Studio.')).toBeVisible();
        await expect(main.getByTestId('contract-identity-required-explainer')).toContainText('verschlüsselt und privat gespeichert');
        await expect(main.getByRole('link', { name: 'Widerrufsbelehrung' })).toHaveAttribute('href', '/widerruf');
        const signButton = main.getByRole('button', { name: /Verbindlich unterschreiben/ });
        await expect(signButton).toBeDisabled();

        await main.getByLabel(/Ausweisdokument/).setInputFiles({
            name: 'falscher-ausweis.png',
            mimeType: 'image/png',
            buffer: Buffer.from('stubbed wrong identity document'),
        });
        await main.getByRole('button', { name: 'Ausweis prüfen' }).click();

        // A rejected document is named in German and keeps the sign button off.
        await expect(main.getByTestId('identity-rejection')).toHaveText('Der Name auf dem Ausweis entspricht nicht dem Unterzeichner.');
        await expect(signButton).toBeDisabled();

        await main.getByLabel(/Ausweisdokument/).setInputFiles({
            name: 'ausweis.png',
            mimeType: 'image/png',
            buffer: Buffer.from('stubbed identity document'),
        });
        await main.getByRole('button', { name: 'Ausweis prüfen' }).click();

        await expect(main.getByTestId('identity-verified')).toBeVisible();
        await expect(main.getByText('✓ Name stimmt mit dem Unterzeichner überein.')).toBeVisible();
        await main.locator('label').filter({ hasText: 'Ich habe den oben angezeigten Vertrag' })
            .locator('input[type="checkbox"]').check();
        await expect(signButton).toBeEnabled();
        await signButton.click();
        await expect(main.getByText('Vertrag unterschrieben!')).toBeVisible();
    });

    // Austrian FAGG: a consumer contract no longer blocks signing on an
    // early-performance declaration. Both declarations are optional. The sign
    // POST itself is stubbed (the server is the audit boundary); the checkbox
    // UI is real. The sign-payload contract is owned by
    // contracts-withdrawal.spec.ts, not repeated here.
    test('Consumer contract: signing works without any declaration', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const roleName = `Verbraucher-${suffix}`;

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: [roleName],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Verbrauchervertrag ${suffix}</p>`,
                items: [],
                discounts: [],
                legal_classification: 'consumer_distance',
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

        const signerEmail = `anna-verbraucher-${suffix}@example.com`;
        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Anna Verbraucherin', email: signerEmail, roles: [roleName] },
            headers: { Accept: 'application/json', ...browserAuthHeaders(cookie) },
        });
        expect(joinRes.ok()).toBeTruthy();
        expect((await joinRes.json()).success).toBe(true);
        const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
        expect(personalToken).toBeDefined();

        await page.route('**/api/contracts/sign/**', async route => {
            if (route.request().method() === 'POST') {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({ success: true, message: 'Vertrag erfolgreich unterschrieben' }),
                });
                return;
            }
            await route.continue();
        });

        await page.goto(`/contracts/sign/${personalToken}`);

        const main = page.locator('main');
        const signButton = main.getByRole('button', { name: /Verbindlich unterschreiben/ });
        const earlyBlock = main.getByTestId('contract-early-performance-consent');
        await expect(earlyBlock).toBeVisible();
        await expect(earlyBlock).toContainText('Vorzeitiger Leistungsbeginn');
        await expect(earlyBlock.getByRole('checkbox')).toHaveCount(2);
        await expect(earlyBlock.getByRole('checkbox').first()).not.toBeChecked();
        await expect(earlyBlock.getByRole('checkbox').last()).not.toBeChecked();
        await expect(signButton).toBeDisabled();

        // Accepting the contract alone unlocks signing; no declaration needed.
        await main.locator('label').filter({ hasText: 'Ich habe den oben angezeigten Vertrag' })
            .locator('input[type="checkbox"]').check();
        await expect(signButton).toBeEnabled();
        await signButton.click();

        await expect(main.getByText('Vertrag unterschrieben!')).toBeVisible();
        await expect(main.getByTestId('contract-signed-next-step'))
            .toContainText('Deine unterschriftsbezogenen Bestätigungs- und Vertragsdokumente werden nach deiner Unterschrift per E-Mail an');
    });

    // Unstubbed real flow: exercises the backend OCR on the synthetic
    // MUSTERAUSWEIS/SPECIMEN fixture, then signs the contract for real.
    test('Real OCR: synthetic specimen passes verification and unlocks signing', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const personalToken = await createIdentitySignLink(helper, request, 'Max Mustermann');

        await page.goto(`/contracts/sign/${personalToken}`);

        const main = page.locator('main');
        await expect(main.getByTestId('identity-upload')).toBeVisible();
        await main.getByLabel(/Ausweisdokument/).setInputFiles(SYNTHETIC_IDENTITY_FIXTURE);
        await expect(main.getByTestId('identity-file-ready')).toBeVisible();
        await main.getByRole('button', { name: 'Ausweis prüfen' }).click();

        await expect(main.getByTestId('identity-verified')).toBeVisible();
        await main.locator('label').filter({ hasText: 'Ich habe den oben angezeigten Vertrag' })
            .locator('input[type="checkbox"]').check();
        const signButton = main.getByRole('button', { name: /Verbindlich unterschreiben/ });
        await expect(signButton).toBeEnabled();
        await signButton.click();
        await expect(main.getByText('Vertrag unterschrieben!')).toBeVisible();
    });

    // The browser downscales an oversized JPEG so the signer can upload it;
    // canvas re-encoding strips the trailing padding before it reaches OCR.
    test('Browser compresses an oversized JPEG before verification', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const personalToken = await createIdentitySignLink(helper, request, 'Max Mustermann');
        const fixture = readFileSync(SYNTHETIC_IDENTITY_FIXTURE);
        // JPEG decoders ignore trailing bytes after EOI, so padding the
        // specimen above 10 MiB keeps a decodable image while tripping the
        // frontend size limit.
        const padded = Buffer.concat([fixture, Buffer.alloc(10 * 1024 * 1024 + 1 - fixture.length)]);
        expect(padded.length).toBeGreaterThan(10 * 1024 * 1024);

        await page.goto(`/contracts/sign/${personalToken}`);

        const main = page.locator('main');
        await expect(main.getByTestId('identity-upload')).toBeVisible();
        await main.getByLabel(/Ausweisdokument/).setInputFiles({
            name: 'grosser-ausweis.jpg',
            mimeType: 'image/jpeg',
            buffer: padded,
        });

        await expect(main.getByTestId('identity-compressed')).toBeVisible();
        await expect(main.getByTestId('identity-file-ready')).toBeVisible();
        await expect(main.getByTestId('contract-identity-preview-image')).toBeVisible();
        await main.getByRole('button', { name: 'Ausweis prüfen' }).click();
        await expect(main.getByTestId('identity-verified')).toBeVisible();
    });
});
