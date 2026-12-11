import { test, expect, type APIRequestContext } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeaders, browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #204: die Monatsleiste trägt über den zwölf Monatskarten eine nicht
 * interaktive Jahreskarte „Gesamtjahr 2026" mit Saldo, Einnahmen, Ausgaben und
 * Buchungszahl. Die Werte stammen aus denselben `business_amount_cents` wie die
 * Monatskarten und decken alle Monate des geladenen Jahres ab.
 *
 * Der E2E-Brand ist geteilt: der Test legt seine beiden Buchungen (Einnahme im
 * März, Ausgabe im August) über die API an und prüft deren Präsenz am selben
 * Endpunkt. Die eigentliche Erwartung ist eine Invariante aus **einem** Render —
 * die Jahreskarte muss der Summe der zwölf Monatskarten entsprechen —, damit
 * eine parallele Änderung am geteilten Brand die Prüfung nicht bricht. Die
 * Buchungen werden im `afterEach` gelöscht, damit Wiederholungen nichts
 * aufsummieren.
 *
 * Beide Projekte: unterhalb `lg` liegt die Jahreskarte in der eingeklappten
 * Monatsliste und wird über denselben Umschalter wie in
 * `ea-month-cards.spec.ts` geöffnet.
 */
const YEAR = 2026;

type EaEntryRow = {
    id: number;
    direction: 'income' | 'expense';
    business_amount_cents: number;
};

