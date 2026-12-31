import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { extractCookieHeader } from './E2ECookieJar';
import { browserAuthHeaders, browserAuthHeadersFromRequest } from './BrowserAuthHeaders';

export interface OfferPdf {
    customerName: string;
    customerEmail: string;
    pdf: Buffer;
}

/**
 * A real offer PDF with the customer name/e-mail embedded in it.
 *
 * `POST /api/management/invoices/manual` renders the PDF in the backend, so
 * the offer extraction under test reads the same document a real import gets.
 * The login is the super admin's own API session: both endpoints require
 * `is_super_admin`.
 *
 * The invoice number and customer prefix stay parameters because the two
 * import entry points (drop and picker) remain separate tests with their own
 * document.
 */
export async function createOfferPdf(
    request: APIRequestContext,
    user: { email: string; password: string },
    options: { invoiceNumber: string; customerPrefix: string },
): Promise<OfferPdf> {
    const loginApi = await request.post('/api/test/login', {
        data: { email: user.email, password: user.password },
        headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
    });
    if (!loginApi.ok()) throw new Error(`Admin login failed: ${await loginApi.text()}`);
    const cookie = extractCookieHeader(loginApi);
    if (!cookie) throw new Error('Admin login response did not contain an auth cookie');

    const customerName = `${options.customerPrefix} Kunde ${Math.random().toString(36).substring(2, 8)}`;
    const customerEmail = `${options.customerPrefix.toLowerCase()}-kunde-${Math.random().toString(36).substring(2, 8)}@example.com`;

    // This is a positive import fixture; its offer must remain valid on future CI runs.
    const issueDate = new Date();
    const dueDate = new Date(issueDate);
    dueDate.setUTCDate(dueDate.getUTCDate() + 14);

    const pdfRes = await request.post('/api/management/invoices/manual', {
        data: {
            type: 'offer',
            invoice_number: options.invoiceNumber,
            date: issueDate.toISOString().slice(0, 10),
            due_date: dueDate.toISOString().slice(0, 10),
            customer_name: customerName,
            customer_email: customerEmail,
            items: [{ type: 'item', description: 'Fotografie', price: 250, qty: 1 }],
        },
        headers: { 'Accept': 'application/pdf', 'Cookie': cookie, ...browserAuthHeaders(cookie)},
    });
    expect(pdfRes.status()).toBe(200);

    return { customerName, customerEmail, pdf: await pdfRes.body() };
}

/**
 * The prefill oracle of the offer import: the opened project form carries the
 * customer name and e-mail extracted from the imported PDF. Returns the modal
 * so the caller can close it and assert the close.
 */
export async function expectOfferImportPrefill(
    page: Page,
    customer: { customerName: string; customerEmail: string },
): Promise<Locator> {
    const modal = page.locator('.modal-open');
    await expect(modal).toBeVisible({ timeout: 20000 });

    const nameInput = modal.locator('.form-control:has-text("Kundenname")').first().locator('input');
    const emailInput = modal.locator('.form-control:has-text("E-Mail")').first().locator('input');

    await expect(nameInput).toHaveValue(customer.customerName, { timeout: 10000 });
    await expect(emailInput).toHaveValue(customer.customerEmail, { timeout: 10000 });

    return modal;
}
