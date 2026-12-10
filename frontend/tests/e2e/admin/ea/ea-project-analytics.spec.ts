import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * EUE-121 — Projekte × Monat. Das Panel wird über den bestehenden
 * Auswertungs-Tab erreicht (D-10: alle Panel-Locators auf <main> gescopt).
 *
 * The brand-scoped journal may already contain unassigned entries. The exact
 * UI expectation is therefore derived from the distinct journal endpoint,
 * not from the project-analytics endpoint that the panel itself renders.
 */

/** de-DE-Betrag mit zwei Nachkommastellen, ohne Symbol (formatEuro nutzt NBSP vor €). */
const amount = (cents: number): string =>
    (cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

type JournalEntries = {
    entries: Array<{
        project: string | null;
        direction: 'income' | 'expense';
        business_amount_cents: number;
    }>;
};

test.describe('EUE-121 Projekte-Auswertung', {lock: 'ea-month-2026-11'}, () => {
    let helper: E2ESessionHelper;
    let user: { email: string; password: string; id: string };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        user = await helper.createIsolatedUser('admin', { brand: 'rp' });
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Auswertungen zeigen die Projekts-Matrix mit gebuchtem Monat und Abgleich',
        { tag: ['@feature:ea-project-analytics'] },
        async ({ page, request }) => {
            const cookie = await helper.loginAs(user.email, user.password);
            const headers = {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                Cookie: cookie,
                ...browserAuthHeaders(cookie),
            };

            const baselineResponse = await request.get(
                '/api/management/ea/entries?year=2026&month=11&direction=income',
                {headers},
            );
            expect(baselineResponse.ok(), `Journal request failed: ${await baselineResponse.text()}`).toBeTruthy();
            const baseline = await baselineResponse.json() as JournalEntries;
            const baselineUnassignedIncome = baseline.entries
                .filter((entry) => entry.project === null && entry.direction === 'income')
                .reduce((sum, entry) => sum + entry.business_amount_cents, 0);

            const created = await request.post('/api/management/ea/entries', {
                data: {
                    year: 2026, month: 11, day: 10, direction: 'income',
                    kind_type: 'Dienstleistung',
                    // D-119: die Kategorie ist Pflicht und der Katalogname der Art.
                    category: 'Dienstleistung',
                    e1a_code: '9040',
                    // #80: die Belegnummer ist Pflicht und dient als Duplikatgrenze.
                    receipt_no: `E2E-PROJ-${Date.now()}`,
                    business_share: 100, amount_cents: 123456,
                    description: 'E2E Projektzuordnung',
                },
                headers,
            });
            expect(created.ok(), `EUR entry create failed: ${await created.text()}`).toBeTruthy();
            const createdEntry = (await created.json() as {
                entry: {id: number; business_amount_cents: number};
            }).entry;
            const entryId = createdEntry.id;
            expect(createdEntry.business_amount_cents).toBe(123456);

            try {
                const expectedCents = baselineUnassignedIncome + 123456;

                await new AuthHelper(page).login(user.email, user.password);
                await new SidebarHelper(page).navigateTo('EA Rechnung');

                const main = page.getByRole('main');
                await page.getByRole('tab', { name: 'Auswertungen', exact: true }).click();

                const panel = main.getByTestId('ea-project-analytics-panel');
                await expect(panel.getByRole('heading', { name: /Projekte-Auswertung/ })).toBeVisible({ timeout: 20_000 });
                await expect(panel.getByRole('columnheader', { name: 'Projekt' })).toBeVisible({ timeout: 20_000 });
                await expect(panel.getByRole('columnheader', { name: 'Nov' })).toBeVisible();
                await expect(panel.getByRole('columnheader', { name: 'Euro pro Stunde' })).toBeVisible();

                await expect(panel.getByTestId('ea-project-cell-Ohne Projekt-11')).toContainText(amount(expectedCents));
                await expect(panel.getByRole('status').filter({hasText: 'Abgleich Projekte'}))
                    .toHaveText('✓✓ Abgleich Projekte: alle berücksichtigten Buchungen und Stunden sind erfasst.');
            } finally {
                const removed = await request.delete(`/api/management/ea/entries/${entryId}`, { headers });
                expect(removed.ok(), `EUR entry cleanup failed: ${await removed.text()}`).toBeTruthy();
            }
        });
});