const euro = (cents: number): string =>
    `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

test.describe('EA Jahreskarte (#204)', {lock: ['ea-month-2026-03', 'ea-month-2026-08']}, () => {
    let helper: E2ESessionHelper;
    let user = { email: '', password: '' };
    const createdEntryIds: number[] = [];

    test.beforeEach(async ({ request }) => {
        createdEntryIds.length = 0;
        helper = new E2ESessionHelper(request);
        user = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async ({ request }) => {
        if (!helper) return;
        if (createdEntryIds.length > 0) {
            const cookie = await helper.loginAs(user.email, user.password);
            const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
            for (const entryId of createdEntryIds) {
                const removed = await request.delete(`/api/management/ea/entries/${entryId}`, { headers });
                expect(removed.ok(), `EA entry cleanup failed: ${await removed.text()}`).toBeTruthy();
            }
        }
        await helper.teardown();
    });

    async function createEntry(
        request: APIRequestContext,
        headers: Record<string, string>,
        data: Record<string, unknown>,
    ): Promise<void> {
        const created = await request.post('/api/management/ea/entries', { data, headers });
        expect(created.ok(), `EA entry create failed: ${await created.text()}`).toBeTruthy();
        createdEntryIds.push((await created.json() as { entry: { id: number } }).entry.id);
    }

    test('zeigt die Jahreskarte mit Saldo, Einnahmen, Ausgaben und Buchungszahl',
        { tag: ['@feature:ea-year-total'] }, async ({ page }) => {
            await new AuthHelper(page).login(user.email, user.password);
            const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
            const stamp = Date.now();

            await createEntry(page.request, headers, {
                year: YEAR, month: 3, day: 10, direction: 'income',
                kind_type: 'Dienstleistung', category: 'Dienstleistung', e1a_code: '9040',
                receipt_no: `E2E-YEAR-IN-${stamp}`,
                business_share: 100, amount_cents: 50000,
                description: 'E2E Jahreskarte Einnahme',
            });
            await createEntry(page.request, headers, {
                year: YEAR, month: 8, day: 5, direction: 'expense',
                kind_type: 'Software', category: 'Software', e1a_code: '9190',
                receipt_no: `E2E-YEAR-OUT-${stamp}`,
                business_share: 100, amount_cents: 12000,
                description: 'E2E Jahreskarte Ausgabe',
            });

            // Die API dient nur der Präsenz der eigens angelegten Buchungen: der
            // E2E-Brand ist geteilt, absolute Jahressummen aus einem zweiten
            // Abruf könnten gegen einen parallel veränderten Stand laufen.
            const entriesResponse = await page.request.get(`/api/management/ea/entries?year=${YEAR}`, { headers });
            expect(entriesResponse.ok(), `EA entries request failed: ${await entriesResponse.text()}`).toBeTruthy();
            const { entries } = await entriesResponse.json() as { entries: EaEntryRow[] };
            const ownIds = new Set(createdEntryIds);
            expect(entries.filter((entry) => ownIds.has(entry.id))).toHaveLength(2);

            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
            await expect(page.getByRole('main').getByRole('heading', { name: 'Buchungen', exact: true }))
                .toBeVisible({ timeout: 30_000 });

            const rail = page.getByRole('complementary', { name: 'Monate' });
            // Unterhalb `lg` liegt die Jahreskarte in der eingeklappten Liste;
            // der Umschalter ist dort sichtbar und wird wie in
            // `ea-month-cards.spec.ts` geöffnet. Ab `lg` entfällt er (`lg:hidden`).
            const toggle = rail.getByTestId('ea-months-toggle');
            if (await toggle.isVisible()) await toggle.click();

            const card = rail.getByTestId('ea-year-total');
            await expect(card).toBeVisible();
            await expect(card.getByText(`Gesamtjahr ${YEAR}`)).toBeVisible();
            await expect(card.getByText('Saldo', { exact: true })).toBeVisible();
            await expect(card.getByText('Einnahmen', { exact: true })).toBeVisible();
            await expect(card.getByText('Ausgaben betrieblich', { exact: true })).toBeVisible();
            // Erst wenn Buchungen geladen sind, trägt der Kopf den Badge; vorher
            // stünde die Karte mit Nullen da und die Summen-Invariante wäre leer.
            await expect(card.getByTestId('ea-year-indicator')).toBeVisible();

            // Die Invariante stammt aus **demselben Render**: ein einziger
            // synchroner DOM-Lesezugriff liest Jahreskarte und alle zwölf
            // Monatskarten, sodass eine parallele Revalidierung beide Seiten
            // gemeinsam verschiebt statt die Erwartung zu brechen.
            const view = await rail.evaluate((railElement) => {
                const cents = (testId: string): number => {
                    const element = railElement.querySelector(`[data-testid="${testId}"]`);
                    const raw = element?.getAttribute('data-cents');
                    if (raw === null || raw === undefined) {
                        throw new Error(`data-cents fehlt an ${testId}`);
                    }
                    return Number(raw);
                };
                const yearCard = railElement.querySelector('[data-testid="ea-year-total"]');
                if (yearCard === null) throw new Error('Jahreskarte fehlt in der Monatsleiste');
                const balanceElement = yearCard.querySelector('[data-testid="ea-year-balance"]');
                return {
                    yearIncome: cents('ea-year-income'),
                    yearExpense: cents('ea-year-expense'),
                    yearBalance: cents('ea-year-balance'),
                    monthIncome: Array.from({length: 12}, (_, index) => cents(`ea-month-income-${index + 1}`)),
                    monthExpense: Array.from({length: 12}, (_, index) => cents(`ea-month-expense-${index + 1}`)),
                    balanceText: balanceElement?.textContent ?? '',
                    balanceClass: balanceElement?.className ?? '',
                    indicatorText: yearCard.querySelector('[data-testid="ea-year-indicator"]')?.textContent ?? null,
                    pluralText: yearCard.lastElementChild?.textContent ?? '',
                };
            });

            const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);
            expect(view.yearIncome).toBe(sum(view.monthIncome));
            expect(view.yearExpense).toBe(sum(view.monthExpense));
            expect(view.yearBalance).toBe(view.yearIncome - view.yearExpense);
            // Anzeige und `data-cents` beschreiben denselben Betrag.
            expect(view.balanceText.replace(/\s/g, '')).toBe(euro(view.yearBalance).replace(/\s/g, ''));
            // Das Vorzeichen ist eine Farbe, keine reine Opacity-Darstellung (#177).
            expect(view.balanceClass).toContain(
                view.yearBalance < 0 ? 'text-rose-700' : (view.yearBalance > 0 ? 'text-emerald-700' : 'text-base-content'),
            );

            // Badge und ausgeschriebene Zeile nennen dieselbe Buchungszahl; sie
            // umfasst mindestens die beiden eigens angelegten Buchungen.
            expect(view.indicatorText).not.toBeNull();
            const count = Number(view.indicatorText);
            expect(Number.isInteger(count)).toBe(true);
            expect(count).toBeGreaterThanOrEqual(2);
            expect(view.pluralText).toContain(`${count} ${count === 1 ? 'Buchung' : 'Buchungen'}`);
        });
});
