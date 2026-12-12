import { Page, expect } from '@playwright/test';

export class SidebarHelper {
    constructor(private page: Page) {}

    async navigateTo(menuText: string) {
        // Anti-Flakiness: Sicherstellen, dass keine Fade-Out Animationen von Modals den Klick blockieren
        await expect(this.page.locator('.modal-open')).toHaveCount(0, { timeout: 5000 });

        // Anti-Flakiness: Nach einem Reload ersetzt der App-Loader in `ProtectedRoute` kurzzeitig das
        // ganze Dashboard. Erst wenn die Navigations-Shell wieder montiert ist, darf über den
        // Drawer-Zustand entschieden werden — sonst arbeitet navigateTo auf einem Element, das gleich
        // wieder ersetzt wird.
        //
        // Als Readiness-Signal taugt dafür nur das `<aside>`-Landmark, nicht der Drawer-Trigger: der
        // trägt `md:hidden` und ist ab dem `md`-Breakpoint nicht Teil des Accessibility-Tree, den
        // `getByRole` auswertet. `toBeAttached()` auf dem Trigger-Locator bleibt dort dauerhaft leer
        // (Button im DOM vorhanden, Locator ohne Treffer) und läuft in den Timeout. Das Landmark wird
        // dagegen von jedem Dashboard (Staff, Client, Gast) auf jedem Viewport montiert; mobil ist es
        // nur per `-translate-x-full` aus dem Viewport verschoben, was es im Tree belässt. Beide
        // Elemente werden im selben React-Commit montiert, unterhalb des `md`-Breakpoints löst sich
        // das Gate also zum identischen Zeitpunkt wie der frühere Trigger-Wait.
        const shell = this.page.getByRole('complementary');
        await expect(shell).toBeAttached({ timeout: 10000 });

        const menuBtn = this.page.getByRole('button', { name: 'Menü öffnen' }).first();

        // Nur unterhalb des `md`-Breakpoints ist der Drawer geschlossen und der Trigger sichtbar; ab
        // `md` fehlt er per `md:hidden` im Accessibility-Tree. Die Entscheidung fällt daher über
        // die echte Viewport-Breite (`md` = 768px, s. Poll unten): mobil wartet der Helper auf
        // den Trigger und öffnet den Drawer vor dem Link-Klick, am Desktop direkt auf den Link.
        //
        // Der Drawer-Zustand wird an `aria-expanded` des Triggers gelesen, nicht an einem
        // Backdrop-Overlay. Ein `fixed inset-0`-Scrim kann den Zustand hier ohnehin nicht
        // belegen: der Drawer ist unterhalb `md` mit `w-full` exakt viewport-breit und ab `md`
        // `md:relative` — ein darunterliegender `z-40`-Scrim hätte auf keinem Viewport eine
        // treffbare Fläche. `aria-expanded` ist der Vertrag, den alle drei Header
        // (GlobalSearchHeader, ManagementDashboard, ClientDashboard) setzen und den
        // client/optin.spec.ts bereits als Zustandsquelle prüft.
        const link = shell
            .getByRole('link', { name: menuText, exact: false })
            .first();

        // #466-CI-Fix: das `isVisible()`-Gate darf NICHT einmalig vor der Poll-Schleife stehen.
        // Nach einer Rückkehr ins Portal (frische Dashboard-Montage) ist der Trigger erst
        // verzögert sichtbar (Lazy-Chunk), während der abseits des Viewports liegende
        // Drawer-Link bereits als "visible" gilt — der Einmal-Check las `false`, die
        // Schleife wurde übersprungen, und `click()` retryte ohne Timeout-Budget bis zum
        // 120-s-Testtimeout auf "element is outside of the viewport" (Trace gaxj@180-184,
        // CI 48968215170 ea-contrast; Probe: Trigger erscheint ~1,5 s nach der Rückkehr).
        // Die Poll-Schleife entscheidet daher über die echte Viewport-Breite: unter `md`
        // muss der Trigger erscheinen und den Drawer öffnen; ab `md` gibt es keinen
        // Drawer und der Link selbst muss sichtbar sein. (Die erste Fassung dieses Fixes
        // verließ sich auf `isVisible()` pro Iteration — der Else-Zweig lief über den
        // off-canvas-Link sofort grün, bevor der Trigger je auftauchte.)
        const isMobileViewport = (this.page.viewportSize()?.width ?? 1024) < 768;
        await expect(async () => {
            if (isMobileViewport) {
                await expect(menuBtn).toBeVisible({ timeout: 2000 });
                if ((await menuBtn.getAttribute('aria-expanded')) !== 'true') {
                    await menuBtn.click({ timeout: 2000 });
                }
                await expect(menuBtn).toHaveAttribute('aria-expanded', 'true', { timeout: 2000 });
            } else {
                await expect(link).toBeVisible({ timeout: 2000 });
            }
        }).toPass({ timeout: 10000 });

        // click() performs its own actionability and scrolling checks. Bounded:
        // an unreachable link must fail here with its call log, not spin
        // against the unbounded default until the test timeout.
        await expect(link).toBeVisible({ timeout: 10000 });
        await link.click({ timeout: 10000 });
    }

    async navigateToClientGalleries() {
        // Client users reach public galleries through discovery, not the staff-only gallery manager.
        await this.navigateTo('Suche & Entdecken');
    }

    async openNewGalleryModal() {
        await this.navigateTo('Galerien & Ordner');
        const btn = this.page.getByRole('button', { name: 'Neue Galerie' });
        await expect(btn).toBeVisible();
        await btn.click();
    }

    async openNewGroupModal() {
        await this.navigateTo('Galerien & Ordner');
        await this.page.getByRole('button', { name: 'Neuer Ordner' }).click();
    }

    async assertNotVerticallyScrollable() {
        const sidebarMenu = this.page.locator('aside .overflow-y-auto').first();
        if (await sidebarMenu.isVisible()) {
            const isScrollable = await sidebarMenu.evaluate((el) => el.scrollHeight > el.clientHeight);
            if (isScrollable) {
                throw new Error('Sidebar ist vertikal scrollbar, obwohl sie es nicht sein sollte.');
            }
        }
    }
}
