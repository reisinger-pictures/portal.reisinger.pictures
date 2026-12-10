import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #308 — in der gesamten EA-Ansicht zeigt ein Drag das Fullpage-Overlay, und
 * der Drop startet denselben intake-Pfad wie der Datei-Picker — ohne Klick.
 * Alle Ansichts-Locatoren bleiben auf `<main>` gescopet (D-10); der Tab-Strip
 * liegt außerhalb und wird über seine Role bedient. Wie in den benachbarten
 * EA-Specs gilt CI als Gate: lokale Läufe können an den fest benannten,
 * bereits von einem anderen Arbeitsverzeichnis belegten Test-Containern scheitern.
 */
test.describe('EA Fullpage-Drop (#308)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openEa(page: Page) {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        return page.getByRole('main');
    }

    /** Ein 1×1-PNG mit einmaligem Anhang; es ist bewusst kein Rechnungs-PDF. */
    function unknownPng(): Buffer {
        const base = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        return Buffer.concat([base, Buffer.from(`\n<!-- fullpage-drop-${Date.now()}-${Math.random()} -->`)]);
    }

    /** Echte DragEvents mit DataTransfer; Playwrights dispatchEvent hat keines. */
    async function drag(page: Page, selector: string, filename: string, kind: 'over' | 'drop') {
        await page.evaluate(({selector, filename, base64, kind}) => {
            const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
            const file = new File([bytes], filename, { type: 'image/png' });
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            const target = document.querySelector(selector);
            if (!target) throw new Error(`Ziel nicht gefunden: ${selector}`);
            const type = kind === 'over' ? 'dragover' : 'drop';
            target.dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }));
        }, {selector, filename, base64: unknownPng().toString('base64'), kind});
    }

    test('Drag zeigt das Overlay auf einem fremden Tab, Drop startet den Intake',
        { tag: ['@feature:ea-fullpage-drop'] }, async ({ page }) => {
            const main = await openEa(page);
            await page.getByRole('tab', { name: 'Steuer', exact: true }).click();
            await expect(main.getByRole('heading', { name: 'Einkommensteuer' })).toBeVisible();

            const filename = `fullpage-${Date.now()}.png`;
            await drag(page, 'main', filename, 'over');

            const overlay = main.getByTestId('ea-fullpage-drop-overlay');
            await expect(overlay).toBeVisible();
            await expect(overlay).toContainText('Datei hier ablegen');

            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));
            await drag(page, 'main', filename, 'drop');

            const decision = await classify;
            expect(decision.status()).toBe(200);
            expect((await decision.json() as { kind: string }).kind).toBe('preview');
            const preview = main.getByTestId('ea-intake-preview-dialog');
            await expect(preview).toBeVisible();
            await expect(preview.getByTestId('ea-intake-preview-filename')).toHaveText(filename);
            await expect(overlay).toHaveCount(0);
        });

    test('Kopf-Button startet denselben Intake wie der Drop (#400)',
        { tag: ['@feature:ea-fullpage-drop'] }, async ({ page }) => {
            const main = await openEa(page);
            await page.getByRole('tab', { name: 'Steuer', exact: true }).click();
            await expect(main.getByRole('heading', { name: 'Einkommensteuer' })).toBeVisible();

            // Der sichtbare Einstieg im EA-Kopf (Landmark <header>, außerhalb
            // von <main>) ist beschriftet und 44 px hoch — mobil der primäre Weg.
            const headerButton = page.locator('header').getByTestId('ea-header-upload-button');
            await expect(headerButton).toBeVisible();
            await expect(headerButton).toHaveText('Beleg hochladen');
            const box = await headerButton.boundingBox();
            expect(box).not.toBeNull();
            expect(box?.height).toBeGreaterThanOrEqual(44);

            const filename = `kopf-${Date.now()}.png`;
            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));
            await page.locator('header').getByTestId('ea-header-file-input').setInputFiles({
                name: filename,
                mimeType: 'image/png',
                buffer: unknownPng(),
            });

            const decision = await classify;
            expect(decision.status()).toBe(200);
            expect((await decision.json() as { kind: string }).kind).toBe('preview');
            const preview = main.getByTestId('ea-intake-preview-dialog');
            await expect(preview).toBeVisible();
            await expect(preview.getByTestId('ea-intake-preview-filename')).toHaveText(filename);
        });

    test('Drop auf der inneren Zone löst genau einen Intake aus',
        { tag: ['@regression', '@feature:ea-fullpage-drop'] }, async ({ page }) => {
            const main = await openEa(page);
            await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();
            const classifyRequests: string[] = [];
            const listener = (request: { method: () => string; url: () => string }) => {
                if (request.method() === 'POST' && request.url().endsWith('/intake/classify')) {
                    classifyRequests.push(request.url());
                }
            };
            page.on('request', listener);

            const filename = `innen-${Date.now()}.png`;
            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));
            await drag(page, 'main [data-testid="ea-upload-dropzone"]', filename, 'drop');

            const decision = await classify;
            expect(decision.status()).toBe(200);
            await expect(main.getByTestId('ea-intake-preview-dialog')).toBeVisible();
            expect(classifyRequests).toHaveLength(1);
            page.off('request', listener);
        });

    test('Drop in einem offenen Dialog löst keinen Intake aus',
        { tag: ['@regression', '@feature:ea-fullpage-drop'] }, async ({ page }) => {
            const main = await openEa(page);
            await main.getByRole('button', { name: '+ Ausgabe' }).click();
            const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            await expect(dialog).toBeVisible();

            const classifyRequests: string[] = [];
            const listener = (request: { method: () => string; url: () => string }) => {
                if (request.method() === 'POST' && request.url().endsWith('/intake/classify')) {
                    classifyRequests.push(request.url());
                }
            };
            page.on('request', listener);

            await page.evaluate(() => {
                const file = new File(['%PDF-1.4'], 'dialog.pdf', { type: 'application/pdf' });
                const dataTransfer = new DataTransfer();
                dataTransfer.items.add(file);
                const target = document.querySelector('[role="dialog"]');
                if (!target) throw new Error('Dialog nicht gefunden');
                target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
            });

            await expect(dialog).toBeVisible();
            await expect(main.getByTestId('ea-intake-preview-dialog')).toHaveCount(0);
            expect(classifyRequests).toEqual([]);
            page.off('request', listener);
        });

    test.describe('mobil (390 px)', () => {
        test.use({ viewport: { width: 390, height: 844 } });

        test('Overlay und automatischer Intake bleiben auf dem Telefon bedienbar',
            { tag: ['@regression', '@feature:ea-fullpage-drop', '@mobile'] }, async ({ page }, testInfo) => {
                test.skip(testInfo.project.name !== 'Mobile Chrome', 'nur das Telefon-Projekt rendert 390 px');
                const main = await openEa(page);
                await page.getByRole('tab', { name: 'Steuer', exact: true }).click();
                await expect(main.getByRole('heading', { name: 'Einkommensteuer', exact: true })).toBeVisible();

                const filename = `mobil-${Date.now()}.png`;
                await drag(page, 'main', filename, 'over');
                const overlay = main.getByTestId('ea-fullpage-drop-overlay');
                await expect(overlay).toBeVisible();
                const box = await overlay.boundingBox();
                const viewport = await page.evaluate(() => ({
                    width: document.documentElement.clientWidth,
                    height: document.documentElement.clientHeight,
                }));
                expect(box).not.toBeNull();
                expect(box?.width).toBeGreaterThanOrEqual(viewport.width);
                expect(box?.height).toBeGreaterThanOrEqual(viewport.height);

                await drag(page, 'main', filename, 'drop');
                const preview = main.getByTestId('ea-intake-preview-dialog');
                await expect(preview).toBeVisible();
                await expect(preview.getByTestId('ea-intake-preview-filename')).toHaveText(filename);
            });

            // NAV-01/#400: auf dem Telefon ist Drag & Drop kein Einstieg — der
            // sichtbare Kopf-Button muss im ersten Viewport (390 px) als
            // primäre Aktion ≥44 px stehen und denselben Intake starten wie
            // der Drop, auch auf einem fremden Tab (Steuer).
            test('Kopf-Button startet den Intake im ersten mobilen Viewport (#400)',
                { tag: ['@regression', '@feature:ea-fullpage-drop', '@mobile'] }, async ({ page }, testInfo) => {
                    test.skip(testInfo.project.name !== 'Mobile Chrome', 'nur das Telefon-Projekt rendert 390 px');
                    const main = await openEa(page);
                    await page.getByRole('tab', { name: 'Steuer', exact: true }).click();
                    await expect(main.getByRole('heading', { name: 'Einkommensteuer', exact: true })).toBeVisible();

                    const headerButton = page.locator('header').getByTestId('ea-header-upload-button');
                    await expect(headerButton).toBeVisible();
                    await expect(headerButton).toHaveText('Beleg hochladen');
                    const box = await headerButton.boundingBox();
                    expect(box).not.toBeNull();
                    expect(box?.height).toBeGreaterThanOrEqual(44);
                    expect(box?.y).toBeGreaterThanOrEqual(0);
                    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(844);

                    const filename = `kopf-mobil-${Date.now()}.png`;
                    const classify = page.waitForResponse((response) =>
                        response.request().method() === 'POST'
                        && response.url().endsWith('/api/management/ea/documents/intake/classify'));
                    await page.locator('header').getByTestId('ea-header-file-input').setInputFiles({
                        name: filename,
                        mimeType: 'image/png',
                        buffer: unknownPng(),
                    });

                    const decision = await classify;
                    expect(decision.status()).toBe(200);
                    expect((await decision.json() as { kind: string }).kind).toBe('preview');
                    const preview = main.getByTestId('ea-intake-preview-dialog');
                    await expect(preview).toBeVisible();
                    await expect(preview.getByTestId('ea-intake-preview-filename')).toHaveText(filename);
                });
    });
});
