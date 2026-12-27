import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import {browserAuthHeaders, browserAuthHeadersFromRequest} from '../../helpers/BrowserAuthHeaders';
import { MailpitHelper } from '../../helpers/MailpitHelper';

test.describe('Digital Contracts Workflow', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };
    let uniqueSuffix = '';

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('super_admin');
        uniqueSuffix = Math.random().toString(36).substring(2, 10);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Super Admin creates, opens a contract via UI and sees join link', { tag: ['@feature:admin:contracts'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(testUser.email);

        // Navigate to Verträge
        await sidebar.navigateTo('Verträge');
        await expect(page).toHaveURL(/.*\/admin-contracts/);

        // Click "Neuer Vertrag" to open the standalone creation form (#531).
        await page.getByRole('main').getByRole('link', { name: 'Neuer Vertrag' }).click();
        await expect(page).toHaveURL(/\/admin-contracts\/new$/);

        // Since #508 the portal assigns the party roles itself; the free role
        // editor is gone from the management view.
        await expect(page.getByPlaceholder('z.B. Fotograf, Model, Agentur')).toHaveCount(0);

        // Fill the default item
        const itemTitleInput = page.locator('.form-control').filter({ hasText: 'Titel / Name' }).locator('input').first();
        await expect(itemTitleInput).toBeVisible({ timeout: 5000 });
        await itemTitleInput.fill(`Fotoshooting ${uniqueSuffix}`);

        // Fill in price
        const priceInput = page.locator('.form-control').filter({ hasText: 'Preis / Stück' }).locator('input').first();
        await priceInput.fill('250');

        // Fill in terms via Tiptap editor
        const editor = page.locator('.ProseMirror').first();
        await expect(editor).toBeVisible({ timeout: 5000 });
        await editor.click();
        await editor.fill(`Testvertragsinhalt ${uniqueSuffix}`);

        // Save the contract
        await page.getByRole('button', { name: 'Vertrag erstellen' }).click();
        await expect(page.locator('.toast')).toContainText('Vertrag wurde erstellt', { timeout: 15000 });

        // Open the signing period
        await page.getByRole('button', { name: 'Vertrag jetzt unterzeichnen' }).click();

        // Confirm the modal dialog
        await page.getByRole('button', { name: 'Unterzeichnen', exact: true }).click();

        // Verify join link is displayed
        await expect(page.locator('input[readonly]')).toHaveValue(/\/contracts\/join\//, { timeout: 10000 });
    });

    test('Two clients join and sign a contract via API, then admin closes it', { tag: ['@feature:admin:contracts'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);

        await auth.login(testUser.email);

        // Create contract via API
        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model', 'Fotograf'],
                allow_multiple_roles_per_signer: true,
                terms_html: `<p>Testvertrag ${uniqueSuffix}</p>`,
                items: [
                    { type: 'item', description: 'Fotoshooting', qty: 1, price: 20000, notes: '' },
                ],
                discounts: [],
            },
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(createRes.ok()).toBeTruthy();
        const contractData = await createRes.json();
        const contractId = contractData.contract?.id;
        expect(contractId).toBeDefined();
        helper.trackContract(contractId);

        // Open the contract
        const openRes = await request.post(`/api/management/contracts/${contractId}/open`, {
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(openRes.ok()).toBeTruthy();
        const openData = await openRes.json();
        const joinLink = openData.join_link;
        expect(joinLink).toBeDefined();

        // Extract join token from link
        const joinToken = joinLink.split('/contracts/join/')[1];
        expect(joinToken).toBeDefined();

        // Both clients join before anyone signs: since #509 the photographer's
        // publish signature already counts, so the last signature closes the
        // contract automatically and no further party could join afterwards.
        const email1 = `anna-${uniqueSuffix}@example.com`;
        const email2 = `ben-${uniqueSuffix}@example.com`;
        const join1Res = await request.post(`/api/contracts/join/${joinToken}`, {
            data: {
                name: 'Anna Model',
                email: email1,
                roles: ['Model'],
            },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(join1Res.ok()).toBeTruthy();
        const join1Data = await join1Res.json();
        expect(join1Data.success).toBe(true);
        expect(join1Data).not.toHaveProperty('personal_token');
        const mailpit = new MailpitHelper(request);
        const token1 = await mailpit.extractContractSignToken(email1);
        expect(token1).toBeDefined();

        const join2Res = await request.post(`/api/contracts/join/${joinToken}`, {
            data: {
                name: 'Ben Fotograf',
                email: email2,
                roles: ['Fotograf'],
            },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(join2Res.ok()).toBeTruthy();
        const join2Data = await join2Res.json();
        expect(join2Data.success).toBe(true);
        expect(join2Data).not.toHaveProperty('personal_token');
        const token2 = await mailpit.extractContractSignToken(email2);
        expect(token2).toBeDefined();

        // CLIENT 1 signs; client 2 is still unsigned, so the contract stays open.
        const content1Res = await request.get(`/api/contracts/sign/${token1}`, {
            headers: { 'Accept': 'application/json' },
        });
        expect(content1Res.ok()).toBeTruthy();
        const content1Data = await content1Res.json();
        const contentVersion1 = content1Data.contract.content_version;

        const sign1Res = await request.post(`/api/contracts/sign/${token1}`, {
            data: { accept_contract: true, content_version: contentVersion1 },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(sign1Res.ok()).toBeTruthy();

        // CLIENT 2 signs last: the contract auto-closes (#509).
        const content2Res = await request.get(`/api/contracts/sign/${token2}`, {
            headers: { 'Accept': 'application/json' },
        });
        expect(content2Res.ok()).toBeTruthy();
        const content2Data = await content2Res.json();
        const contentVersion2 = content2Data.contract.content_version;

        const sign2Res = await request.post(`/api/contracts/sign/${token2}`, {
            data: { accept_contract: true, content_version: contentVersion2 },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(sign2Res.ok()).toBeTruthy();

        // ADMIN: closing an already auto-closed contract stays idempotent.
        const closeRes = await request.post(`/api/management/contracts/${contractId}/close`, {
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(closeRes.ok()).toBeTruthy();
        const closeData = await closeRes.json();
        expect(closeData.success).toBe(true);
        expect(closeData.contract.status).toBe('closed');
    });

    test('signing view displays the authoritative total for percentage and fixed discounts', { tag: ['@regression', '@feature:contracts'] }, async ({ page, request }) => {
        const headers = {
            'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            'Accept': 'application/json',
        };

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Discount contract ${uniqueSuffix}</p>`,
                items: [
                    { type: 'item', description: 'Fotoshooting', qty: 1, price: 10000, notes: '' },
                ],
                discounts: [
                    { type: 'discount_percent', description: '10% Rabatt', qty: 1, price: 1000, notes: '' },
                    { type: 'discount_fixed', description: 'Bonus', qty: 1, price: 500, notes: '' },
                ],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const contractId = (await createRes.json()).contract.id as string;
        helper.trackContract(contractId);

        const openRes = await request.post(`/api/management/contracts/${contractId}/open`, { headers });
        expect(openRes.ok()).toBeTruthy();
        const joinToken = ((await openRes.json()).join_link as string).split('/contracts/join/')[1];
        expect(joinToken).toBeTruthy();

        const signerEmail = `discount-${uniqueSuffix}@example.com`;
        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: {
                name: 'Discount Signer',
                email: signerEmail,
                roles: ['Model'],
            },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(joinRes.ok()).toBeTruthy();
        expect((await joinRes.json()).success).toBe(true);
        const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
        expect(personalToken).toBeTruthy();

        const contentRes = await request.get(`/api/contracts/sign/${personalToken}`, {
            headers: { 'Accept': 'application/json' },
        });
        expect(contentRes.ok()).toBeTruthy();
        const contentData = await contentRes.json();
        expect(contentData.contract.discounts[0].price).toBe(1000);
        expect(contentData.contract.total).toBe(8500);

        await page.goto(`/contracts/sign/${personalToken}`);
        const main = page.getByRole('main');
        const shootingRow = main.getByRole('row').filter({ hasText: 'Fotoshooting' });
        await expect(shootingRow.getByRole('cell').nth(2)).toHaveText('100,00 €', { timeout: 10000 });
        await expect(shootingRow.getByRole('cell').nth(3)).toHaveText('100,00 €', { timeout: 10000 });
        // Percent discounts use the one percent formatter (comma, two decimals).
        // Playwright normalises the U+00A0 of `formatPercent` to a plain space.
        await expect(main.getByText('10,00 %', { exact: true })).toBeVisible();
        await expect(main.getByText('5,00 €', { exact: true })).toBeVisible();
        await expect(main.getByText('85,00 €', { exact: true })).toBeVisible();

        await main.getByRole('checkbox', { name: /Ich habe den oben angezeigten Vertrag/ }).check();
        await main.getByRole('button', { name: 'Zahlungspflichtig abschließen' }).click();
        await expect(main.getByRole('heading', { name: 'Vertrag unterschrieben!' })).toBeVisible({ timeout: 10000 });
    });

    test('CR-FE-016: changing a contract token clears identity, consent and signed state', { tag: ['@regression', '@feature:contracts'] }, async ({ page, request }) => {
        const headers = {
            'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            'Accept': 'application/json',
        };
        const joinTokens: string[] = [];

        for (const label of ['First', 'Second']) {
            const createRes = await request.post('/api/management/contracts', {
                data: {
                    available_roles: ['Model', 'Fotograf'],
                    allow_multiple_roles_per_signer: false,
                    terms_html: `<p>${label} token contract ${uniqueSuffix}</p>`,
                    items: [],
                    discounts: [],
                },
                headers,
            });
            expect(createRes.ok()).toBeTruthy();
            const createData = await createRes.json();
            const contractId = createData.contract.id;
            helper.trackContract(contractId);

            const openRes = await request.post(`/api/management/contracts/${contractId}/open`, { headers });
            expect(openRes.ok()).toBeTruthy();
            const openData = await openRes.json();
            joinTokens.push(openData.join_link.split('/contracts/join/')[1]);
        }

        const firstEmail = `first-${uniqueSuffix}@example.com`;
        const secondEmail = `second-${uniqueSuffix}@example.com`;
        const firstJoinRes = await request.post(`/api/contracts/join/${joinTokens[0]}`, {
            data: { name: 'First Signer', email: firstEmail, roles: ['Model'] },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(firstJoinRes.ok()).toBeTruthy();
        const firstJoinData = await firstJoinRes.json();
        expect(firstJoinData.success).toBe(true);
        expect(firstJoinData).not.toHaveProperty('personal_token');

        const secondJoinRes = await request.post(`/api/contracts/join/${joinTokens[1]}`, {
            data: { name: 'Second Signer', email: secondEmail, roles: ['Fotograf'] },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(secondJoinRes.ok()).toBeTruthy();
        const secondJoinData = await secondJoinRes.json();
        expect(secondJoinData.success).toBe(true);
        expect(secondJoinData).not.toHaveProperty('personal_token');
        const mailpit = new MailpitHelper(request);
        const firstPersonalToken = await mailpit.extractContractSignToken(firstEmail);
        const secondPersonalToken = await mailpit.extractContractSignToken(secondEmail);
        expect(firstPersonalToken).toBeTruthy();
        expect(secondPersonalToken).toBeTruthy();

        await page.goto(`/contracts/join/${joinTokens[0]}`);
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Vertrag beitreten' })).toBeVisible({ timeout: 10000 });
        await main.getByPlaceholder('z.B. Maria Muster').fill('Old Identity');
        await main.getByPlaceholder('maria@beispiel.de').fill(`old-${uniqueSuffix}@example.com`);
        // No role selection exists anymore (#508).
        await expect(main.getByRole('button', { name: 'Model' })).toHaveCount(0);
        await main.getByRole('checkbox').check();

        // Keep one mounted React Router instance so the next transition exercises
        // token-scoped component state rather than a full-page reload.
        await page.evaluate((path) => {
            window.history.pushState(window.history.state, '', path);
            window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
        }, `/contracts/join/${joinTokens[1]}`);

        await expect(page).toHaveURL(new RegExp(`/contracts/join/${joinTokens[1]}$`));
        await expect(main.getByPlaceholder('z.B. Maria Muster')).toHaveValue('');
        await expect(main.getByPlaceholder('maria@beispiel.de')).toHaveValue('');
        await expect(main.getByRole('checkbox')).not.toBeChecked();
        // Identity and consent must reset for the new token; the submit stays
        // available and native `required` guards the empty fields.
        await expect(main.getByRole('button', { name: 'Link per E-Mail anfordern' })).toBeEnabled();

        await page.goto(`/contracts/sign/${firstPersonalToken}`);
        await expect(main.getByRole('heading', { name: 'Vertrag', exact: true })).toBeVisible({ timeout: 10000 });
        await expect(main.getByText(`First token contract ${uniqueSuffix}`)).toBeVisible();
        await main.getByRole('checkbox', { name: /Ich habe den oben angezeigten Vertrag/ }).check();
        await main.getByRole('button', { name: 'Verbindlich unterschreiben' }).click();
        await expect(main.getByRole('heading', { name: 'Vertrag unterschrieben!' })).toBeVisible({ timeout: 10000 });

        await page.evaluate((path) => {
            window.history.pushState(window.history.state, '', path);
            window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }));
        }, `/contracts/sign/${secondPersonalToken}`);

        await expect(page).toHaveURL(new RegExp(`/contracts/sign/${secondPersonalToken}$`));
        await expect(main.getByTestId('contract-signer-info').getByText('Second Signer')).toBeVisible({ timeout: 10000 });
        await expect(main.getByTestId('contract-parties').getByText('Second Signer')).toBeVisible();
        await expect(main.getByText(`Second token contract ${uniqueSuffix}`)).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Vertrag unterschrieben!' })).toHaveCount(0);
        await expect(main.getByRole('checkbox', { name: /Ich habe den oben angezeigten Vertrag/ })).not.toBeChecked();
        await expect(main.getByRole('button', { name: 'Verbindlich unterschreiben' })).toBeDisabled();
    });

    test('Admin edits active contract, signer is blocked from signing stale version', { tag: ['@feature:admin:contracts'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        // Create contract via API
        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Version 1 - ${uniqueSuffix}</p>`,
                items: [],
                discounts: [],
            },
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(createRes.ok()).toBeTruthy();
        const contractData = await createRes.json();
        const contractId = contractData.contract?.id;
        expect(contractId).toBeDefined();
        helper.trackContract(contractId);

        // Open the contract (start signing period)
        const openRes = await request.post(`/api/management/contracts/${contractId}/open`, {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(openRes.ok()).toBeTruthy();
        const openData = await openRes.json();
        const joinLink = openData.join_link;
        expect(joinLink).toBeDefined();
        const joinToken = joinLink.split('/contracts/join/')[1];

        // Client joins
        const signerEmail = `test-${uniqueSuffix}@example.com`;
        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Test User', email: signerEmail, roles: ['Model'] },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(joinRes.ok()).toBeTruthy();
        const joinData = await joinRes.json();
        expect(joinData.success).toBe(true);
        expect(joinData).not.toHaveProperty('personal_token');
        const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
        expect(personalToken).toBeTruthy();

        // Client opens sign page
        await page.goto(`/contracts/sign/${personalToken}`);
        await expect(page.locator('h1').filter({ hasText: 'Vertrag' })).toBeVisible({ timeout: 10000 });
        await expect(page.locator('.editor-content')).toContainText(`Version 1 - ${uniqueSuffix}`, { timeout: 10000 });

        // Admin edits the contract while signer has it open (increments content_version)
        const editRes = await request.put(`/api/management/contracts/${contractId}`, {
            data: { terms_html: `<p>Version 2 - ${uniqueSuffix}</p>` },
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(editRes.ok()).toBeTruthy();

        // Wait for heartbeat (5s interval) to detect staleness
        await expect(page.locator('.alert.alert-warning')).toBeVisible({ timeout: 15000 });
        await expect(page.locator('.alert.alert-warning')).toContainText('Vertrag wurde geändert');

        // Verify sign button is disabled while stale
        await expect(page.getByRole('button', { name: 'Verbindlich unterschreiben' })).toBeDisabled();

        // Reload the page to get updated content
        await page.goto(`/contracts/sign/${personalToken}`);
        await expect(page.locator('.editor-content')).toContainText(`Version 2 - ${uniqueSuffix}`, { timeout: 10000 });

        // Stale warning should be gone after reload
        await expect(page.locator('.alert.alert-warning')).toBeHidden({ timeout: 5000 });

        // Sign with the new version works
        await page.getByRole('main').getByRole('checkbox', { name: /Ich habe den oben angezeigten Vertrag/ }).check();
        await page.getByRole('button', { name: 'Verbindlich unterschreiben' }).click();
        await expect(page.locator('h2').filter({ hasText: 'Vertrag unterschrieben!' })).toBeVisible({ timeout: 10000 });
    });

    test('Admin creates template, client joins and signs, instance is auto-closed', { tag: ['@feature:admin:contracts'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        const createRes = await request.post('/api/management/contracts', {
            data: {
                type: 'template',
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Template ${uniqueSuffix}</p>`,
                items: [{ type: 'item', description: 'Fotoshooting', qty: 1, price: 15000, notes: '' }],
                discounts: [],
                expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
            },
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(createRes.ok()).toBeTruthy();
        const templateData = await createRes.json();
        const templateId = templateData.contract?.id;
        expect(templateId).toBeDefined();
        helper.trackContract(templateId);

        const openRes = await request.post(`/api/management/contracts/${templateId}/open`, {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(openRes.ok()).toBeTruthy();
        const openData = await openRes.json();
        const joinLink = openData.join_link;
        const joinToken = joinLink.split('/contracts/join/')[1];

        const signerEmail = `tpl-${uniqueSuffix}@example.com`;
        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Template Signer', email: signerEmail, roles: ['Model'] },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(joinRes.ok()).toBeTruthy();
        const joinData = await joinRes.json();
        expect(joinData.success).toBe(true);
        expect(joinData).not.toHaveProperty('personal_token');
        const personalToken = await new MailpitHelper(request).extractContractSignToken(signerEmail);
        expect(personalToken).toBeTruthy();

        const contentRes = await request.get(`/api/contracts/sign/${personalToken}`, {
            headers: { 'Accept': 'application/json' },
        });
        expect(contentRes.ok()).toBeTruthy();
        const contentData = await contentRes.json();
        const contentVersion = contentData.contract.content_version;

        const signRes = await request.post(`/api/contracts/sign/${personalToken}`, {
            data: { accept_contract: true, content_version: contentVersion },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(signRes.ok()).toBeTruthy();

        const instancesRes = await request.get(`/api/management/contracts/${templateId}/instances`, {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(instancesRes.ok()).toBeTruthy();
        const instances = await instancesRes.json();
        expect(instances.length).toBe(1);
        expect(instances[0].status).toBe('closed');
        expect(instances[0].template_id).toBe(templateId);
    });

    test('Template with expired link returns 410', { tag: ['@feature:admin:contracts'] }, async ({ request, page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        const createRes = await request.post('/api/management/contracts', {
            data: {
                type: 'template',
                available_roles: ['Model'],
                terms_html: `<p>Expired Template ${uniqueSuffix}</p>`,
                items: [],
                discounts: [],
                expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
            },
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(createRes.ok()).toBeTruthy();
        const templateData = await createRes.json();
        const templateId = templateData.contract?.id;
        helper.trackContract(templateId);

        const openRes = await request.post(`/api/management/contracts/${templateId}/open`, {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(openRes.ok()).toBeTruthy();
        const openData = await openRes.json();
        const joinToken = openData.join_link.split('/contracts/join/')[1];

        await request.put(`/api/management/contracts/${templateId}`, {
            data: { expires_at: '2000-01-01T00:00:00.000Z' },
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });

        const expiredCheck = await request.get(`/api/contracts/join/${joinToken}`, {
            headers: { 'Accept': 'application/json' },
        });
        expect(expiredCheck.status()).toBe(410);
    });

    test('WysiwygEditor survives a hard page reload without crashing', { tag: ['@regression', '@feature:admin:contracts'] }, async ({ page }) => {
        // Regression for "Cannot read properties of null (reading 'cached')":
        // the Tiptap editor was created during render and destroyed/recreated by
        // React 19 StrictMode + the React Compiler, leaving a nulled schema when
        // getHTML() ran on a hard reload. The editor now defers creation to a
        // post-mount effect (immediatelyRender: false) and guards destroyed instances.
        const pageErrors: string[] = [];
        page.on('pageerror', (err) => pageErrors.push(err.message));

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(testUser.email);

        // Navigate to Verträge, then open the standalone creation form (#531).
        await sidebar.navigateTo('Verträge');
        await expect(page).toHaveURL(/.*\/admin-contracts/);
        await page.getByRole('main').getByRole('link', { name: 'Neuer Vertrag' }).click();
        await expect(page).toHaveURL(/\/admin-contracts\/new$/);

        // The editor must mount and its content area become visible.
        const editor = page.locator('.ProseMirror').first();
        await expect(editor).toBeVisible({ timeout: 10000 });

        // Hard reload — this is exactly what triggered the null-schema crash.
        await page.reload();

        await expect(page).toHaveURL(/\/admin-contracts\/new$/);
        await expect(editor).toBeVisible({ timeout: 10000 });

        expect(pageErrors, `Uncaught page errors after reload: ${pageErrors.join(' | ')}`).toHaveLength(0);
    });

    test('Multiple clients signing same template creates multiple instances', { tag: ['@feature:admin:contracts'] }, async ({ request, page }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        const createRes = await request.post('/api/management/contracts', {
            data: {
                type: 'template',
                available_roles: ['Model', 'Fotograf'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Multi Template ${uniqueSuffix}</p>`,
                items: [],
                discounts: [],
                expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
            },
            headers: {
                'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
                'Accept': 'application/json',
            },
        });
        expect(createRes.ok()).toBeTruthy();
        const templateId = (await createRes.json()).contract.id;
        helper.trackContract(templateId);

        const openRes = await request.post(`/api/management/contracts/${templateId}/open`, {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(openRes.ok()).toBeTruthy();
        const joinToken = (await openRes.json()).join_link.split('/contracts/join/')[1];

        const email1 = `alice-${uniqueSuffix}@example.com`;
        const email2 = `bob-${uniqueSuffix}@example.com`;
        const join1Res = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Alice', email: email1, roles: ['Model'] },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(join1Res.ok()).toBeTruthy();
        expect((await join1Res.json()).success).toBe(true);
        const mailpit = new MailpitHelper(request);
        const token1 = await mailpit.extractContractSignToken(email1);

        const join2Res = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Bob', email: email2, roles: ['Fotograf'] },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(join2Res.ok()).toBeTruthy();
        expect((await join2Res.json()).success).toBe(true);
        const token2 = await mailpit.extractContractSignToken(email2);

        for (const token of [token1, token2]) {
            const contentRes = await request.get(`/api/contracts/sign/${token}`, {
                headers: { 'Accept': 'application/json' },
            });
            const contentVersion = (await contentRes.json()).contract.content_version;
            const signRes = await request.post(`/api/contracts/sign/${token}`, {
                data: { accept_contract: true, content_version: contentVersion },
                headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
            });
            expect(signRes.ok()).toBeTruthy();
        }

        const instancesRes = await request.get(`/api/management/contracts/${templateId}/instances`, {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' },
        });
        expect(instancesRes.ok()).toBeTruthy();
        const instances = await instancesRes.json();
        expect(instances.length).toBe(2);
        instances.forEach((inst: { status: string }) => {
            expect(inst.status).toBe('closed');
        });
    });
});
