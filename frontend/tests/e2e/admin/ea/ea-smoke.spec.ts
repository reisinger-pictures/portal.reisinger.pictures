import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { tapOrClick } from '../../helpers/TapOrClick';

/**
 * #239 Befund 1: der gesamte EAR-Teil war für `--grep @smoke` unsichtbar.
 *
 * Genau zwei Kernpfade, bewusst ohne Sonderfälle: eine Ausgabe über den echten
 * Dialog buchen (Zeile + Monatssumme) und einen Beleg über das echte
 * Upload-Formular ablegen (Zeile + Vorschau). Alles läuft über die UI; nur die
 * Marke kommt aus dem isolierten Testnutzer.
 *
 * Der E2E-Brand ist zwischen den Projekten und Wiederholungen geteilt. Seit
 * #404 trägt kein Fiktivjahr mehr Zukunftsbuchungen: der Kernpfad bucht in
 * den November 2026 (API-Anker aktiviert das Jahr für den Jahres-Selector).
 * Im November stehen sonst nur die Einnahme der Projekt-Analyse (wird
 * gelöscht, und Einnahmen ändern die Ausgaben-Kachel nicht) und die
 * Export-Buchung (wird gelöscht). Die eigenen Buchungen löscht der
 * afterEach, damit eine Wiederholung dieselbe Monatssumme vorfindet. Die
 * Monatssumme wird als Differenz vor/nach der UI-Buchung geprüft, nicht als
 * brandweiter Absolutwert — die Zehn-Euro der Ankerbuchung steht dagegen
 * exakt auf dieser einen Buchung.
 *
 * Beide Projekte (Desktop und Mobile) führen diese Spec aus.
 *
 * Flaky-Historie (2026-12-03): `Beleg hochladen zeigt Zeile und Vorschau` wartete
 * mit `page.waitForResponse` auf den Vorschau-Request. Im vollständigen Smoke-Lauf
 * lief dieses Event unter Parallel-Last ab, obwohl der Dialog sichtbar war; die
 * gezielte Wiederholung war grün. Der Status wird jetzt deterministisch über
 * `page.request.get` geprüft, die tatsächlich gerenderten Pixel bleiben die
 * Sichtbestätigung. Kein Timing-Event mehr im Pfad.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
);

const GERMAN_MONTHS = [
    'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

/** German euro text -> whole cents; the format has no fractional cents. */
function euroTextToCents(text: string): number {
    const digits = text.replace(/\D/g, '');
    return digits === '' ? 0 : Number(digits);
}

