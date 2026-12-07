import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { createOrgFixture } from '../helpers/AccessScopeFixture';
import { AuthHelper } from '../helpers/AuthHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';

/**
 * Wave 4: `/admin-orders?draft=` and `/orgs/<id>?collectiveInvoiceDraft=` must
 * open their existing domain views with the draft payload, not redirect to the
 * review page. `page.goto()` is the feature under test here — no in-app click
 * can produce a confirmation URL. Every assertion is scoped to <main>.
 *
 * This suite is memory-heavy on the development host; CI is its gate.
 */
const sampleImage = readFileSync(path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg'));

test.describe('MCP domain prefill', () => {
    let helper: E2ESessionHelper;
    // The shared helper teardown does not own `action_drafts`, so this suite
    // deletes the drafts it created itself.
    const createdDrafts: string[] = [];
    let cleanupCookie: string | null = null;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async ({ request }) => {
        while (createdDrafts.length > 0) {
            const id = createdDrafts.pop();
            if (id) await request.delete(`/api/management/action-drafts/${id}`, { headers: headers(cleanupCookie ?? '') });
        }
        if (helper) await helper.teardown();
    });

    const headers = (cookie: string) => ({
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Cookie: cookie,
        ...browserAuthHeaders(cookie),
        Referer: 'http://localhost:4321/',
    });

    async function createDraft(
        request: APIRequestContext,
        cookie: string,
        action: string,
        payload: Record<string, unknown>,
    ): Promise<string> {
        const response = await request.post('/api/management/action-drafts', {
            headers: headers(cookie),
            data: { action, payload, summary: `E2E Prefill ${action}` },
        });
        const body = await response.json() as { draft?: { id?: string } };
        expect(response.ok(), JSON.stringify(body)).toBeTruthy();
        if (!body.draft?.id) throw new Error(`Draft for ${action} has no id`);
        createdDrafts.push(body.draft.id);
        return body.draft.id;
    }

    test('?draft= opens the order view with the quote prefilled', { tag: ['@feature:mcp'] }, async ({ page, request }) => {
        test.setTimeout(120000);
        const suffix = Math.random().toString(36).substring(2, 9);
        // A super admin is always cross-brand; assigning a brand is rejected
        // with 422. The default host brand already scopes the draft API.
        const admin = await helper.createIsolatedUser('super_admin');
        const photographer = await helper.createIsolatedUser('photographer', { brand: 'rp' });
        const buyer = await helper.createIsolatedUser('power_user', { brand: 'rp' });
        const adminCookie = await helper.loginAs(admin.email, admin.password);
        cleanupCookie = adminCookie;
        const photographerCookie = await helper.loginAs(photographer.email, photographer.password, { brand: 'rp' });
        const buyerCookie = await helper.loginAs(buyer.email, buyer.password, { brand: 'rp' });

        // Public gallery: the buyer must be able to check out a quote for the
        // photo, so no access grant is needed for this setup fixture.
        const galleryResponse = await request.post('/api/management/galleries', {
            headers: headers(photographerCookie),
            data: {
                name: `Quote Prefill ${suffix}`,
                slug: `quote-prefill-${suffix}`,
                type: 'delivery',
                is_public: true,
                is_live: true,
                licensing_mode: 'volume_licensing',
            },
        });
        const galleryBody = await galleryResponse.json() as { gallery?: { id?: string } };
        expect(galleryResponse.ok(), JSON.stringify(galleryBody)).toBeTruthy();
        if (!galleryBody.gallery?.id) throw new Error('Gallery creation returned no id');
        helper.trackGallery(galleryBody.gallery.id);

        // No `Content-Type` here: Playwright sets the multipart boundary, and a
        // forced JSON header makes the server read an empty form.
        const upload = await request.post('/api/management/upload', {
            headers: {
                Accept: 'application/json',
                Cookie: photographerCookie,
                ...browserAuthHeaders(photographerCookie),
                Referer: 'http://localhost:4321/',
            },
            multipart: {
                gallery_id: galleryBody.gallery.id,
                lr_uuid: `quote-prefill-${suffix}`,
                file: { name: 'sample.jpg', mimeType: 'image/jpeg', buffer: sampleImage },
            },
        });
        const uploadBody = await upload.json() as { photo_id?: string };
        expect(upload.ok(), JSON.stringify(uploadBody)).toBeTruthy();
        if (!uploadBody.photo_id) throw new Error('Upload returned no photo id');

        const checkout = await request.post('/api/orders/checkout', {
            headers: { ...headers(buyerCookie), 'Idempotency-Key': `quote-prefill-${suffix}` },
            data: {
                items: [{ photoId: uploadBody.photo_id, isQuote: true }],
                billing_name: 'Quote Prefill',
                billing_street: 'Teststraße 1',
                billing_zip: '1010',
                billing_city: 'Wien',
                payment_method: 'invoice',
                withdrawal_waived: true,
            },
        });
        const checkoutBody = await checkout.json() as { order_id?: string };
        expect(checkout.ok(), JSON.stringify(checkoutBody)).toBeTruthy();
        if (!checkoutBody.order_id) throw new Error('Quote checkout returned no order id');

        const message = `Angebotstext ${suffix}`;
        const rightsText = `Nutzungsrechte ${suffix}`;
        const draftId = await createDraft(request, adminCookie, 'quote', {
            order_id: checkoutBody.order_id,
            subject: `Angebot ${suffix}`,
            body: message,
            custom_price_cents: 150000,
            rights_text: rightsText,
        });

        await new AuthHelper(page).login(admin.email, admin.password, { brand: 'rp' });
        await page.goto(`/admin-orders?draft=${draftId}`);

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Bestellungen & Anfragen' })).toBeVisible();
        const quoteDialog = main.getByRole('dialog', { name: 'Angebot kalkulieren & senden' });
        await expect(quoteDialog).toBeVisible();
        await expect(quoteDialog.getByTestId('quote-custom-price')).toHaveValue('1.500,00');
        await expect(quoteDialog.getByTestId('quote-message')).toHaveValue(message);
        await expect(quoteDialog.getByTestId('quote-rights')).toContainText(rightsText);
    });

    test('?collectiveInvoiceDraft= opens the org view with the draft text', { tag: ['@feature:mcp'] }, async ({ page, request }) => {
        test.setTimeout(120000);
        const suffix = Math.random().toString(36).substring(2, 9);
        // Brand-bound admin, see the first test: one brand for the draft, the
        // org fixture and the browser session.
        const admin = await helper.createIsolatedUser('admin', { brand: 'rp' });
        const adminCookie = await helper.loginAs(admin.email, admin.password, { brand: 'rp' });
        cleanupCookie = adminCookie;
        const org = await createOrgFixture(request, helper, `Invoice Prefill ${suffix}`);

        const subject = `Sammelrechnung ${suffix}`;
        const body = `Bitte Lieferscheine prüfen ${suffix}`;
        const draftId = await createDraft(request, adminCookie, 'collective_invoice', {
            org_id: org.id,
            subject,
            body,
        });

        await new AuthHelper(page).login(admin.email, admin.password, { brand: 'rp' });
        await page.goto(`/orgs/${org.id}?collectiveInvoiceDraft=${draftId}`);

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: org.name })).toBeVisible();
        const prefill = main.getByTestId('collective-invoice-prefill');
        await expect(prefill).toBeVisible();
        await expect(prefill).toContainText(subject);
        await expect(prefill).toContainText(body);
        await expect(page).toHaveURL(new RegExp(`collectiveInvoiceDraft=${draftId}`));
    });
});
