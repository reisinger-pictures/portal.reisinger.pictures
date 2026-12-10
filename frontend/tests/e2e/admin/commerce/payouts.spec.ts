import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

const sampleImage = readFileSync(path.resolve(process.cwd(), '../backend/tests/Fixtures/sample.jpg'));

type AdminStatement = {
    user_id?: string | number;
    sequence_number: string;
    month: number;
    year: number;
    pool_earnings_cents: number;
    delta_surcharge_earnings_cents: number;
    total_payable_cents: number;
    status: string;
};

/** Same Berlin rendering the UI applies through formatMoney (de-DE, NBSP before €). */
function formatEuroCents(cents: number): string {
    return new Intl.NumberFormat('de-DE', {
        style: 'currency',
        currency: 'EUR',
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
    }).format(cents / 100);
}

/**
 * PJ-13 renders each statement twice: as a table row from md up and as a card
 * below md. The suite runs in both Playwright projects, so the entry is the
 * visible one of the two.
 */
function statementEntry(page: Page, sequenceNumber: string) {
    return page.getByRole('main')
        .locator('tr:visible, [data-testid="payout-statements-cards"] > div:visible, [data-testid="my-payouts-cards"] > div:visible')
        .filter({ hasText: sequenceNumber });
}

function apiHeaders(cookie: string): Record<string, string> {
    return {
        Accept: 'application/json',
        Cookie: cookie,
        ...browserAuthHeaders(cookie),
        Referer: 'http://localhost:4321/',
    };
}

