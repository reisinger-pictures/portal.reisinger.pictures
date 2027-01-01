import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Portal #59 / D-90 — both directions of the document↔item link, driven through
 * the real row editor:
 * (1) SPLIT one receipt into two independently booked assets (two positions,
 *     different amounts and business shares);
 * (2) MERGE two receipts into one asset group (one billing unit).
 *
 * History: CI 45454744485 failed this spec because the row editor's accessible
 * field names carry the CSS `*` of the required-marker (`Name *`), so
 * `getByRole(..., {name: 'Name', exact: true})` never resolved; CI 45457039372
 * then failed on the success message, which never appeared although the form was
 * filled and submitted. Cause (found in `EaDocumentsPanel`): `onSplit` calls
 * `createEaDocumentPositions`, whose `revalidateEa()` runs
 * `globalMutate(filter, undefined, {revalidate: true})`. SWR writes that
 * `undefined` into the cache, so every EAR hook has no data while the refetch is
 * in flight and the panel replaced itself with the loading card — unmounting the
 * row (and the `message` state it had just set). The panel now keeps the last
 * loaded list on screen during a background revalidation. The form locators are
 * the react-hook-form field names, the share selects are set explicitly, and the
 * submit is anchored on the POST that must result from it.
 *
 * All locators are scoped to <main> and the document's own row (D-10).
 * Since #102 the split form is not rendered inline: the row shows only the
 * compact split state, and "Auf Anlagegüter aufteilen"/"Positionen" opens the editor dialog.
 * Since #261 the action is disabled with a reason once a booking points at the
 * receipt; the API answers the same case with a German 422.
 * Since #123/D-104 the same dialog refuses an over-allocation before the
 * request (live German message, disabled submit); the API's 422 remains the
 * fallback for caps the browser cannot see.
 * Documents are created via the real upload endpoint with distinct byte content
 * (upload is idempotent by sha256), the group via the real group endpoint.
 * The upload fixture carries `month` and `receipt_no` because D-106 made both
 * mandatory; the backend rejects an unassigned receipt with 422.
 * E2E runs in CI only on this host (RAM policy).
 */
const PNG_A = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WnU6n8AAAAASUVORK5CYII=',
    'base64',
);
const PNG_B = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);

/** UI values are German euro text; the API payload assertions below stay in whole cents. */
interface SplitPositionInput {
    name: string;
    amountEuro: string;
    businessShare: string;
    usefulLifeYears: string;
    label?: string;
}

interface PositionsResponse {
    document: {id: number; total_cents: number | null; allocated_cents: number; remaining_cents: number | null};
    positions: Array<{asset_id: number; amount_cents: number | null; ordinal: number | null}>;
}

