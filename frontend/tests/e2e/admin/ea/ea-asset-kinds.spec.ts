import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-128 (#151): Grund und Boden ist ein ausdrücklicher Sonderfall.
 *
 * Der Anlagegut-Dialog fragt die Wirtschaftsgutart ab; bei Grund und Boden
 * verschwinden Nutzungsdauer, AfA-Kategorie und AfA-Projektion, und der
 * gespeicherte Payload trägt weder Kennzahl noch Nutzungsdauer. #210 prüft
 * zusätzlich die AfA-Kategorie als Katalogauswahl. Alle Locators sind über
 * `<main>` gescoped (D-10).
 */
test.describe('EAR · Wirtschaftsgutarten (D-128)', {lock: ['ea-month-2026-12']}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Grund und Boden wird ohne Nutzungsdauer, Kategorie und Plan angelegt', { tag: ['@feature:ea-asset-kinds'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();

        const name = `Grundstück-${Date.now()}`;
        await dialog.getByLabel('Wirtschaftsgutart').selectOption('land');

        await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toHaveCount(0);
        await expect(dialog.getByLabel('AfA-Kategorie')).toHaveCount(0);
        await expect(dialog.getByLabel('Degressiver Satz (%)')).toHaveCount(0);
        await expect(dialog.getByTestId('ea-depreciation-projection')).toHaveCount(0);
        await expect(dialog.getByText(/Grund und Boden wird nicht abgeschrieben/)).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Anlegen' })).toBeDisabled();

        await dialog.getByLabel('Bezeichnung').fill(name);
        await dialog.getByLabel('Rechnungsnummer des Lieferanten').fill(`GB-${Date.now()}`);
        await dialog.getByLabel('Lieferant', {exact: true}).fill('Gemeinde');
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('50000');

        const submit = dialog.getByRole('button', { name: 'Anlegen' });
        await expect(submit).toBeEnabled();

        const [response] = await Promise.all([
            page.waitForResponse((candidate) => candidate.url().endsWith('/api/management/ea/assets')
                && candidate.request().method() === 'POST'),
            submit.click(),
        ]);

        expect(response.status()).toBe(201);
        const body = await response.json() as {
            asset: { asset_kind: string; useful_life_years: number | null; category: string | null; years: unknown[] };
        };
        expect(body.asset.asset_kind).toBe('land');
        expect(body.asset.useful_life_years).toBeNull();
        expect(body.asset.category).toBeNull();
        expect(body.asset.years).toHaveLength(0);

        await expect(dialog).toHaveCount(0);
        await expect(panel.locator('article:visible').filter({ hasText: name }).first()).toBeVisible();
    });

    test('Gebäude wählt 2,5 % oder 1,5 % und legt den Satzplan an', { tag: ['@feature:ea-asset-kinds'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();

        // #213/#216/#239: der bewegliche Hinweis nennt die echte GWG-Bedingung,
        // nicht die pauschale Sofortabschreibung; der Dialog bleibt im Viewport.
        await expect(dialog.getByText(/sofortige Abschreibung als geringwertiges Wirtschaftsgut/))
            .toBeVisible();
        const geometry = await dialog.evaluate((element) => ({
            right: element.getBoundingClientRect().right,
            viewport: window.innerWidth,
            clientWidth: element.clientWidth,
            scrollWidth: element.scrollWidth,
        }));
        expect(geometry.right, 'Dialog darf den Viewport nicht überlaufen')
            .toBeLessThanOrEqual(geometry.viewport + 1);
        expect(geometry.scrollWidth, 'Dialoginhalt darf nicht horizontal überlaufen')
            .toBeLessThanOrEqual(geometry.clientWidth + 1);

        await dialog.getByLabel('Wirtschaftsgutart').selectOption('building');
        await expect(dialog.getByText(/Gebäude werden linear mit dem gewählten Jahressatz/))
            .toBeVisible();
        const rate = dialog.getByLabel('AfA-Satz pro Jahr');
        await expect(rate).toHaveValue('250');
        await expect(rate.getByRole('option', { name: '2,5 % pro Jahr' })).toHaveCount(1);
        await expect(rate.getByRole('option', { name: '1,5 % pro Jahr' })).toHaveCount(1);
        await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toBeVisible();
        const category = dialog.getByLabel(/AfA-Kategorie/);
        await expect(category).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Degressiv anlegen' })).toHaveCount(0);

        await dialog.getByLabel('Bezeichnung').fill(`Gebäude-${Date.now()}`);
        await dialog.getByLabel('Rechnungsnummer des Lieferanten').fill(`GEB-${Date.now()}`);
        await dialog.getByLabel('Lieferant', {exact: true}).fill('Bau GmbH');
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('200000');
        // M1: der Katalogvorschlag bleibt für Gebäude aktiv; nur die
        // Projektionsanzeige entfällt. Die Kategorie wird vorbelegt.
        await expect(category).toHaveValue('Andere Anlagegüter');
        await expect(dialog.getByText(/9130 - Anlagegüter/)).toBeVisible();
        await rate.selectOption('150');

        const submit = dialog.getByRole('button', { name: 'Linear anlegen' });
        await expect(submit).toBeEnabled();

        const [response] = await Promise.all([
            page.waitForResponse((candidate) => candidate.url().endsWith('/api/management/ea/assets')
                && candidate.request().method() === 'POST'),
            submit.click(),
        ]);

        expect(response.status()).toBe(201);
        const body = await response.json() as {
            asset: {
                asset_kind: string;
                building_rate_per_10000: number | null;
                years: Array<{year: number; depreciation_cents: number}>;
            };
        };
        expect(body.asset.asset_kind).toBe('building');
        expect(body.asset.building_rate_per_10000).toBe(150);
        // 200.000 € × 1,5 % = 3.000,00 € pro Jahr; 1,5 % → 67 Planjahre.
        expect(body.asset.years).toHaveLength(67);
        expect(body.asset.years[0].depreciation_cents).toBe(300000);

        await expect(dialog).toHaveCount(0);
    });

    // #210: Die AfA-Kategorie kommt aus der gepinnten Art-Liste, nicht aus
    // einem Freitextfeld; der Katalogvorschlag wird vorbelegt.
    test('AfA-Kategorie ist eine alphabetisch sortierte Katalog-Auswahl', { tag: ['@feature:ea-asset-kinds'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();

        const category = dialog.getByLabel(/AfA-Kategorie/);
        expect(await category.evaluate((element) => element.tagName)).toBe('SELECT');
        await expect(category).toHaveAttribute('required', '');
        await expect(dialog.getByRole('textbox', { name: /AfA-Kategorie/ })).toHaveCount(0);

        // Der Vorschlag für einen neutralen Namen ist die Kategorie „Andere Anlagegüter".
        await dialog.getByLabel('Bezeichnung').fill(`Anlage-${Date.now()}`);
        await dialog.getByLabel('Rechnungsnummer des Lieferanten').fill(`LT-${Date.now()}`);
        await dialog.getByLabel('Lieferant', {exact: true}).fill('Händler');
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('1500');
        await expect(category).toHaveValue('Andere Anlagegüter');
        await expect(dialog.getByTestId('ea-category-suggestion')).toHaveText('Vorschlag aus dem Katalog');

        const labels = (await category.locator('option').allTextContents()).slice(1);
        expect(labels).toEqual([...labels].sort((a, b) => a.localeCompare(b, 'de')));
        expect(labels).toContain('Firmenwebsite');
        expect(labels).not.toContain('Wareneinkäufe');
    });

    // #211/#384: das Formular hat kein Nummernfeld; die ANG-Nummer entsteht
    // weder beim Anlegen noch wird sie vom Kunden geliefert, sondern erst in
    // der Abschlussvorbereitung. Die Karte sagt vorher „noch keine Belegnummer".
    test('Belegnummer entsteht erst bei der Abschlussvorbereitung, nicht beim Anlegen', { tag: ['@feature:ea-assets', '@regression'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const main = page.getByRole('main');
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();

        const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('ea-asset-number-hint'))
            .toContainText('Die Belegnummer wird mit der Abschlussvorbereitung vergeben');
        await expect(dialog.getByLabel('Belegnummer')).toHaveCount(0);
        await expect(dialog.getByLabel('Rechnungsnummer des Lieferanten')).not.toHaveAttribute('required', '');

        const name = `ANG-${Date.now()}`;
        await dialog.getByLabel('Bezeichnung').fill(name);
        await dialog.getByLabel('Lieferant', {exact: true}).fill('Händler');
        await dialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await dialog.getByLabel('Anschaffungskosten (€)').fill('200000');
        await expect(dialog.getByLabel(/AfA-Kategorie/)).toHaveValue('Andere Anlagegüter');

        const submit = dialog.getByRole('button', { name: 'Linear anlegen' });
        await expect(submit).toBeEnabled();
        const [response] = await Promise.all([
            page.waitForResponse((candidate) => candidate.url().endsWith('/api/management/ea/assets')
                && candidate.request().method() === 'POST'),
            submit.click(),
        ]);

        expect(response.status()).toBe(201);
        const body = await response.json() as { asset: { id: number; invoice_no: string | null; supplier_invoice_no: string | null } };
        // #384: beim Anlegen existiert noch keine Nummer.
        expect(body.asset.invoice_no).toBeNull();
        expect(body.asset.supplier_invoice_no).toBeNull();

        await expect(dialog).toHaveCount(0);
        const row = panel.locator('article:visible').filter({ hasText: name }).first();
        // Die Karte sagt die fehlende Nummer ausdrücklich, statt einer leeren Stelle.
        await expect(row.getByTestId('ea-asset-invoice-no')).toContainText('noch keine Belegnummer');

        // Die Abschlussvorbereitung vergibt die ANG-Nummer — über denselben
        // POST-Endpunkt, den die UI vor jedem PDF-Download aufruft.
        const prepared = await page.request.post('/api/management/ea/closing-preparation', {
            headers,
            data: { year: 2026 },
        });
        expect(prepared.status(), await prepared.text()).toBe(200);

        const list = await page.request.get('/api/management/ea/assets', { headers });
        expect(list.ok(), await list.text()).toBe(true);
        const assetsBody = await list.json() as { assets: Array<{ id: number; invoice_no: string | null }> };
        const persisted = assetsBody.assets.find((candidate) => candidate.id === body.asset.id);
        expect(persisted?.invoice_no).toMatch(/^ANG-2026-\d{4}$/);

        // Frischer Mount statt Tab-Wechsel: die Karte war schon vor der
        // Vorbereitung gemountet, und SWR (revalidateOnFocus: false,
        // useEa.ts) bedient den sofortigen Remount im Dedup-Fenster aus dem
        // Cache mit der noch leeren Nummer, ohne erneut zu laden — der
        // Tab-Wechsel allein heilt das nicht. Der Reload ist der frische
        // Fetch; in ea-assets-actions mountet das Panel umgekehrt erst nach
        // der Vorbereitung und beobachtet die Nummer direkt.
        await page.reload();
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
        const refreshedRow = panel.locator('article:visible').filter({ hasText: name }).first();
        await expect(refreshedRow.getByTestId('ea-asset-invoice-no'))
            .toContainText(persisted?.invoice_no ?? '', { timeout: 20_000 });
    });
});
