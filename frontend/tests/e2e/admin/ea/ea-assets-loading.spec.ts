import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * N1 (#202): the first switch to „Nutzungseinlagen" briefly showed the empty
 * state although the API delivered assets. The panel mounts with SWR data
 * undefined, so `shown.length === 0` was true before the request resolved.
 *
 * No request is delayed or intercepted: a MutationObserver installed before
 * the tab switch records whether the empty-state copy ever entered the DOM
 * during the real navigation. Added nodes are inspected, so even a state
 * that is removed again in the same React commit sequence is caught. All
 * Playwright assertions stay scoped to <main> and the private panel (D-10)
 * and follow the viewport's markup (table from md, cards below).
 */
declare global {
    interface Window {
        __eaAssetsEmptyStateHits?: number;
        __eaAssetsEmptyStateObserver?: MutationObserver;
    }
}

const EMPTY_STATE_TEXT = 'keine Anlagen erfasst';

test.describe('EAR Nutzungseinlagen — kein leerer Zwischenzustand (#202)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function createPrivateAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
    ): Promise<void> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: '2026-01-15',
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: 30,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    test('zeigt beim ersten Tab-Wechsel erst den Ladezustand und dann die Güter',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);
            const stamp = Date.now();
            const names = [0, 1, 2].map((index) => `E2E-Ladezustand-${stamp}-${index}`);
            for (const name of names) await createPrivateAsset(page, headers, name);

            const main = page.getByRole('main');
            await new SidebarHelper(page).navigateTo('EA Rechnung');

            // Der Live-Weg: Einstellungen → Buchungen → Nutzungseinlagen.
            await page.getByRole('tab', {name: 'Einstellungen', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Unternehmensdaten', exact: true}))
                .toBeVisible({timeout: 30_000});
            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Buchungen', exact: true}))
                .toBeVisible({timeout: 30_000});

            // Observer vor dem Wechsel installieren: er sieht den echten
            // Zwischenzustand, ohne den SWR-Request zu manipulieren.
            await page.evaluate((needle) => {
                window.__eaAssetsEmptyStateHits = 0;
                const note = (text: string) => {
                    if (text.includes(needle)) {
                        window.__eaAssetsEmptyStateHits = (window.__eaAssetsEmptyStateHits ?? 0) + 1;
                    }
                };
                note(document.querySelector('main')?.textContent ?? '');
                const observer = new MutationObserver((records) => {
                    for (const record of records) {
                        if (record.type === 'characterData') {
                            note(record.target.textContent ?? '');
                            continue;
                        }
                        for (const node of record.addedNodes) {
                            if (node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE) {
                                note(node.textContent ?? '');
                            }
                        }
                    }
                });
                observer.observe(document.body, {childList: true, subtree: true, characterData: true});
                window.__eaAssetsEmptyStateObserver = observer;
            }, EMPTY_STATE_TEXT);

            await page.getByRole('tab', {name: 'Nutzungseinlagen', exact: true}).click();

            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            for (const name of names) {
                const asset = panel.locator('article:visible, tr:visible')
                    .filter({hasText: name}).first();
                await expect(asset).toBeVisible({timeout: 20_000});
            }
            await expect(panel.getByText(/keine Anlagen erfasst/)).toHaveCount(0);

            const hits = await page.evaluate(() => {
                window.__eaAssetsEmptyStateObserver?.disconnect();
                return window.__eaAssetsEmptyStateHits ?? 0;
            });
            expect(hits, 'Der Leerzustand wurde während des Tab-Wechsels gerendert').toBe(0);
        });
});