test.describe('EAR Belege — Positionen und Gruppen (#59)', {lock: 'ea-month-2026-03'}, () => {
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
        await new AuthHelper(page).login(superAdmin.email);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openBelege(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Belege', exact: true}).click();
        const main = page.getByRole('main');
        // The panel renders its own loading card first; the heading appears
        // only once the year's documents are loaded. Under parallel mobile load
        // that can exceed the 5 s default of `expect`.
        await expect(main.getByRole('heading', {name: 'Belege', exact: true})).toBeVisible({timeout: 30_000});
        // #264: the fixtures live in March; the year scope keeps them visible.
        await main.getByTestId('ea-documents-scope-switch').getByRole('checkbox').check();
        return main;
    }

    async function upload(page: Page, headers: Record<string, string>, name: string, bytes: Buffer) {
        // Unique bytes per attempt: the upload is idempotent by sha256, so a
        // retry with identical bytes would return the previous document (200)
        // instead of a fresh one (201). Both statuses are valid.
        const unique = Buffer.concat([bytes, Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
        const response = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${name}.png`, mimeType: 'image/png', buffer: unique},
                year: '2026',
                month: '3',
                receipt_no: name,
            },
        });
        expect([200, 201]).toContain(response.status());
        return (await response.json() as {document: {id: number}}).document;
    }

    function documentRow(main: Locator, id: number): Locator {
        return main.getByTestId(`ea-document-row-${id}`);
    }

    function positionsDialog(main: Locator): Locator {
        return main.getByRole('dialog', {name: /^Auf Anlagegüter aufteilen:/});
    }

    /** #102: the editor is behind the row action, not part of the overview. */
    async function openPositions(main: Locator, id: number): Promise<Locator> {
        await documentRow(main, id).getByRole('button', {name: /^(Auf Anlagegüter aufteilen|Positionen)$/}).click();
        const dialog = positionsDialog(main);
        await expect(dialog).toBeVisible();
        return dialog.getByTestId(`ea-document-positions-${id}`);
    }

    async function closePositions(main: Locator): Promise<void> {
        const dialog = positionsDialog(main);
        await dialog.getByRole('button', {name: 'Schließen'}).click();
        await expect(dialog).toHaveCount(0);
    }

    /** The row editor's confirmation line (`role="status"`) of one document. */
    function rowStatus(cell: Locator): Locator {
        return cell.getByTestId('ea-document-positions-status');
    }

    async function fillPosition(cell: Locator, index: number, position: SplitPositionInput) {
        const row = cell.getByTestId(`ea-document-position-${index}`);
        await expect(row).toBeVisible();
        await row.locator(`input[name="positions.${index}.name"]`).fill(position.name);
        await row.locator(`input[name="positions.${index}.amountCents"]`).fill(position.amountEuro);
        // Explicit, like a user picking the share — never rely on the default.
        const share = row.locator(`select[name="positions.${index}.businessShare"]`);
        await share.selectOption(position.businessShare);
        await expect(share).toHaveValue(position.businessShare);
        await row.locator(`input[name="positions.${index}.usefulLifeYears"]`).fill(position.usefulLifeYears);
        if (position.label !== undefined) {
            await row.locator(`input[name="positions.${index}.label"]`).fill(position.label);
        }
    }

    /**
     * Drives the real row form and anchors the click on the POST it must cause:
     * if the form silently refuses to submit, the failure names the endpoint
     * instead of only reporting a missing message.
     */
    async function splitDocument(
        page: Page,
        cell: Locator,
        documentId: number,
        totalEuro: string,
        positions: SplitPositionInput[],
    ) {
        await cell.locator('input[name="totalCents"]').fill(totalEuro);
        for (const [index, position] of positions.entries()) {
            if (index > 0) {
                await cell.getByRole('button', {name: 'Position hinzufügen'}).click();
            }
            await fillPosition(cell, index, position);
        }

        const submitted = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === `/api/management/ea/documents/${documentId}/positions`, {timeout: 20_000});
        await cell.getByRole('button', {name: 'Auf Anlagegüter aufteilen'}).click();
        expect((await submitted).status()).toBe(201);

        // The confirmation is the row's live region — assert both its role (it
        // must be announced) and its text.
        await expect(rowStatus(cell)).toHaveAttribute('role', 'status');
        await expect(rowStatus(cell)).toContainText('aufgeteilt');
        if (positions.length > 1) {
            // The count is part of the message; the singular form is not
            // asserted because the current German string does not inflect.
            await expect(rowStatus(cell)).toContainText(`in ${positions.length} Positionen aufgeteilt`);
        }
        // The row switches to the already-split state once the refetch lands.
        await expect(cell.getByText(/Dieser Beleg ist bereits aufgeteilt/)).toBeVisible();
        const list = cell.getByTestId(`ea-document-position-list-${documentId}`);
        await expect(list.locator('li')).toHaveCount(positions.length);
        for (const position of positions) {
            // The list shows the label when one was entered, the asset name otherwise.
            await expect(list).toContainText(position.label ?? position.name);
        }
    }

    async function assignToGroup(
        page: Page,
        cell: Locator,
        documentId: number,
        groupId: number,
        groupName: string,
    ) {
        const select = cell.getByTestId('ea-document-group-select');
        await expect(select).toContainText(groupName);
        await select.selectOption(String(groupId));
        await expect(select).toHaveValue(String(groupId));
        // Anchor the click on the PUT it must cause: a silent no-op names the
        // endpoint instead of only reporting a missing confirmation.
        const submitted = page.waitForResponse((response) =>
            response.request().method() === 'PUT'
            && new URL(response.url()).pathname === `/api/management/ea/documents/${documentId}/group`, {timeout: 20_000});
        await cell.getByRole('button', {name: 'Zuordnen', exact: true}).click();
        expect((await submitted).status()).toBe(200);
        await expect(rowStatus(cell)).toContainText('der Gruppe zugeordnet');
    }

    test('ein Beleg auf zwei unabhängige Positionen, zwei Belege in eine Gruppe', {tag: ['@feature:ea-document-positions']}, async ({page}) => {
        const headers = await login(page);
        const suffix = Date.now();
        const docA = await upload(page, headers, `Beleg-A-${suffix}`, PNG_A);
        const docB = await upload(page, headers, `Beleg-B-${suffix}`, PNG_B);

        const groupName = `Set-${suffix}`;
        const groupResponse = await page.request.post('/api/management/ea/asset-groups', {
            headers,
            data: {name: groupName, business_share: 30},
        });
        expect(groupResponse.status()).toBe(201);
        const groupId = (await groupResponse.json() as {group: {id: number}}).group.id;

        const main = await openBelege(page);
        await expect(documentRow(main, docA.id)).toBeVisible();
        await expect(documentRow(main, docB.id)).toBeVisible();
        // #102/#260: before anything is known about the amount the row says so
        // instead of offering a meaningless "verteilt 0,00 €"; the compact
        // split state appears once a total exists.
        await expect(documentRow(main, docA.id)).toContainText('Beleg — · nicht zugeordnet');

        // (1) SPLIT: one receipt → two independently booked assets.
        const objective = `Objektiv-${suffix}`;
        const accessory = `Zubehör-${suffix}`;
        const cellA = await openPositions(main, docA.id);
        // #261/#397: the wording says what a split does — one asset per position,
        // and names the existing-asset path. features/ea/05-ui.md quotes it
        // verbatim; the pre-#397 sentence (“Jede Position wird …”) is superseded.
        await expect(cellA.getByTestId('ea-document-asset-split-hint')).toContainText(
            'Neue Positionen werden eigene Anlagegüter mit eigener Nutzungsdauer. '
            + 'Für ein bestehendes Gut wählen Sie es je Position aus — sein Anschaffungswert bleibt unverändert.',
        );
        // #123/D-104: an over-allocation is named live and blocks the submit
        // before the API's 422 would be the only guard.
        await cellA.locator('input[name="totalCents"]').fill('1.000,00');
        await cellA.locator('input[name="positions.0.amountCents"]').fill('2.000,00');
        await expect(cellA.getByTestId('ea-document-positions-overallocation'))
            .toHaveText('Die Positionen überschreiten den Belegbetrag');
        await expect(cellA.getByRole('button', {name: 'Auf Anlagegüter aufteilen'})).toBeDisabled();
        await splitDocument(page, cellA, docA.id, '3.000,00', [
            {name: objective, amountEuro: '2.000,00', businessShare: '100', usefulLifeYears: '3', label: 'Body'},
            {name: accessory, amountEuro: '1.000,00', businessShare: '75', usefulLifeYears: '3'},
        ]);
        await expect(cellA).toContainText(/verteilt:\s*3\.000,00/);
        await expect(cellA).toContainText(/offen:\s*0,00/);
        await closePositions(main);
        await expect(documentRow(main, docA.id)).toContainText(/Beleg 3\.000,00/);
        await expect(documentRow(main, docA.id)).toContainText(/verteilt 3\.000,00/);
        await expect(documentRow(main, docA.id)).toContainText(/offen 0,00/);

        const positionsA = await page.request.get(`/api/management/ea/documents/${docA.id}/positions`, {headers});
        expect(positionsA.ok()).toBe(true);
        const splitA = await positionsA.json() as PositionsResponse;
        expect(splitA.positions).toHaveLength(2);
        expect(splitA.positions.map((position) => position.amount_cents)).toEqual([200000, 100000]);
        expect(splitA.document.total_cents).toBe(300000);
        expect(splitA.document.allocated_cents).toBe(300000);
        expect(splitA.document.remaining_cents).toBe(0);

        // The share the user picked in each row is what the assets carry.
        const assetsResponse = await page.request.get('/api/management/ea/assets', {headers});
        expect(assetsResponse.ok()).toBe(true);
        const assets = (await assetsResponse.json() as {
            assets: Array<{name: string; business_share: number; cost_cents: number}>;
        }).assets;
        const splitAssets = assets.filter((asset) => asset.name === objective || asset.name === accessory);
        expect(splitAssets).toHaveLength(2);
        expect(splitAssets.find((asset) => asset.name === objective)?.business_share).toBe(100);
        expect(splitAssets.find((asset) => asset.name === accessory)?.business_share).toBe(75);

        // (2) MERGE: the second receipt is split as well, then both receipts
        // are assigned to the same group through the row editor.
        const shutter = `Blende-${suffix}`;
        const cellB = await openPositions(main, docB.id);
        await splitDocument(page, cellB, docB.id, '2.400,00', [
            {name: shutter, amountEuro: '2.400,00', businessShare: '60', usefulLifeYears: '3'},
        ]);
        const positionsB = await page.request.get(`/api/management/ea/documents/${docB.id}/positions`, {headers});
        expect(positionsB.ok()).toBe(true);
        const splitB = await positionsB.json() as PositionsResponse;
        expect(splitB.positions).toHaveLength(1);
        expect(splitB.document.allocated_cents).toBe(240000);
        expect(splitB.document.remaining_cents).toBe(0);
        await closePositions(main);

        const cellA2 = await openPositions(main, docA.id);
        await assignToGroup(page, cellA2, docA.id, groupId, groupName);
        await closePositions(main);

        const cellB2 = await openPositions(main, docB.id);
        await assignToGroup(page, cellB2, docB.id, groupId, groupName);
        // The row keeps working: the message is still readable after the
        // post-write refetch (the regression that removed this spec).
        await expect(rowStatus(cellB2)).toContainText('der Gruppe zugeordnet');
        await closePositions(main);

        const updated = await page.request.get('/api/management/ea/asset-groups', {headers});
        expect(updated.ok()).toBe(true);
        const matched = (await updated.json() as {
            groups: Array<{
                id: number;
                name: string;
                assets: Array<{id: number; name: string; cost_cents: number}>;
                asset_ids: number[];
                document_ids?: number[];
                years: Array<{year: number; nutzungseinlage_beleg_cents: number | null; usage_percent: number | null}>;
            }>;
        }).groups.find((entry) => entry.id === groupId);
        if (!matched) throw new Error(`group ${groupName} is missing from GET /api/management/ea/asset-groups`);
        expect(matched.name).toBe(groupName);
        // One billing unit: the three assets of both receipts.
        expect(matched.assets.map((asset) => asset.name).sort()).toEqual([objective, accessory, shutter].sort());
        expect(matched.asset_ids).toHaveLength(3);
        const ascending = (a: number, b: number): number => a - b;
        expect([...(matched.document_ids ?? [])].sort(ascending)).toEqual([docA.id, docB.id].sort(ascending));
        // Private group (≤ 50 % share, D-130) bills one Beleg der Nutzungseinlage per supported year;
        // The March 2026 receipt starts the plan; current-year rows continue
        // until the 540000 ct total is consumed (ten annual 54000 ct rows).
        // (200000 + 100000 + 240000) / 3 years × 30 % group share = 54000 ct.
        const lastYear = Math.min(new Date().getUTCFullYear(), 2035);
        const expectedYears = Array.from({length: lastYear - 2026 + 1}, (_, index) => ({
            year: 2026 + index, nutzungseinlage_beleg_cents: 54000, usage_percent: 30,
        }));
        expect(matched.years).toMatchObject(expectedYears);
    });

    /** #261: ein gebuchter Beleg ist kein Anlagegut-Kandidat — Panel und API. */
    test('ein gebuchter Beleg zeigt die gesperrte Aufteilung mit dem Grund', {tag: ['@regression']}, async ({page}) => {
        const headers = await login(page);
        const suffix = Date.now();
        const receipt = `Gebucht-${suffix}`;
        const doc = await upload(page, headers, receipt, PNG_A);
        const booked = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: 2026,
                month: 3,
                day: 1,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 3885,
                description: 'E2E gebuchter Beleg',
                receipt_no: receipt,
            },
        });
        expect(booked.status()).toBe(201);

        const main = await openBelege(page);
        const row = documentRow(main, doc.id);
        await expect(row).toBeVisible();
        const action = row.getByRole('button', {name: 'Auf Anlagegüter aufteilen'});
        await expect(action).toBeDisabled();
        await expect(row.getByTestId(`ea-document-split-reason-${doc.id}`))
            .toHaveText('Dieser Beleg ist bereits einer Buchung zugeordnet und kann nicht auf Anlagegüter aufgeteilt werden.');
        await expect(row.getByTestId('ea-document-receipt')).toHaveText(receipt);

        // Der Server bleibt Rückfall für Clients, die die gesperrte Aktion umgehen.
        const direct = await page.request.post(`/api/management/ea/documents/${doc.id}/positions`, {
            headers,
            data: {
                positions: [{
                    name: `Gesperrt-${suffix}`,
                    amount_cents: 10000,
                    business_share: 100,
                    useful_life_years: 3,
                    method: 'linear',
                }],
            },
        });
        expect(direct.status()).toBe(422);
        expect((await direct.json() as {error: string}).error).toContain('Buchung zugeordnet');
    });

    /** #259: ohne Gruppe darf „Gruppe lösen“ weder aktiv noch wirksam sein. */
    test('Gruppe lösen bleibt ohne Zuordnung deaktiviert und sendet keine PUT', {tag: ['@regression']}, async ({page}) => {
        const headers = await login(page);
        const suffix = Date.now();
        const doc = await upload(page, headers, `Gruppenlos-${suffix}`, PNG_A);
        const groupName = `Loesgruppe-${suffix}`;
        const groupResponse = await page.request.post('/api/management/ea/asset-groups', {
            headers,
            data: {name: groupName, business_share: 100},
        });
        expect(groupResponse.status()).toBe(201);
        const groupId = (await groupResponse.json() as {group: {id: number}}).group.id;

        // Jede PUT auf die Gruppenzuordnung dieses Belegs wird protokolliert.
        const groupWrites: Array<number | null> = [];
        page.on('request', (request) => {
            if (request.method() === 'PUT'
                && new URL(request.url()).pathname === `/api/management/ea/documents/${doc.id}/group`) {
                const payload = request.postDataJSON() as {group_id?: number | null};
                groupWrites.push(payload.group_id ?? null);
            }
        });

        const main = await openBelege(page);
        const cell = await openPositions(main, doc.id);
        const detach = cell.getByRole('button', {name: 'Gruppe lösen', exact: true});
        await expect(detach).toBeDisabled();
        // Ein Klick auf den deaktivierten Knopf darf weder Anfrage noch Meldung auslösen.
        await detach.evaluate((element: HTMLButtonElement) => element.click());
        expect(groupWrites).toEqual([]);
        await expect(cell.getByTestId('ea-document-positions-status')).toHaveCount(0);

        // Der Split erzeugt das Anlagegut, über das der Beleg der Gruppe gehört.
        await splitDocument(page, cell, doc.id, '150,00', [
            {name: `Asset-${suffix}`, amountEuro: '150,00', businessShare: '100', usefulLifeYears: '3'},
        ]);
        await assignToGroup(page, cell, doc.id, groupId, groupName);

        await expect(detach).toBeEnabled();
        await detach.click();
        await expect(cell.getByTestId('ea-document-positions-status'))
            .toHaveText('Der Beleg wurde aus der Gruppe gelöst.');
        expect(groupWrites).toEqual([groupId, null]);
    });

    /** #397 (1→n + Gruppe): Split und neue Gruppe in einem Speichern; der
     *  Gruppenname wird aus dem Beleg vorgeschlagen und bleibt editierbar. */
    test('ein Beleg wird in zwei Positionen als neue Gruppe angelegt', {tag: ['@feature:ea-document-positions']}, async ({page}) => {
        const headers = await login(page);
        const suffix = Date.now();
        const receipt = `SplitGruppe-${suffix}`;
        const doc = await upload(page, headers, receipt, PNG_A);
        const groupName = `E2E-Set-${suffix}`;

        const main = await openBelege(page);
        const cell = await openPositions(main, doc.id);
        await cell.locator('input[name="totalCents"]').fill('3.000,00');
        await fillPosition(cell, 0, {name: `Body-${suffix}`, amountEuro: '2.000,00', businessShare: '100', usefulLifeYears: '3'});
        await cell.getByRole('button', {name: 'Position hinzufügen'}).click();
        await fillPosition(cell, 1, {name: `Optik-${suffix}`, amountEuro: '1.000,00', businessShare: '90', usefulLifeYears: '3'});

        await cell.getByRole('checkbox', {name: /Diese Güter als neue Gruppe zusammenfassen/}).check();
        const nameInput = cell.getByRole('textbox', {name: 'Gruppenname'});
        // Suggestion: printed receipt number + period — then edited by the user.
        await expect(nameInput).toHaveValue(`${receipt} 2026-03`);
        await nameInput.fill(groupName);
        await cell.getByRole('combobox', {name: 'Betriebsanteil der Gruppe'}).selectOption('60');
        await expect(cell.getByTestId('ea-document-positions-remainder'))
            .toContainText('vollständig aufgeteilt');

        const submitted = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === `/api/management/ea/documents/${doc.id}/positions`, {timeout: 20_000});
        await cell.getByRole('button', {name: 'Auf Anlagegüter aufteilen'}).click();
        expect((await submitted).status()).toBe(201);
        await expect(rowStatus(cell)).toContainText(`als Gruppe „${groupName}“ angelegt`);
        await closePositions(main);

        const groupsResponse = await page.request.get('/api/management/ea/asset-groups', {headers});
        expect(groupsResponse.ok()).toBe(true);
        const matched = (await groupsResponse.json() as {
            groups: Array<{id: number; name: string; business_share: number; assets: Array<{name: string}>}>;
        }).groups.find((entry) => entry.name === groupName);
        if (!matched) throw new Error(`group ${groupName} is missing from GET /api/management/ea/asset-groups`);
        expect(matched.business_share).toBe(60);
        expect(matched.assets.map((asset) => asset.name).sort())
            .toEqual([`Body-${suffix}`, `Optik-${suffix}`].sort());
    });

    /** #397 (Teilbetrag, n→1 aufs Gut): ein Beleg mit 1.200,00 € auf ein
     *  bestehendes Gut über 5.000,00 € — Gutkosten bleiben, Rest 1.800,00 €. */
    test('ein Teilbetrag wird auf ein bestehendes Anlagegut gebucht', {tag: ['@feature:ea-document-positions']}, async ({page}) => {
        const headers = await login(page);
        const suffix = Date.now();
        const assetName = `Bestandskamera-${suffix}`;
        const created = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name: assetName,
                supplier: 'Lieferant',
                purchase_date: '2026-01-15',
                cost_cents: 500000,
                useful_life_years: 3,
                business_share: 100,
                method: 'linear',
            },
        });
        expect(created.status(), await created.text()).toBe(201);
        const assetId = (await created.json() as {asset: {id: number}}).asset.id;

        const doc = await upload(page, headers, `Teilbetrag-${suffix}`, PNG_B);
        const main = await openBelege(page);
        const cell = await openPositions(main, doc.id);

        const existing = cell.locator('select[name="positions.0.assetId"]');
        await existing.selectOption(String(assetId));
        await expect(cell.getByTestId('ea-document-position-0-existing-hint'))
            .toContainText('Anschaffungswert des bestehenden Guts bleibt unverändert');
        await expect(cell.locator('input[name="positions.0.name"]')).toHaveCount(0);

        await cell.locator('input[name="totalCents"]').fill('3.000,00');
        await cell.locator('input[name="positions.0.amountCents"]').fill('1.200,00');
        await expect(cell.getByTestId('ea-document-positions-remainder'))
            .toContainText('Offen: 1.800,00');

        const submitted = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === `/api/management/ea/documents/${doc.id}/positions`, {timeout: 20_000});
        await cell.getByRole('button', {name: 'Auf Anlagegüter aufteilen'}).click();
        expect((await submitted).status()).toBe(201);
        await closePositions(main);

        const positionsResponse = await page.request.get(`/api/management/ea/documents/${doc.id}/positions`, {headers});
        expect(positionsResponse.ok()).toBe(true);
        const payload = await positionsResponse.json() as PositionsResponse & {
            document: PositionsResponse['document'] & {asset_ids: number[]};
        };
        expect(payload.positions).toHaveLength(1);
        expect(payload.positions[0]).toMatchObject({asset_id: assetId, amount_cents: 120000});
        expect(payload.document.remaining_cents).toBe(180000);

        const assetsResponse = await page.request.get('/api/management/ea/assets', {headers});
        const assets = (await assetsResponse.json() as {
            assets: Array<{id: number; cost_cents: number}>;
        }).assets;
        // The confirmed acquisition cost is the manual value, not the partial amount.
        expect(assets.find((asset) => asset.id === assetId)?.cost_cents).toBe(500000);
    });
});
