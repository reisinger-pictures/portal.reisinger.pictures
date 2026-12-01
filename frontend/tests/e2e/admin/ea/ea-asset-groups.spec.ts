import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Portal #57 / D-89: eine Anlagegruppe ist eine Abrechnungseinheit. Der Test
 * legt zwei getrennt gekaufte Güter per API an, erstellt eine private Gruppe
 * über die UI, ordnet beide Güter zu und prüft den einen Eigenbeleg je Jahr.
 * Alle Locators sind auf <main> und den Panel-testid gescopt (D-10). E2E läuft
 * hostbedingt ausschließlich in CI (RAM-Policy).
 *
 * Flaky-Dokumentation (AGENTS.md, E2E workflow 4):
 * `frontend/tests/e2e/admin/ea/ea-asset-groups.spec.ts` — "private Gruppe
 * bündelt zwei Güter zu einem Eigenbeleg je Jahr": Der create-Handler in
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
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openGroups(page: Page) {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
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
                purchase_date: '2024-01-15',
                cost_cents: costCents,
                useful_life_years: 3,
                business_share: 100,
                method: 'linear',
            },
        });
        expect(response.status()).toBe(201);
        return (await response.json() as { asset: { id: number } }).asset;
    }

    test('private Gruppe bündelt zwei Güter zu einem Eigenbeleg je Jahr', { tag: ['@feature:ea-asset-groups'] }, async ({ page }) => {
        const headers = await login(page);
        const suffix = Date.now();
        const lens = await createAsset(page, headers, `Objektiv-${suffix}`, 240000);
        const hood = await createAsset(page, headers, `Streulichtblende-${suffix}`, 60000);

        const panel = await openGroups(page);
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
        await expect(card.getByText(/Eigenbeleg EBG-/).first()).toBeVisible();

        const after = await page.request.get('/api/management/ea/asset-groups', { headers });
        const afterBody = await after.json() as {
            groups: Array<{
                id: number;
                asset_ids: number[];
                years: Array<{ year: number; eigenbeleg_cents: number; usage_percent: number }>;
            }>;
        };
        const updated = afterBody.groups.find((entry) => entry.id === group?.id);
        expect(updated?.asset_ids.sort()).toEqual([lens.id, hood.id].sort());
        // (240000/3 + 60000/3) × 30 % = 30000 ct je Jahr, drei Jahre (2024–2026).
        expect(updated?.years).toHaveLength(3);
        expect(updated?.years.every((row) => row.eigenbeleg_cents === 30000)).toBe(true);
        expect(updated?.years.every((row) => row.usage_percent === 30)).toBe(true);
    });
});
