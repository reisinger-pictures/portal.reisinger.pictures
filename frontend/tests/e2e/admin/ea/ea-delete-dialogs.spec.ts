import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #239 Befund 2 (#209/#218/#231): die verbliebenen destruktiven EA-Aktionen
 * brauchen je einen Abbruch- und einen Bestätigungsfall.
 *
 * Bereits abgedeckt und hier bewusst nicht dupliziert:
 * Anlagegruppe (`ea-asset-groups.spec.ts`), Reise (`ea-travel.spec.ts`),
 * Buchung (`ea-entry-edit.spec.ts`). Offen waren Anlagegut und Beleg.
 *
 * Beide Dialoge prüfen die Folge, nicht nur den Klick: Abbrechen lässt Datensatz
 * und API unverändert, Bestätigen entfernt ihn. Locators bleiben auf <main> und
 * die eigene Zeile gescoped (D-10); der globale Bestätigungsdialog liegt
 * außerhalb und wird über seinen Namen adressiert.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);

test.describe('EAR Löschdialoge — Anlagegut und Beleg (#239)', () => {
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

    async function openEa(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        return page.getByRole('main');
    }

    test('Anlagegut löschen fragt nach, Abbrechen behält es, Bestätigen entfernt es',
        {tag: ['@regression', '@feature:ea-delete-confirmations']}, async ({page}) => {
            const headers = await login(page);
            const name = `Löschgut-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    invoice_no: `R-${name}`,
                    supplier: 'Lieferant',
                    purchase_date: '2026-01-15',
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 100,
                    method: 'linear',
                },
            });
            expect(created.status(), await created.text()).toBe(201);
            const assetId = (await created.json() as {asset: {id: number}}).asset.id;

            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Anlagenverzeichnis', exact: true}).click();
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
            const row = panel.locator('article:visible, tr:visible').filter({hasText: name}).first();
            await expect(row).toBeVisible({timeout: 20_000});

            await row.getByRole('button', {name: 'Löschen'}).click();
            const dialog = page.getByRole('dialog', {name: 'Anlagegut löschen?'});
            await expect(dialog).toBeVisible();
            await expect(dialog).toContainText(name);

            await dialog.getByRole('button', {name: 'Abbrechen'}).click();
            await expect(dialog).toHaveCount(0);
            await expect(row).toBeVisible();
            const afterCancel = await page.request.get('/api/management/ea/assets', {headers});
            expect(afterCancel.ok()).toBe(true);
            const cancelBody = await afterCancel.json() as {assets: Array<{id: number}>};
            expect(cancelBody.assets.some((asset) => asset.id === assetId)).toBe(true);

            await row.getByRole('button', {name: 'Löschen'}).click();
            await expect(dialog).toBeVisible();
            await dialog.getByRole('button', {name: 'Löschen'}).click();
            await expect(dialog).toHaveCount(0);
            await expect(row).toHaveCount(0);
            await expect.poll(async () => {
                const response = await page.request.get('/api/management/ea/assets', {headers});
                const body = await response.json() as {assets: Array<{id: number}>};
                return body.assets.some((asset) => asset.id === assetId);
            }).toBe(false);
        });

    test('Beleg löschen fragt nach, Abbrechen behält ihn, Bestätigen entfernt ihn',
        {tag: ['@regression', '@feature:ea-delete-confirmations']}, async ({page}) => {
            const headers = await login(page);
            const receiptNo = `Löschbeleg-${Date.now()}`;
            const uploaded = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: {
                        name: `${receiptNo}.png`,
                        mimeType: 'image/png',
                        buffer: Buffer.concat([PNG, Buffer.from(`\nnonce-${receiptNo}`)]),
                    },
                    year: '2026',
                    month: '3',
                    receipt_no: receiptNo,
                },
            });
            expect([200, 201]).toContain(uploaded.status());
            const documentId = (await uploaded.json() as {document: {id: number}}).document.id;

            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Belege', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Belege', exact: true}))
                .toBeVisible({timeout: 30_000});
            // #264: the fixture lives in March; the year scope keeps it visible.
            await main.getByTestId('ea-documents-scope-switch').getByRole('checkbox').check();

            const row = main.getByTestId(`ea-document-row-${documentId}`);
            await expect(row).toBeVisible({timeout: 20_000});
            await row.getByRole('button', {name: 'Löschen'}).click();

            const dialog = page.getByRole('dialog', {name: 'Beleg löschen?'});
            await expect(dialog).toBeVisible();
            await expect(dialog).toContainText(receiptNo);
            await expect(dialog).toContainText('Das Löschen entfernt nur die Datei.');

            await dialog.getByRole('button', {name: 'Abbrechen'}).click();
            await expect(dialog).toHaveCount(0);
            await expect(row).toBeVisible();

            await row.getByRole('button', {name: 'Löschen'}).click();
            await expect(dialog).toBeVisible();
            await dialog.getByRole('button', {name: 'Beleg löschen'}).click();
            await expect(dialog).toHaveCount(0);
            await expect(row).toHaveCount(0);
            await expect.poll(async () => {
                const response = await page.request.get('/api/management/ea/documents?year=2026', {headers});
                const body = await response.json() as {documents: Array<{id: number}>};
                return body.documents.some((document) => document.id === documentId);
            }).toBe(false);
        });
});
