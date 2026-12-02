import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #179: Die fehlende SV-Zahlung ist in der Übersicht als „fehlt" markiert und
 * der Button „SV-Buchung vorbereiten" öffnet den normalen Ausgaben-Dialog mit
 * einem Entwurf aus der jahresabhängigen SV-Berechnung. Gespeichert wird erst
 * über „Buchung speichern" — der Entwurf bucht nichts von selbst (D-104) und
 * läuft durch dieselbe Monatssperre (D-97) wie jede andere Buchung.
 *
 * #180: Derselbe Dialog lädt die SV-Abbuchung als Beleg hoch und prüft den
 * erkannten Betrag gegen den Entwurf. Die Prüfung ist beratend; bei Abweichung
 * verlangt das Speichern eine ausdrückliche Bestätigung, bei einem Treffer
 * nicht. Der Beleg trägt die Belegnummer der Buchung und belegt sie damit.
 *
 * Die Erinnerung ist bis zu einer Owner-Entscheidung bewusst auf Q2 begrenzt
 * (features/ea/05-ui.md); Q1/Q3/Q4 erscheinen hier nicht.
 */
test.describe('EAR Übersicht — fehlende SV-Zahlung vorbereiten', () => {
    // Beide Tests brauchen beim Start den „fehlt"-Zustand im geteilten Brand.
    // `fullyParallel` darf sie nicht gleichzeitig laufen lassen.
    test.describe.configure({ mode: 'serial' });

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };
    let preparedReceiptNos: string[] = [];

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        preparedReceiptNos = [];
    });

    test.afterEach(async ({ page }) => {
        try {
            await removePreparedBookings(page, preparedReceiptNos);
        } finally {
            if (helper) await helper.teardown();
        }
    });

    async function openPreparedDialog(page: Page) {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen' }).click();

        const missing = main.getByTestId('ea-sv-missing');
        await expect(missing).toBeVisible();
        await missing.getByRole('button', { name: 'SV-Buchung vorbereiten' }).click();

        const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(dialog).toBeVisible();

        return {main, missing, dialog};
    }

    /**
     * Der E2E-Brand wird zwischen Specs und Shards geteilt. Eine gebuchte
     * 9225-Zeile lässt die Erinnerung verschwinden und würde die folgende Spec
     * ihres Ausgangszustands berauben. Die Belegnummern werden deshalb schon
     * beim Anlegen registriert und im `afterEach` entfernt — auch wenn der Test
     * vorher abbricht. Der hochgeladene Beleg bleibt dabei bewusst liegen; die
     * Buchung ist der Zustand, den die Erinnerung auswertet.
     */
    async function removePreparedBookings(page: Page, receiptNos: string[]): Promise<void> {
        if (receiptNos.length === 0) return;
        const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
        const response = await page.request.get('/api/management/ea/entries?year=2026', { headers });
        expect(response.ok()).toBe(true);
        const body = await response.json() as {
            entries: Array<{ id: number; receipt_no: string | null }>;
        };
        for (const receiptNo of receiptNos) {
            // Ein abgebrochener Test kann vor dem Speichern enden.
            const booked = body.entries.find((entry) => entry.receipt_no === receiptNo);
            if (!booked) continue;
            const removed = await page.request.delete(`/api/management/ea/entries/${booked.id}`, { headers });
            expect(removed.ok()).toBe(true);
        }
    }

    /** Gültiges 1×1-PNG mit einmaligem Anhang, damit der SHA nicht kollidiert. */
    function uniquePng(): Buffer {
        const base = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        return Buffer.concat([base, Buffer.from(`\n<!-- sv-ocr-${Date.now()}-${Math.random()} -->`)]);
    }

    test('markiert die fehlende Q2-Zahlung und speichert den vorbereiteten Entwurf', { tag: ['@feature:ea-sv'] }, async ({ page }) => {
        const {main, missing, dialog} = await openPreparedDialog(page);

        await expect(missing).toContainText('fehlt');
        await expect(missing).toContainText('Sozialversicherung Q2 2026');

        // Der Entwurf steht im Quartalsmonat, mit der Kategorie hinter KZ 9225
        // und dem Betrag aus der jahresabhängigen SV-Berechnung (nicht 38,85 €).
        await expect(dialog.getByLabel('Monat')).toHaveValue('6');
        await expect(dialog.locator('select[name="kindType"]')).toHaveValue('SV-Beiträge');
        await expect(dialog.getByLabel('Betriebsanteil (%)')).toHaveValue('100');
        await expect(dialog.getByLabel('Betrag (€)')).not.toHaveValue('');
        await expect(dialog.getByLabel('Beschreibung')).toHaveValue('Sozialversicherung Q2 2026');

        // Eindeutige Belegnummer: der E2E-Brand wird zwischen Läufen geteilt.
        const receiptNo = `E2E-SV-${Date.now()}`;
        preparedReceiptNos.push(receiptNo);
        await dialog.getByLabel('Belegnummer').fill(receiptNo);
        // Der Speichervorgang läuft durch dieselbe Monatssperre wie jede andere
        // Buchung (D-97). Die Antwort wird deshalb geprüft, bevor der Dialog
        // verschwinden muss: ein 422 nennt den gesperrten Monat im deutschen
        // Servertext, statt als «Dialog bleibt offen» zu erscheinen.
        const saved = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/entries'));
        await dialog.getByRole('button', { name: 'Buchung speichern' }).click();
        const savedResponse = await saved;
        expect(savedResponse.status(), await savedResponse.text()).toBe(201);
        await expect(dialog).toHaveCount(0);

        // Die Markierung verschwindet, sobald die 9225-Buchung im Quartal liegt.
        const marker = main.getByTestId('ea-sv-missing');
        await expect(marker, `SV-Marker nach dem Speichern: ${JSON.stringify(await marker.allInnerTexts())}`)
            .toHaveCount(0);
        await expect(main.getByText(/Sozialversicherung: noch keine ausreichende 9225-Buchung/)).toHaveCount(0);
    });

    test('lädt die SV-Abbuchung im Entwurf hoch, prüft sie und speichert', { tag: ['@feature:ea-sv'] }, async ({ page }) => {
        const {main, missing, dialog} = await openPreparedDialog(page);
        const receiptNo = `E2E-SV-OCR-${Date.now()}`;
        preparedReceiptNos.push(receiptNo);

        await expect(dialog.getByTestId('ea-sv-receipt')).toBeVisible();
        await dialog.getByLabel('Belegnummer').fill(receiptNo);

        const upload = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/documents/ocr'));

        await dialog.getByLabel('Beleg auswählen').setInputFiles({
            name: 'sv-abbuchung.png',
            mimeType: 'image/png',
            buffer: uniquePng(),
        });
        await dialog.getByRole('button', { name: 'Beleg prüfen' }).click();

        const uploadResponse = await upload;
        // Eine 500 hier ist ein Serverfehler, kein OCR-Ergebnis. Die Antwort
        // wird als Assertions-Nachricht mitgeführt, damit ein CI-Lauf den
        // Grund benennt, statt nur «Expected 201, Received 500» zu melden.
        expect(uploadResponse.status(), await uploadResponse.text()).toBe(201);
        const body = await uploadResponse.json() as {
            document: {id: number; receipt_no: string | null};
            ocr: {status: 'ok' | 'deviation' | 'unclear' | 'unsupported'};
        };
        expect(body.document.receipt_no).toBe(receiptNo);

        // Die Analyse steht im selben Dialog; der Beleg ist gespeichert, auch
        // wenn diese Umgebung nichts lesen kann.
        const analysis = dialog.getByTestId(`ea-document-ocr-${body.document.id}`);
        await expect(analysis).toBeVisible();

        const statusLabel = body.ocr.status === 'ok' ? 'Betrag bestätigt'
            : body.ocr.status === 'deviation' ? 'Abweichung zum Entwurf'
                : body.ocr.status === 'unclear' ? 'Nicht eindeutig'
                    : 'OCR nicht möglich';
        await expect(analysis).toHaveText(new RegExp(statusLabel));

        // Bei Abweichung blockiert das Speichern bis zur ausdrücklichen
        // Bestätigung; in jedem Fall ist der Weg zum Speichern offen.
        const save = dialog.getByRole('button', { name: 'Buchung speichern' });
        if (body.ocr.status === 'deviation') {
            await expect(save).toBeDisabled();
            await dialog.getByRole('checkbox', { name: 'Abweichung geprüft — Buchung trotzdem speichern' }).check();
        }
        await expect(save).toBeEnabled();
        // Dieselbe Monatssperre wie im ersten Test: die Antwort wird benannt.
        const saved = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/entries'));
        await save.click();
        const savedResponse = await saved;
        expect(savedResponse.status(), await savedResponse.text()).toBe(201);
        await expect(dialog).toHaveCount(0);
        await expect(missing).toHaveCount(0);

        // Der hochgeladene Beleg steht in der Belegliste und trägt die
        // Belegnummer der Buchung.
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible();
        // #264: the receipt carries the draft's quarter month (Q2), while the
        // cockpit stays on the current month — the year scope shows it.
        await main.getByTestId('ea-documents-scope-switch').getByRole('checkbox').check();
        const row = main.getByRole('row', { name: new RegExp(receiptNo) });
        await expect(row).toHaveCount(1);
        await expect(row.getByTestId(`ea-document-ocr-${body.document.id}`)).toBeVisible();
    });
});