test.describe('EAR Kernpfade (@smoke)', {lock: 'ea-month-2026-11'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };
    const fixtureEntryIds: number[] = [];

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        fixtureEntryIds.length = 0;
    });

    test.afterEach(async ({ page }) => {
        try {
            if (fixtureEntryIds.length > 0) {
                const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
                for (const id of fixtureEntryIds) {
                    const removed = await page.request.delete(`/api/management/ea/entries/${id}`, {headers});
                    expect(removed.ok(), `Smoke-Fixture-Buchung ${id} nicht entfernt: ${await removed.text()}`).toBe(true);
                }
            }
        } finally {
            if (helper) await helper.teardown();
        }
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openEa(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await expect(page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 }))
            .toBeVisible();
        return main;
    }

    /** Opens the month panel on the given cockpit month and waits for its payload. */
    async function openMonth(page: Page, year: number, month: number): Promise<Locator> {
        await page.getByRole('tab', { name: 'Monat', exact: true }).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Monatsabschluss', exact: true }))
            .toBeVisible({ timeout: 30_000 });

        const yearSelect = page.getByRole('combobox', { name: 'Jahr', exact: true });
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        const rail = page.getByRole('complementary', { name: 'Monate' });
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await rail.getByTestId(`ea-month-option-${month}`).click();
        // A silent year fallback would leave the assertions on an empty month.
        await expect(main.getByRole('heading', { name: `${GERMAN_MONTHS[month - 1]} ${year}`, exact: true }))
            .toBeVisible();
        return main;
    }

    test('Ausgabe buchen füllt Zeile und Monatssumme', { tag: ['@smoke'] }, async ({ page }) => {
        // November 2026 in beiden Projekten (getrennte Datenbanken): der
        // Anker macht das Jahr im Selector wählbar.
        const year = 2026;
        const month = 11;
        const headers = await login(page);
        const seeded = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month,
                day: 15,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                description: 'E2E Smoke Anker',
                business_share: 100,
                amount_cents: 1000,
                receipt_no: `E2E-SMOKE-ANKER-${Date.now()}`,
            },
        });
        expect(seeded.status(), await seeded.text()).toBe(201);
        fixtureEntryIds.push((await seeded.json() as {entry: {id: number}}).entry.id);

        await openEa(page);
        const monthPanel = await openMonth(page, year, month);
        const tile = monthPanel.getByTestId('ea-month-total-expense');
        await expect(tile).toHaveText(/10,00\s?€/);
        const before = euroTextToCents((await tile.textContent()) ?? '');

        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
        const main = page.getByRole('main');
        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(dialog).toBeVisible();
        // The dialog must start in the cockpit month, not in January.
        await expect(dialog.getByLabel('Monat')).toHaveValue(String(month));

        await dialog.locator('select[name="kindType"]').selectOption({ label: 'Software' });
        await dialog.getByLabel('Betrag (€)').fill('12,34');
        await dialog.getByLabel('Beschreibung').fill('E2E Smoke Ausgabe');
        const receiptNo = `E2E-SMOKE-${Date.now()}`;
        await dialog.getByLabel('Belegnummer').fill(receiptNo);
        const saved = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === '/api/management/ea/entries');
        await dialog.getByRole('button', { name: 'Buchung speichern' }).click();
        const savedResponse = await saved;
        expect(savedResponse.status()).toBe(201);
        fixtureEntryIds.push((await savedResponse.json() as {entry: {id: number}}).entry.id);
        await expect(dialog).toHaveCount(0);

        // Month scope is the default (#264); the booking is in that month.
        const row = main.locator('#ea-buchungen')
            .locator('article:visible, tr:visible')
            .filter({ hasText: receiptNo })
            .first();
        await expect(row).toBeVisible();
        await expect(row).toContainText('12,34 €');

        const afterPanel = await openMonth(page, year, month);
        const after = euroTextToCents(
            (await afterPanel.getByTestId('ea-month-total-expense').textContent()) ?? '',
        );
        expect(after - before, 'Die Monatssumme muss um genau die gebuchte Ausgabe steigen')
            .toBe(1234);
    });

    test('Beleg hochladen zeigt Zeile und Vorschau', { tag: ['@smoke'] }, async ({ page }) => {
        const headers = await login(page);
        const main = await openEa(page);
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true }))
            .toBeVisible({ timeout: 30_000 });

        const receiptNo = `E2E-SMOKE-BELEG-${Date.now()}`;
        const uploaded = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === '/api/management/ea/documents/ocr');
        await main.getByLabel('Datei auswählen', { exact: true }).setInputFiles({
            // Unique bytes: the upload is idempotent by sha256.
            name: `smoke-${receiptNo}.png`,
            mimeType: 'image/png',
            buffer: Buffer.concat([PNG, Buffer.from(`\nnonce-${receiptNo}`)]),
        });
        await main.getByRole('textbox', { name: 'Belegnummer' }).fill(receiptNo);
        await main.getByTestId('ea-document-upload-submit').click();

        const response = await uploaded;
        expect(response.status()).toBe(201);
        const body = await response.json() as { document: { id: number; original_name: string } };

        const row = main.getByTestId(`ea-document-row-${body.document.id}`);
        await expect(row).toBeVisible();
        await expect(row).toContainText(receiptNo);

        await row.getByRole('button', { name: `Vorschau: ${body.document.original_name}` }).click();
        const preview = main.getByRole('dialog', { name: `Vorschau: ${body.document.original_name}` });
        await expect(preview).toBeVisible();
        // The element exists even for a 404. `page.waitForResponse` on the
        // browser's image request was flaky under parallel load, so ask the
        // same endpoint directly with the browser's cookies; the decoded
        // pixels below still prove what the user actually sees.
        const previewUrl = `/api/management/ea/documents/${body.document.id}/preview`;
        const previewResponse = await page.request.get(previewUrl, {
            headers: {...headers, 'Accept': 'image/png'},
        });
        expect(previewResponse.status()).toBe(200);
        const medium = preview.getByRole('img', { name: `Belegvorschau ${body.document.original_name}` });
        await expect(medium).toBeVisible();
        expect(await medium.evaluate((element: HTMLImageElement) => element.naturalWidth))
            .toBeGreaterThan(0);
        // #468: icon-only close — on the Mobile project a plain locator click
        // misses after Playwright's scroll pans the visual viewport (measured:
        // bounding box x=438 vs DOM rect x=465, visualViewport.offsetLeft 27).
        // tapOrClick taps the DOM centre on touch devices instead; the full
        // measurement is documented in helpers/TapOrClick.ts.
        await tapOrClick(page, preview.getByRole('button', { name: 'Schließen' }));
        await expect(preview).toHaveCount(0);
    });
});
