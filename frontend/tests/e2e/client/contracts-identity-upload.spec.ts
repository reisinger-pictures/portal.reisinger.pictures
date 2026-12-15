import { test, expect } from '@playwright/test';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';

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
        const cookie = await helper.loginAs(admin.email, admin.password);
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

        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Anna Model', email: `anna-${suffix}@example.com`, roles: [roleName] },
            // The shared request context carries the admin session cookie, so the
            // mutation needs the same CSRF header as the management calls above.
            headers: { Accept: 'application/json', ...browserAuthHeaders(cookie) },
        });
        expect(joinRes.ok()).toBeTruthy();
        const { personal_token: personalToken } = await joinRes.json() as { personal_token: string };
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
    // early-performance declaration. Both declarations are optional and the
    // sign POST carries their actual state. The sign POST itself is stubbed
    // (the server is the audit boundary); the checkbox UI is real.
    test('Consumer contract: signing works without any declaration', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email, admin.password);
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

        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Anna Verbraucherin', email: `anna-verbraucher-${suffix}@example.com`, roles: [roleName] },
            headers: { Accept: 'application/json', ...browserAuthHeaders(cookie) },
        });
        expect(joinRes.ok()).toBeTruthy();
        const { personal_token: personalToken } = await joinRes.json() as { personal_token: string };
        expect(personalToken).toBeDefined();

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
        expect(signPayload).toMatchObject({
            accept_contract: true,
            early_performance_requested: false,
            early_performance_acknowledged: false,
        });
    });
});
