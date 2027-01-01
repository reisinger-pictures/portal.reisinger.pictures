import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Portal #57 / D-89: eine Anlagegruppe ist eine Abrechnungseinheit. Der Test
 * legt zwei getrennt gekaufte Güter per API an, erstellt eine private Gruppe
 * über die UI, ordnet beide Güter zu und prüft den einen Beleg der Nutzungseinlage je Jahr.
 * Alle Locators sind auf <main> und den Panel-testid gescopt (D-10). E2E läuft
 * hostbedingt ausschließlich in CI (RAM-Policy).
 *
 * Flaky-Dokumentation (AGENTS.md, E2E workflow 4):
 * `frontend/tests/e2e/admin/ea/ea-asset-groups.spec.ts` — "private Gruppe
 * bündelt zwei Güter zu einem Beleg der Nutzungseinlage je Jahr": Der create-Handler in
 * `EaAssetGroupsPanel.tsx` ist asynchron (POST + `revalidateEa()`), `click()`
 * wartet jedoch nicht auf den DB-Commit. Der direkte API-GET konnte die Gruppe
 * daher noch nicht sehen und `expect(group).toBeDefined()` schlug fehl.
 * Beobachtet in den CI-Runs 45570120314 (3/3 Fehlschläge) und 45572439612
 * (2/3 Fehlschläge, grün erst mit Retry) auf Head 2105e91c. Der Test wartet
 * jetzt auf die UI-Erfolgsmeldung und wiederholt den API-Read per `expect.poll`.
 */
