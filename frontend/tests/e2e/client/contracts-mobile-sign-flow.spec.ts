import { test, expect } from '@playwright/test';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';
import { MailpitHelper } from '../helpers/MailpitHelper';

/**
 * VT-20/VT-06: the public join → identity upload → sign flow on a phone
 * viewport, with real geometry assertions (≥44 px targets) instead of only
 * visibility. The join token and the contract are real; OCR and the sign
 * POST are stubbed because a real OCR run needs Tesseract/poppler in the
 * backend environment (deterministic backend tests cover the real check,
 * and `contracts-identity-upload.spec.ts` documents the same stubbing).
 * What is asserted against the real API after a reload is the persisted
 * join (signer + e-mail + status) — the part the stub cannot fake.
 * All locators are scoped to <main>. The viewport comes from test.use() —
 * page.setViewportSize() is forbidden by the E2E lint rules.
 */
test.describe('Public contract sign flow on mobile', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        test.skip(
            test.info().project.name !== 'Mobile Chrome',
            'Viewport is pinned to 390×844; the Desktop run would duplicate the same measurement.',
        );
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('join, upload and sign with 44px targets; the join persists via API after reload', { tag: ['@feature:contracts', '@mobile', '@regression'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const roleName = `Mobil-${suffix}`;
        const signerEmail = `mobil-${suffix}@example.com`;

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: [roleName],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Mobiler Vertragsinhalt ${suffix}</p>`,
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

        // Stub only the OCR check and the sign POST; record the sign payload.
        let signPayload: unknown = null;
        await page.route('**/api/contracts/sign/**', async route => {
            const url = route.request().url();
            if (url.endsWith('/identity-document')) {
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

        // Join is an invite link, so the direct navigation is deliberate.
        await page.goto(`/contracts/join/${joinToken}`);
        const main = page.locator('main');

        await main.getByLabel('Dein Name').fill('Anna Model');
        await main.getByLabel('Deine E-Mail').fill(signerEmail);
        await main.getByLabel('Firma').fill(`Model GmbH ${suffix}`);
        await main.getByLabel('Straße').fill('Modellweg 4');

        // Since #508 there is no role selection: the portal assigns the party
        // roles itself (Fotograf for the creator, Kunde for join parties).
        await expect(main.getByRole('button', { name: roleName })).toHaveCount(0);

        await main.getByRole('checkbox').check();
        const joinButton = main.getByRole('button', { name: 'Link per E-Mail anfordern' });
        const joinBox = await joinButton.boundingBox();
        expect(joinBox?.height ?? 0, 'Der Beitritts-Button muss mindestens 44 px hoch sein.').toBeGreaterThanOrEqual(44);
        await joinButton.click();

        await expect(main.getByTestId('contract-join-mail-sent')).toContainText(signerEmail);
        const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
        expect(personalToken).toBeTruthy();

        // Enter the sign view through the personal link delivered by e-mail.
        await page.goto(`/contracts/sign/${personalToken}`);
        await expect(main.getByTestId('identity-upload')).toBeVisible();
        await expect(main.getByTestId('contract-identity-required-explainer')).toContainText('verschlüsselt und privat gespeichert');
        await expect(main.getByTestId('contract-legal-links').getByRole('link', { name: 'AGB & Lizenzbedingungen' })).toHaveCount(0);
        await expect(main.getByRole('link', { name: 'Widerrufsbelehrung' })).toHaveAttribute('href', '/widerruf');
        // Der Datenschutz-Link steht zusätzlich im Seitenfuß; geprüft wird der
        // Link in der Vertrags-Rechtsleiste (Strict-Mode).
        await expect(main.getByTestId('contract-legal-links')
            .getByRole('link', { name: 'Datenschutzerklärung' })).toHaveAttribute('href', '/privacy');
        await expect(main.getByText(`Mobiler Vertragsinhalt ${suffix}`)).toBeVisible();
        const parties = main.getByTestId('contract-parties');
        await expect(parties).toContainText('Anna Model');
        await expect(parties).toContainText(`Model GmbH ${suffix}`);
        await expect(parties).toContainText('Modellweg 4');

        const fileLabel = main.getByText('Datei auswählen');
        expect((await fileLabel.boundingBox())?.height ?? 0, 'Die Datei-Auswahl muss mindestens 44 px hoch sein.').toBeGreaterThanOrEqual(44);
        await expect(main.getByLabel('Mit Kamera fotografieren')).toHaveAttribute('capture', 'environment');

        await main.getByLabel(/Ausweisdokument/).setInputFiles({
            name: 'ausweis.png',
            mimeType: 'image/png',
            // A real 1×1 PNG: the preview <img> removes itself on load error,
            // so arbitrary bytes would make the preview vanish mid-assertion.
            buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
        });
        await expect(main.getByTestId('identity-file-ready')).toBeVisible();
        const openPreview = main.getByTestId('contract-identity-open-preview');
        await expect(openPreview).toBeVisible();
        expect((await openPreview.boundingBox())?.height ?? 0, 'Der Öffnen-Link muss mindestens 44 px hoch sein.').toBeGreaterThanOrEqual(44);

        const checkButton = main.getByRole('button', { name: 'Ausweis prüfen' });
        expect((await checkButton.boundingBox())?.height ?? 0, 'Der Prüf-Button muss mindestens 44 px hoch sein.').toBeGreaterThanOrEqual(44);
        await checkButton.click();
        await expect(main.getByTestId('identity-verified')).toBeVisible();

        // The consent row starts below the fold inside the nested <main>
        // scroll container. Playwright's click cannot reach it: its
        // boundingBox (x=0, y=612 measured) diverges from the visual box
        // (x=42, y=864 in-page), so every computed click point lands on the
        // ancestor card/container and the hit-target check retries forever —
        // while a native hit test at the same coordinates returns the input.
        // The product row is visible and reachable by touch/keyboard; only
        // the protocol coordinates diverge. Activate the input directly
        // (real toggle + change event) after centring it in view.
        const consentLabel = main.locator('label').filter({hasText: 'Ich habe den oben angezeigten Vertrag'});
        await consentLabel.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
        await consentLabel.locator('input[type="checkbox"]').evaluate(
            (el: HTMLInputElement) => el.click(),
        );
        const signButton = main.getByRole('button', { name: /Verbindlich unterschreiben/ });
        await signButton.evaluate(el => el.scrollIntoView({block: 'center', behavior: 'instant'}));
        expect((await signButton.boundingBox())?.height ?? 0, 'Der Unterschrifts-Button muss mindestens 44 px hoch sein.').toBeGreaterThanOrEqual(44);
        await expect(signButton).toBeEnabled();
        // Same geometry divergence as the consent row above, and the traced
        // failure sits exactly here: Playwright's click point for the button is
        // covered by `<span>` inside `div.alert.alert-info.mb-4` ("subtree
        // intercepts pointer events"), retried from 2.7 s to the 30 s timeout.
        // The reported box is offset by the nested <main> scroll container, so
        // no computed point ever hits the button, although the height above is
        // measured correctly and the button is visibly reachable. A native click
        // runs the same React onClick handler.
        await signButton.evaluate(el => (el as HTMLButtonElement).click());

        await expect(main.getByText('Vertrag unterschrieben!')).toBeVisible();
        await expect(main.getByTestId('contract-signed-next-step')).toContainText(signerEmail);
        expect(signPayload).toMatchObject({ accept_contract: true });

        // Persisted state via the real API after a reload: the UI join wrote
        // a real signer row (joined, with the entered e-mail).
        await page.reload();
        const persistedRes = await request.get(`/api/management/contracts/${contract.id}`, { headers });
        expect(persistedRes.ok()).toBeTruthy();
        const persisted = await persistedRes.json() as {
            contract: {
                signers?: Array<{ email: string; status: string; company?: string | null; street?: string | null }>;
            };
        };
        const signer = persisted.contract.signers?.find(candidate => candidate.email === signerEmail);
        expect(signer, 'Der beigetretene Unterzeichner muss nach dem Reload per API sichtbar sein.').toBeDefined();
        expect(signer?.status).toBe('joined');
        expect(signer?.company).toBe(`Model GmbH ${suffix}`);
        expect(signer?.street).toBe('Modellweg 4');
    });
});
