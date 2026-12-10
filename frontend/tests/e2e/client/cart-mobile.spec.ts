import {test, expect, type APIRequestContext, type Page} from '@playwright/test';
import {AuthHelper} from '../helpers/AuthHelper';
import {E2ESessionHelper} from '../helpers/E2ESessionHelper';
import {FormHelper} from '../helpers/FormHelper';
import {GalleryHelper} from '../helpers/GalleryHelper';
import {ModalHelper} from '../helpers/ModalHelper';
import {PRICING_STRATEGY_SETTINGS_LOCK, withGlobalSettingsLock} from '../helpers/GlobalSettingsLock';
import {SidebarHelper} from '../helpers/SidebarHelper';
import {UploadHelper} from '../helpers/UploadHelper';
import {browserAuthHeaders} from '../helpers/BrowserAuthHeaders';

// KK-02/KK-03: on a phone viewport the cart total + submit stay visible in a
// sticky bar while the long checkout form scrolls, the submit names the
// amount, and the primary cart actions are at least 44px touch targets.
// The cart is filled through the real quote-link flow (same fixture pattern
// as cart-persistence.spec.ts); the viewport comes from test.use() —
// page.setViewportSize() is forbidden by the E2E lint rules.
test.describe('Mobile cart sticky total and touch targets', () => {
    test.use({viewport: {width: 390, height: 844}});

    let helper: E2ESessionHelper;
    let testUser = {email: '', password: '', id: ''};
    let photographerUser = {email: '', password: '', id: ''};

    test.beforeEach(async ({request}) => {
        test.skip(
            test.info().project.name !== 'Mobile Chrome',
            'Viewport is pinned to 390×844; the Desktop run would duplicate the same measurement.',
        );
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('power_user');
        photographerUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    // KK-18 fixture: photographer creates a public delivery gallery with one
    // photo and a 1.500,00 € quote link, then logs out. Returns the token the
    // buyer injects into the cart (same pattern as cart-persistence.spec.ts).
    const arrangeQuoteToken = async (page: Page, request: APIRequestContext): Promise<string> => {
        const auth = new AuthHelper(page);
        const galleryHelper = new GalleryHelper(page, helper);
        const upload = new UploadHelper(page);

        await auth.login(photographerUser.email, photographerUser.password);
        const galleryName = `Cart Mobile ${Math.random().toString(36).substring(2, 10)}`;
        const galleryId = await galleryHelper.createAndOpenDeliveryGallery(
            galleryName,
            'Öffentlich (Für alle sichtbar)',
        );
        if (!galleryId) throw new Error('Gallery fixture was created without an id');
        await upload.uploadSampleImage();
        const gallerySlug = new URL(page.url()).pathname.split('/').filter(Boolean).pop();
        if (!gallerySlug) throw new Error('Gallery fixture has no slug');
        await auth.logout();

        const detailRes = await request.get(`/api/galleries/${gallerySlug}`, {
            headers: {Cookie: helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), Accept: 'application/json'},
        });
        expect(detailRes.ok(), await detailRes.text()).toBeTruthy();
        const detail = await detailRes.json() as {photos?: Array<{id?: string}>};
        const photoIds = (detail.photos ?? []).map(photo => photo.id).filter((id): id is string => Boolean(id));
        expect(photoIds.length).toBeGreaterThanOrEqual(1);

        const quoteRes = await request.post('/api/management/orders/quote-link', {
            data: {photo_ids: photoIds.slice(0, 1), custom_price: 150000},
            headers: {Cookie: helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), Accept: 'application/json', 'Content-Type': 'application/json'},
        });
        expect(quoteRes.ok(), await quoteRes.text()).toBeTruthy();
        const quoteData = await quoteRes.json() as {link?: string};
        const quoteToken = quoteData.link
            ? new URL(quoteData.link, 'http://localhost:4321').searchParams.get('quote_token')
            : null;
        if (!quoteToken) throw new Error('Quote link did not contain a token');
        return quoteToken;
    };

    const openCartWithToken = async (page: Page, quoteToken: string) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(testUser.email, testUser.password);
        await sidebar.navigateTo('Warenkorb');
        await page.evaluate((token) => {
            const url = new URL(window.location.href);
            url.searchParams.set('quote_token', token);
            window.history.pushState({}, '', url.toString());
            window.dispatchEvent(new PopStateEvent('popstate'));
        }, quoteToken);
        await expect(page.locator('.toast')).toContainText('Angebot aus Link wiederhergestellt.');
        return page.getByRole('main');
    };

    test('sticky bar shows the total and a 44px submit naming the amount (KK-02/KK-03)', {tag: ['@mobile', '@feature:client:cart', '@regression']}, async ({page, request}) => {
        test.setTimeout(120000);
        const quoteToken = await arrangeQuoteToken(page, request);

        // Same brand-default pricing lock as cart-persistence.spec.ts.
        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            const main = await openCartWithToken(page, quoteToken);
            await expect(main.getByTestId('cart-total')).toHaveText('1.500,00 €');

            // KK-02: the sticky bar is visible in the phone viewport from the
            // start (before any scrolling to the form submit at its end),
            // repeats the total, and replaces the in-form submit.
            const stickyBar = main.getByTestId('mobile-cart-sticky-bar');
            await expect(stickyBar).toBeVisible();
            await expect(main.getByTestId('mobile-cart-sticky-total')).toHaveText('1.500,00 €');
            await expect(main.getByTestId('checkout-submit')).toHaveCount(0);

            const stickySubmit = main.getByTestId('checkout-submit-sticky');
            await expect(stickySubmit).toHaveAccessibleName(/Zahlungspflichtig bestellen.*1\.500,00\s*€/);

            const barBox = await stickyBar.boundingBox();
            expect(barBox).not.toBeNull();
            expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(845);
            expect(barBox!.width).toBeGreaterThanOrEqual(390);

            // KK-03: sticky submit and the cart remove button are ≥44px.
            const submitBox = await stickySubmit.boundingBox();
            expect(submitBox).not.toBeNull();
            expect(submitBox!.height).toBeGreaterThanOrEqual(44);

            const removeBox = await main.getByRole('button', {name: 'Entfernen'}).first().boundingBox();
            expect(removeBox).not.toBeNull();
            expect(removeBox!.height).toBeGreaterThanOrEqual(44);
            expect(removeBox!.width).toBeGreaterThanOrEqual(44);
        });
    });

    // KK-18: the whole purchase on a phone — cart total + CTA in the viewport,
    // form filled, invoice payment tapped in the sticky bar, order visible
    // under /orders. Invoice (no hosted provider) keeps the flow completable
    // without a Mollie test account; the hosted redirect is covered by
    // quote-checkout.spec.ts on desktop.
    test('completes a mobile purchase and finds the order under /orders (KK-18)', {tag: ['@mobile', '@feature:client:cart']}, async ({page, request}) => {
        test.setTimeout(120000);
        const quoteToken = await arrangeQuoteToken(page, request);

        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            const main = await openCartWithToken(page, quoteToken);
            await expect(main.getByTestId('cart-total')).toHaveText('1.500,00 €');

            const form = new FormHelper(page, new ModalHelper(page));
            await form.fillCheckoutForm({
                name: 'Mobile Buyer',
                street: 'Handy Str 1',
                zip: '1010',
                city: 'Wien',
                acceptAgb: true,
                waiveWithdrawal: true,
            });

            await main.getByRole('radio', {name: 'Kauf auf Rechnung'}).check();

            const stickySubmit = main.getByTestId('checkout-submit-sticky');
            await expect(stickySubmit).toBeEnabled({timeout: 10000});
            const submitBox = await stickySubmit.boundingBox();
            expect(submitBox).not.toBeNull();
            expect(submitBox!.height).toBeGreaterThanOrEqual(44);
            // The CTA sits inside the 844px-high phone viewport without scrolling.
            expect(submitBox!.y + submitBox!.height).toBeLessThanOrEqual(844);

            await stickySubmit.click();

            await expect(page).toHaveURL(/\/orders/, {timeout: 20000});
            const ordersMain = page.getByRole('main');
            await expect(ordersMain.getByText(/Zahlung ausständig \(Kauf auf Rechnung\)/)).toBeVisible({timeout: 15000});
            await expect(ordersMain.getByText('1.500,00 €').first()).toBeVisible();
        });
    });
});