test.describe('Payout System UI Workflow', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '', id: '' };
    let photogUser = { email: '', password: '', id: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        photogUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    /**
     * A statement only exists after a real flatrate download: the pool
     * calculation attributes shares from DownloadLog rows, so the fixture is a
     * client download of the photographer's photo (original tier), not a
     * database shortcut. Amounts are read back from the API afterwards instead
     * of being hardcoded, because parallel specs may add shares to the same
     * monthly pool.
     */
    async function seedPhotographerDownload(request: APIRequestContext): Promise<void> {
        const suffix = Math.random().toString(36).substring(2, 10);
        const clientUser = await helper.createIsolatedUser('client');
        const adminToken = helper.getAdminToken();

        const flatrateResponse = await request.put(`/api/management/users/${clientUser.id}`, {
            data: {
                gallery_ids: [],
                gallery_group_ids: [],
                can_edit_metadata: false,
                flatrate_level: 'original',
            },
            headers: { 'Cookie': adminToken, ...browserAuthHeaders(adminToken), 'Accept': 'application/json' },
        });
        const flatrateBody = await flatrateResponse.text();
        expect(flatrateResponse.ok(), flatrateBody).toBeTruthy();

        const photographerCookie = await helper.loginAs(photogUser.email, photogUser.password);
        const galleryResponse = await request.post('/api/management/galleries', {
            headers: apiHeaders(photographerCookie),
            data: {
                name: `E2E Payouts ${suffix}`,
                slug: `e2e-payouts-${suffix}`,
                type: 'delivery',
                is_public: false,
            },
        });
        const galleryBody = await galleryResponse.json() as { gallery?: { id?: string } };
        expect(galleryResponse.ok(), JSON.stringify(galleryBody)).toBeTruthy();
        if (!galleryBody.gallery?.id) throw new Error('Payout gallery was created without an id');
        helper.trackGallery(galleryBody.gallery.id);

        const syncResponse = await request.post(`/api/management/galleries/${galleryBody.gallery.id}/sync-access`, {
            data: { user_id: clientUser.id, action: 'attach' },
            headers: { 'Cookie': adminToken, ...browserAuthHeaders(adminToken), 'Accept': 'application/json' },
        });
        const syncBody = await syncResponse.text();
        expect(syncResponse.ok(), syncBody).toBeTruthy();

        const uploadResponse = await request.post('/api/management/upload', {
            headers: {
                Accept: 'application/json',
                Cookie: photographerCookie,
                ...browserAuthHeaders(photographerCookie),
                Referer: 'http://localhost:4321/',
            },
            multipart: {
                gallery_id: galleryBody.gallery.id,
                lr_uuid: `payouts-${suffix}`,
                file: { name: 'sample.jpg', mimeType: 'image/jpeg', buffer: sampleImage },
            },
        });
        const uploadBody = await uploadResponse.json() as { photo_id?: string };
        expect(uploadResponse.ok(), JSON.stringify(uploadBody)).toBeTruthy();
        if (!uploadBody.photo_id) throw new Error('Payout photo upload returned no photo id');

        const clientCookie = await helper.loginAs(clientUser.email, clientUser.password);
        const downloadResponse = await request.get(`/api/photos/${uploadBody.photo_id}/download?tier=original`, {
            headers: { Cookie: clientCookie, ...browserAuthHeaders(clientCookie) },
        });
        expect(downloadResponse.ok(), `Flatrate download failed with status ${downloadResponse.status()}`).toBeTruthy();
    }

    async function fetchPhotographerStatement(
        request: APIRequestContext,
        cookie: string,
    ): Promise<AdminStatement | undefined> {
        const response = await request.get('/api/management/payouts', { headers: apiHeaders(cookie) });
        if (!response.ok()) return undefined;
        const body = await response.json() as { statements?: AdminStatement[] };
        const now = new Date();
        return body.statements?.find((statement) =>
            String(statement.user_id) === String(photogUser.id)
            && statement.month === now.getMonth() + 1
            && statement.year === now.getFullYear());
    }

    test('calculates a German pool, photographer sees the breakdown, approve and pay complete the cycle', { tag: ['@feature:admin:payouts'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const main = page.getByRole('main');

        await seedPhotographerDownload(request);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('Payouts & Abrechnung');
        await expect(main.getByRole('heading', { name: 'Abrechnungen (Payouts)' })).toBeVisible();

        await main.getByPlaceholder('z.B. 2.500,00').fill('9.876,54');
        await main.getByRole('button', { name: 'Berechnen' }).click();

        const calcDialog = page.getByRole('dialog', { name: 'Abrechnungslauf starten?' });
        await expect(calcDialog).toBeVisible();
        await expect(calcDialog).toContainText('9.876,54 €');
        await calcDialog.getByRole('button', { name: 'Berechnen' }).click();

        await expect(page.locator('[aria-live="polite"]').getByText('Abrechnung erfolgreich durchgeführt!')).toBeVisible();
        await expect(main.getByText('9.876,54 €').first()).toBeVisible();

        const adminCookie = await helper.loginAs(superAdmin.email, superAdmin.password);
        await expect.poll(
            async () => (await fetchPhotographerStatement(request, adminCookie))?.status,
            { timeout: 15000 },
        ).toBe('pending');
        const statement = await fetchPhotographerStatement(request, adminCookie);
        if (!statement) throw new Error('No statement was created for the seeded photographer download');

        const row = statementEntry(page, statement.sequence_number);
        await expect(row).toBeVisible();
        await expect(row).toContainText(formatEuroCents(statement.total_payable_cents));

        await row.getByRole('button', { name: 'Freigeben' }).click();
        await expect(row.getByText('Freigegeben')).toBeVisible();
        await expect.poll(
            async () => (await fetchPhotographerStatement(request, adminCookie))?.status,
            { timeout: 15000 },
        ).toBe('approved');

        await row.getByRole('button', { name: 'Als Bezahlt markieren' }).click();
        const payDialog = page.getByRole('dialog', { name: 'Als bezahlt markieren?' });
        await expect(payDialog).toBeVisible();
        await expect(payDialog).toContainText(statement.sequence_number);
        await expect(payDialog).toContainText(formatEuroCents(statement.total_payable_cents));
        await payDialog.getByRole('button', { name: 'Als bezahlt markieren' }).click();

        await expect(row.getByText('Ausbezahlt')).toBeVisible();
        await expect.poll(
            async () => (await fetchPhotographerStatement(request, adminCookie))?.status,
            { timeout: 15000 },
        ).toBe('paid');

        await auth.logout();
        await auth.login(photogUser.email, photogUser.password);
        await sidebar.navigateTo('Meine Abrechnungen');
        await expect(main.getByRole('heading', { name: 'Meine Abrechnungen' })).toBeVisible();

        const photographerRow = statementEntry(page, statement.sequence_number);
        await expect(photographerRow).toBeVisible();
        await expect(photographerRow).toContainText('Pool:');
        await expect(photographerRow).toContainText(formatEuroCents(statement.pool_earnings_cents));
        await expect(photographerRow).toContainText('Delta (Aufpreis):');
        await expect(photographerRow).toContainText(formatEuroCents(statement.delta_surcharge_earnings_cents));
        await expect(photographerRow).toContainText(formatEuroCents(statement.total_payable_cents));
        await expect(photographerRow).toContainText('Ausbezahlt');
    });

    /**
     * PJ-13: on a phone the five-column statement tables become cards, so the
     * total and the status are readable without horizontal scrolling. The
     * viewport comes from `test.use()`; the desktop project skips this spec
     * because the same widths would be measured twice.
     */
    test.describe('Mobile payout cards', () => {
        test.use({viewport: {width: 390, height: 844}});

        test('shows statements as cards and keeps the columns on desktop', { tag: ['@feature:admin:payouts', '@mobile'] }, async ({ page, request }) => {
            test.skip(
                test.info().project.name !== 'Mobile Chrome',
                'Viewport is pinned to 390×844; the desktop run has the table instead.',
            );

            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);
            const main = page.getByRole('main');

            await seedPhotographerDownload(request);
            await auth.login(superAdmin.email, superAdmin.password);
            await sidebar.navigateTo('Payouts & Abrechnung');
            await expect(main.getByRole('heading', { name: 'Abrechnungen (Payouts)' })).toBeVisible();

            await main.getByPlaceholder('z.B. 2.500,00').fill('1.000,00');
            await main.getByRole('button', { name: 'Berechnen' }).click();
            await page.getByRole('dialog', { name: 'Abrechnungslauf starten?' })
                .getByRole('button', { name: 'Berechnen' }).click();
            await expect(page.locator('[aria-live="polite"]').getByText('Abrechnung erfolgreich durchgeführt!')).toBeVisible();

            const adminCookie = await helper.loginAs(superAdmin.email, superAdmin.password);
            const statement = await fetchPhotographerStatement(request, adminCookie);
            if (!statement) throw new Error('No statement was created for the seeded photographer download');

            await expect(main.getByTestId('payout-statements-cards')).toBeVisible();
            await expect(main.getByTestId('payout-statements-table')).toBeHidden();

            const card = main.getByTestId('payout-statements-cards').locator('> div')
                .filter({ hasText: statement.sequence_number });
            await expect(card).toBeVisible();
            await expect(card).toContainText(formatEuroCents(statement.total_payable_cents));
            await expect(card).toContainText('Wartet auf Freigabe');
            // The money action is a full tap target, not a 24px `btn-xs`.
            const approve = card.getByRole('button', { name: 'Freigeben' });
            const approveBox = await approve.boundingBox();
            expect(approveBox?.height ?? 0).toBeGreaterThanOrEqual(44);

            // No horizontal overflow from the board/table layouts.
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
            expect(overflow).toBeLessThanOrEqual(1);

            await auth.logout();
            await auth.login(photogUser.email, photogUser.password);
            await sidebar.navigateTo('Meine Abrechnungen');
            await expect(main.getByRole('heading', { name: 'Meine Abrechnungen' })).toBeVisible();

            await expect(main.getByTestId('my-payouts-cards')).toBeVisible();
            await expect(main.getByTestId('my-payouts-table')).toBeHidden();
            const photographerCard = main.getByTestId('my-payouts-cards').locator('> div')
                .filter({ hasText: statement.sequence_number });
            await expect(photographerCard).toContainText(formatEuroCents(statement.total_payable_cents));
            await expect(photographerCard).toContainText('Pool:');
        });
    });

    test('Payout calculation with an invalid amount is rejected', { tag: ['@feature:admin:payouts'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const main = page.getByRole('main');

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('Payouts & Abrechnung');
        await expect(main.getByRole('heading', { name: 'Abrechnungen (Payouts)' })).toBeVisible();

        await main.getByPlaceholder('z.B. 2.500,00').fill('-100');
        await main.getByRole('button', { name: 'Berechnen' }).click();

        await expect(page.locator('[aria-live="polite"]').getByText('Bitte einen Betrag in Euro angeben, z. B. 1.234,56.')).toBeVisible();
        await expect(page.getByRole('dialog', { name: 'Abrechnungslauf starten?' })).toHaveCount(0);
    });
});