test.describe('EAR · Anlagegruppen (D-89)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page) {
        await new AuthHelper(page).login(superAdmin.email);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openGroups(page: Page, tabName = 'Anlagenverzeichnis') {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: tabName, exact: true }).click();
        const panel = page.getByRole('main').getByTestId('ea-asset-groups-panel');
        await expect(panel.getByRole('heading', { name: 'Anlagegruppen' })).toBeVisible();
        return panel;
    }

    async function createAsset(page: Page, headers: Record<string, string>, name: string, costCents: number) {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: `${new Date().getUTCFullYear() - 2}-01-15`,
                cost_cents: costCents,
                useful_life_years: 3,
                business_share: 100,
                method: 'linear',
            },
        });
        expect(response.status()).toBe(201);
        return (await response.json() as { asset: { id: number } }).asset;
    }

    test('private Gruppe bündelt zwei Güter zu einem Beleg der Nutzungseinlage je Jahr', { tag: ['@feature:ea-asset-groups'] }, async ({ page }) => {
        const headers = await login(page);
        const suffix = Date.now();
        const lens = await createAsset(page, headers, `Objektiv-${suffix}`, 240000);
        const hood = await createAsset(page, headers, `Streulichtblende-${suffix}`, 60000);

        const panel = await openGroups(page, 'Nutzungseinlagen');
        const groupName = `Set-${suffix}`;
        // Der Label-Text enthält alle Options-Texte, daher ist der accessible
        // Name der Selects nie exakt "Betriebsanteil". Scope auf das einzige
        // <form> im Panel (die Karten-Selects liegen in keinem Formular).
        const createForm = panel.locator('form');
        await createForm.locator('input[type="text"]').fill(groupName);
        await createForm.locator('select').selectOption('30');
        await createForm.getByRole('button', { name: 'Gruppe anlegen' }).click();
        // Der create-Handler ist asynchron (POST + revalidateEa()); click()
        // wartet nicht auf den Commit. Die Erfolgsmeldung der UI ist das Signal.
        const createdMessage = panel.getByRole('status')
            .getByText(`Gruppe ${groupName} wurde angelegt.`, { exact: true });
        await expect(createdMessage).toBeVisible({ timeout: 20_000 });

        type AssetGroup = { id: number; name: string; scope: string };
        let group: AssetGroup | undefined;
        await expect.poll(async () => {
            const response = await page.request.get('/api/management/ea/asset-groups', { headers });
            expect(response.ok()).toBe(true);
            const body = await response.json() as { groups: AssetGroup[] };
            group = body.groups.find((entry) => entry.name === groupName);
            return group !== undefined;
        }, { message: `Gruppe ${groupName} muss in der API vorhanden sein` }).toBe(true);
        expect(group?.scope).toBe('nutzungseinlage');

        const card = panel.getByTestId(`ea-asset-group-${group?.id}`);
        await expect(card).toBeVisible();
        await expect(card.getByText('Privat', { exact: true })).toBeVisible();

        for (const asset of [lens, hood]) {
            await card.getByLabel('Anlagegut zuordnen').selectOption(String(asset.id));
            await card.getByRole('button', { name: 'Zuordnen' }).click();
        }

        await expect(card.getByText('2 Anlagegüter', { exact: true })).toBeVisible();
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
        await expect(panel.getByTestId(`ea-asset-group-${group?.id}`)).toHaveCount(0);
        await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
        await expect(panel.getByTestId(`ea-asset-group-${group?.id}`)).toBeVisible();

        const after = await page.request.get('/api/management/ea/asset-groups', { headers });
        const afterBody = await after.json() as {
            groups: Array<{
                id: number;
                asset_ids: number[];
                years: Array<{
                    year: number;
                    nutzungseinlage_beleg_no: string | null;
                    nutzungseinlage_beleg_cents: number;
                    usage_percent: number;
                }>;
            }>;
        };
        const updated = afterBody.groups.find((entry) => entry.id === group?.id);
        expect(updated?.asset_ids.sort()).toEqual([lens.id, hood.id].sort());
        // (240000/3 + 60000/3) × 30 % = 30000 ct je Jahr, drei Jahre bis zum laufenden Jahr.
        expect(updated?.years).toHaveLength(3);
        expect(updated?.years.every((row) => row.nutzungseinlage_beleg_cents === 30000)).toBe(true);
        expect(updated?.years.every((row) => row.usage_percent === 30)).toBe(true);

        // D-129/D-131/#384/NE-13: die Karte zeigt je Jahr die Zeile
        // „Jahr …: Beleg der Nutzungseinlage <Nummer> · <Euro> bei <Anteil> Nutzung".
        // Die Belege sind angelegt, ihre Nummern entstehen aber erst in der
        // Abschlussvorbereitung — vor ihr steht „Nummer folgt mit der
        // Abschlussvorbereitung" an der Nummernstelle (vergebene Nummern,
        // etwa `NE-…`, erscheinen danach an derselben Stelle).
        for (const voucher of updated?.years ?? []) {
            expect(voucher.nutzungseinlage_beleg_no).toBeNull();
            await expect(card.getByText(new RegExp(
                `Jahr ${voucher.year}: Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung · 300,00\\s€ bei 30 % Nutzung`,
            ))).toBeVisible();
        }
    });

    /**
     * UX-G01 (#218): „Gruppe löschen" must never delete on a single click.
     * The global confirm dialog is rendered by UIProvider at App level, i.e.
     * outside <main>; it is located by its name like in the other EA specs
     * that exercise `useUI().confirm` (ea-asset-share.spec.ts). All panel
     * interactions stay scoped to <main> and the panel testid (D-10).
     */
    test('Gruppe löschen bestätigt mit Name und Mitgliederzahl (#218)',
        { tag: ['@regression', '@feature:ea-asset-groups'] }, async ({ page }) => {
            const headers = await login(page);
            const suffix = Date.now();
            const asset = await createAsset(page, headers, `Löschgut-${suffix}`, 240000);

            const panel = await openGroups(page);
            const groupName = `Löschgruppe-${suffix}`;
            const createForm = panel.locator('form');
            await createForm.locator('input[type="text"]').fill(groupName);
            await createForm.locator('select').selectOption('100');
            await createForm.getByRole('button', { name: 'Gruppe anlegen' }).click();
            await expect(panel.getByRole('status')
                .getByText(`Gruppe ${groupName} wurde angelegt.`, { exact: true }))
                .toBeVisible({ timeout: 20_000 });

            type AssetGroup = { id: number; name: string; asset_ids: number[] };
            let group: AssetGroup | undefined;
            await expect.poll(async () => {
                const response = await page.request.get('/api/management/ea/asset-groups', { headers });
                const body = await response.json() as { groups: AssetGroup[] };
                group = body.groups.find((entry) => entry.name === groupName);
                return group !== undefined;
            }, { message: `Gruppe ${groupName} muss in der API vorhanden sein` }).toBe(true);

            const card = panel.getByTestId(`ea-asset-group-${group?.id}`);
            await expect(card).toBeVisible();
            await card.getByLabel('Anlagegut zuordnen').selectOption(String(asset.id));
            await card.getByRole('button', { name: 'Zuordnen' }).click();
            await expect(card.getByText('1 Anlagegüter', { exact: true })).toBeVisible();

            const deleteButton = card.getByRole('button', { name: 'Gruppe löschen' });
            await deleteButton.click();
            const dialog = page.getByRole('dialog', { name: 'Gruppe löschen?' });
            await expect(dialog).toBeVisible();
            await expect(dialog).toContainText(groupName);
            await expect(dialog).toContainText('1 Anlagegüter');
            await expect(dialog.getByRole('button', { name: 'Löschen' })).toHaveClass(/btn-error/);

            // Abbrechen ist der sichere Standard: nichts wird gelöscht.
            await dialog.getByRole('button', { name: 'Abbrechen' }).click();
            await expect(dialog).toHaveCount(0);
            await expect(card).toBeVisible();
            const afterCancel = await page.request.get('/api/management/ea/asset-groups', { headers });
            const cancelBody = await afterCancel.json() as { groups: AssetGroup[] };
            expect(cancelBody.groups.some((entry) => entry.id === group?.id)).toBe(true);

            // Erst die ausdrückliche Bestätigung löscht und zeigt die Erfolgsmeldung.
            await deleteButton.click();
            await expect(dialog).toBeVisible();
            await dialog.getByRole('button', { name: 'Löschen' }).click();
            await expect(dialog).toHaveCount(0);
            await expect(panel.getByRole('status')
                .getByText('Die Gruppe wurde gelöscht. Die Anlagegüter werden einzeln abgerechnet.', { exact: true }))
                .toBeVisible({ timeout: 20_000 });
            await expect(card).toHaveCount(0);
            await expect.poll(async () => {
                const afterDelete = await page.request.get('/api/management/ea/asset-groups', { headers });
                const deleteBody = await afterDelete.json() as { groups: AssetGroup[] };
                return deleteBody.groups.some((entry) => entry.id === group?.id);
            }).toBe(false);
        });

    // AN-04/AN-26: der Gruppenanteil wechselt erst nach Bestätigung mit
    // Mitgliederzahl und Alt→Neu — Abbruch schreibt nichts und stellt den
    // Select-Wert wieder her; die Bestätigung schreibt per API nachweisbar.
    test('Gruppenanteil wechselt nur nach Bestätigung mit Wirkungserklärung (AN-04)',
        { tag: ['@regression', '@feature:ea-asset-groups'] }, async ({ page }) => {
            const headers = await login(page);
            const suffix = Date.now();
            const asset = await createAsset(page, headers, `Anteilsgruppe-${suffix}`, 240000);

            const panel = await openGroups(page);
            const groupName = `AnteilSet-${suffix}`;
            const createForm = panel.locator('form');
            await createForm.locator('input[type="text"]').fill(groupName);
            await createForm.locator('select').selectOption('100');
            await createForm.getByRole('button', { name: 'Gruppe anlegen' }).click();
            await expect(panel.getByRole('status')
                .getByText(`Gruppe ${groupName} wurde angelegt.`, { exact: true }))
                .toBeVisible({ timeout: 20_000 });

            type AssetGroup = { id: number; name: string; business_share: number };
            let group: AssetGroup | undefined;
            await expect.poll(async () => {
                const response = await page.request.get('/api/management/ea/asset-groups', { headers });
                expect(response.ok()).toBe(true);
                const body = await response.json() as { groups: AssetGroup[] };
                group = body.groups.find((entry) => entry.name === groupName);
                return group !== undefined;
            }, { message: `Gruppe ${groupName} muss in der API vorhanden sein` }).toBe(true);

            const card = panel.getByTestId(`ea-asset-group-${group?.id}`);
            await expect(card).toBeVisible();
            // AN-24: ausdrücklich aufs Zuordnungsfeld warten, nicht nur auf die Karte.
            const assignSelect = card.getByLabel('Anlagegut zuordnen');
            await expect(assignSelect).toBeVisible({ timeout: 20_000 });
            await assignSelect.selectOption(String(asset.id));
            await card.getByRole('button', { name: 'Zuordnen' }).click();
            await expect(card.getByText('1 Anlagegüter', { exact: true })).toBeVisible();

            const shareSelect = card.getByLabel('Betriebsanteil ändern');
            await expect(shareSelect).toBeVisible({ timeout: 20_000 });

            // Abbruch: Dialog nennt Gruppe, Mitgliederzahl und Alt→Neu;
            // danach bleibt der Anteil unverändert (UI-Select und API).
            await shareSelect.selectOption('30');
            const dialog = page.getByRole('dialog', { name: 'Betriebsanteil der Gruppe ändern?' });
            await expect(dialog).toBeVisible();
            await expect(dialog).toContainText(groupName);
            await expect(dialog).toContainText('1 Anlagegüter');
            await expect(dialog).toContainText('100 % auf 30 %');
            await dialog.getByRole('button', { name: 'Abbrechen' }).click();
            await expect(dialog).toHaveCount(0);
            await expect.poll(async () => shareSelect.inputValue()).toBe('100');
            let response = await page.request.get('/api/management/ea/asset-groups', { headers });
            let body = await response.json() as { groups: AssetGroup[] };
            expect(body.groups.find((entry) => entry.id === group?.id)?.business_share).toBe(100);

            // Bestätigung: der Anteil wird geschrieben und die Karte meldet ihn.
            await shareSelect.selectOption('30');
            await expect(dialog).toBeVisible();
            await dialog.getByRole('button', { name: 'Betriebsanteil ändern' }).click();
            await expect(dialog).toHaveCount(0);
            await expect(panel.getByRole('status')
                .getByText(`Der Betriebsanteil von ${groupName} wurde auf 30 % gesetzt.`, { exact: true }))
                .toBeVisible({ timeout: 20_000 });
            response = await page.request.get('/api/management/ea/asset-groups', { headers });
            body = await response.json() as { groups: AssetGroup[] };
            expect(body.groups.find((entry) => entry.id === group?.id)?.business_share).toBe(30);
            await expect(card).toHaveCount(0);
            await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
            await expect(page.getByRole('main').getByTestId('ea-asset-groups-panel')
                .getByTestId(`ea-asset-group-${group?.id}`)).toBeVisible();
        });
});
