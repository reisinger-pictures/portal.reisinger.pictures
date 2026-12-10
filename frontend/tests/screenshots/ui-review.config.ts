// UI-review route manifest — the single source of truth for which pages get
// screenshotted and in which states. Edit this file to add/remove routes; the
// generic spec (ui-screenshots.spec.ts) picks the changes up automatically.
//
// This app is single-brand ("rp"); there is no data-less fixture tenant. Empty
// states are therefore either a genuine empty UI state (no search results) or a
// documented terminal state (invalid invite token) — never faked. Where a truly
// empty state is not reachable without deleting primary-brand data, the route
// documents that in `note` and is captured filled-only (see ui-review skill
// references/harness.md §5).
//
// 2026-12-03 (#238): final run 96 passed / 96 skipped / 0 failed. The skipped
// half is the other project's viewport.

import type { APIRequestContext } from '@playwright/test';
import { SCREENSHOT_OUTPUT_DIR } from './harness';
import { seedEaAssetDocumentPreview, seedEaBookkeeping, seedEaIntakePdf, seedGallery, seedGalleryGroup, seedGalleryWithPhoto, seedNotifiedGallery, seedOpenModelInvite, seedPhotographer, seedRegisteredModel, seedSelectionGallery, seedWorkflowBoards } from './seeds';
import { actionDraftUiRoutes } from './routes.action-drafts';
import { trashUiRoutes } from './routes.trash';
import { identityUiRoutes } from './routes.identity';

export type UiReviewState = 'filled' | 'empty';
export type UiReviewViewport = 'desktop' | 'mobile';
export type UiReviewAuth = 'guest' | 'admin' | 'photographer';

export interface UiReviewSeedContext {
    request: APIRequestContext;
}

/** Resolves dynamic params (ids/tokens) and other seed values at runtime. */
export type UiReviewSeed = (context: UiReviewSeedContext) => Promise<Record<string, unknown>>;

export interface UiReviewNavStep {
    kind: 'goto' | 'fill' | 'click' | 'upload';
    /** `goto`: route pattern; `:param` tokens are resolved from the seed result. */
    path?: string;
    /** `fill`: why this UI step is needed (documentation). */
    reason?: string;
    /** `fill`: label of the input scoped to <main>. */
    label?: string;
    /** `fill`/`upload`: seed key providing the value / the local file path. */
    valueKey?: string;
    /**
     * `click`: locator (scoped to <main>) of the element to activate.
     *
     * Needed for states a route load cannot reach. A dialog is the case: it
     * changes nothing about the URL, so `goto` has nothing to express — the
     * only way in is the button that opens it.
     *
     * `fill`: the `fill` locator, scoped to <main>, that takes precedence over
     * `label`; use it when several controls share an accessible name. On
     * `/admin-models` three controls are called "Suche" (global search input,
     * global search submit button, model filter input), so a label-only step
     * there is a Playwright strict-mode violation.
     *
     * `upload`: the file input scoped to <main>, defaulting to the EA bookings
     * picker `input[aria-label="Datei auswählen"]`. A dialog cannot be reached
     * by URL — the upload is the activation that opens the intake preview.
     */
    target?: string;
    /**
     * `click`: locator that must become visible after the activation (e.g. the
     * dialog itself), so a capture never races the open animation.
     */
    waitFor?: string;
}

export interface UiReviewRoute {
    name: string;
    /** Route pattern; `:param` tokens are resolved from the seed result where used. */
    path: string;
    states: UiReviewState[];
    auth?: UiReviewAuth;
    viewports?: UiReviewViewport[];
    /** Static <title> (defaults to APP_TITLE) — asserted so a foreign dev server
     *  on the port can never be silently screenshotted. */
    expectedTitle?: string;
    note?: string;
    /** Seed per state — only states that need deterministic data define one. */
    seeds?: Partial<Record<UiReviewState, UiReviewSeed>>;
    /** UI steps applied after the initial route load (manifest-driven). */
    nav?: UiReviewNavStep[];
}

export interface UiReviewConfig {
    /** Mirrors `outputDir` in playwright.screenshots.config.ts. */
    outputDir: string;
    routes: UiReviewRoute[];
}

export const uiReviewConfig: UiReviewConfig = {
    outputDir: SCREENSHOT_OUTPUT_DIR,
    routes: [
        // ---- Core smoke probe -------------------------------------------------
        {
            name: 'login',
            path: '/',
            states: ['filled'],
            auth: 'guest',
            note: 'Anonymous landing (SearchView) including the sidebar login form. The app has no dedicated /login route — the form lives in the sidebar and is off-canvas on mobile (open it via the header menu button to review it filled).',
        },
        {
            name: 'dashboard',
            path: '/',
            states: ['filled'],
            auth: 'admin',
            note: 'Admin landing after login (ManagementDashboard, currentView "structure").',
        },
        {
            name: 'ea',
            path: '/steuern',
            states: ['filled'],
            auth: 'admin',
            note: 'Einnahmen Ausgaben Rechnung via its own menu entry: standalone header with company context, year selector, twelve internal tabs, month KPIs and live summary. Reads the brand-scoped bookkeeping API.',
        },
        {
            name: 'ea-buchungen',
            path: '/steuern?bereich=buchungen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Einnahmen Ausgaben Rechnung cockpit: month rail, month KPIs, year overview and the Buchungen tab with three dedicated entry buttons (Ausgabe, Einnahme, Rechnung). No generic booking form.',
        },
        {
            name: 'ea-intake-preview-dialog',
            path: '/steuern?bereich=buchungen',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: async context => ({
                    ...(await seedEaBookkeeping(context.request)),
                    ...(await seedEaIntakePdf(context.request)),
                }),
            },
            // A dialog leaves the URL untouched: the `upload` step is the
            // activation that opens the intake preview on the bookings tab.
            nav: [{
                kind: 'upload',
                target: 'input[aria-label="Datei auswählen"]',
                valueKey: 'intakePdfPath',
                waitFor: '[data-testid="ea-intake-preview-dialog"]',
            }],
            note: 'Upload-Intake-Vorschau (#296/#304) on the Buchungen tab: the A4-portrait preview, the compact metadata row and the sticky target-action bar (Reisekosten, Anlagegut, Einnahme, Ausgabe). The seed shares the EA bookkeeping data with the other EA routes and downloads the app-generated A4 asset-directory PDF into a private temp dir; classification only previews and writes nothing.',
        },
        {
            name: 'ea-ausgabe-dialog',
            path: '/steuern?bereich=buchungen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Dedicated expense dialog: fixed direction, date and receipt required, business share as a 5-%-step number field with live private share.',
            nav: [{kind: 'click', target: 'role=button[name="+ Ausgabe"]', waitFor: 'role=dialog[name="Neue Ausgabe"]'}],
        },
        {
            name: 'ea-buchung-bearbeiten-dialog',
            // The seeded edit row lives in month 5; the default (current) month
            // has no row, so the Bearbeiten action cannot be reached there.
            path: '/steuern?bereich=buchungen&jahr=2026&monat=5',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Edit-booking dialog (#237): four semantic fieldsets in a 1-/2-column grid, the #233 receipt preview and the single named close control (#234). Opened from the first seeded expense row.',
            nav: [{
                kind: 'click',
                target: 'role=button[name="Bearbeiten"] >> nth=0',
                waitFor: 'role=dialog[name="Ausgabe bearbeiten"]',
            }],
        },
        {
            name: 'ea-einnahme-dialog',
            path: '/steuern?bereich=buchungen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Dedicated income dialog: fixed direction, date and receipt required, business share as a 5-%-step number field with live private share.',
            nav: [{kind: 'click', target: 'role=button[name="+ Einnahme"]', waitFor: 'role=dialog[name="Neue Einnahme"]'}],
        },
        {
            name: 'ea-interne-ausgabe-dialog',
            path: '/steuern',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Geführter Dialog für die interne Ausgabe: Datum, Beschreibung, Betrag, Betriebsanteil in 5-%-Schritten und live Privatanteil; erzeugt die Buchung im Hintergrund.',
            nav: [{kind: 'click', target: 'role=button[name="+ Interne Ausgabe"]', waitFor: 'role=dialog[name="Interne Ausgabe erstellen"]'}],
        },
        {
            name: 'ea-anlagen',
            path: '/steuern?bereich=anlagen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Official Anlagenverzeichnis plus the separate Private Güter directory; asset cards (no tables since #387), guided create/edit/Nutzungseinlage-voucher dialogs, GWG section and depreciation projection. The Anlagegruppen (Abrechnungseinheiten) panel is at the end of this tab (#218) — it has no own `bereich` and is therefore reviewed here.',
        },
        {
            name: 'ea-anlage-dialog',
            path: '/steuern?bereich=anlagen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Dedicated asset-create dialog: required master data, 5-%-share with directory boundary, arbitrary purchase date, degressive only for new business goods, and the informational depreciation projection.',
            nav: [{
                kind: 'click',
                target: 'role=button[name="Anlagegut anlegen"] >> nth=0',
                waitFor: 'role=dialog[name="Anlagegut anlegen"]',
            }],
        },
        {
            name: 'ea-anlage-bearbeiten-dialog',
            path: '/steuern?bereich=anlagen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Asset edit dialog (#210): the AfA category is a catalogue select with the stored value selected, no free text, and the same required/error treatment as create. The seeded business asset has no booked year, so Bearbeiten is enabled.',
            nav: [{
                kind: 'click',
                target: 'role=button[name="Bearbeiten"] >> visible=true >> nth=0',
                waitFor: 'role=dialog[name="Anlagegut bearbeiten"]',
            }],
        },
        {
            name: 'ea-nutzungseinlagen',
            path: '/steuern?bereich=nutzungseinlagen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Nutzungseinlagen (0–50 % Betriebsanteil, D-130) as its own Verzeichnis (D-85), with its wide table and receipt column. The plain EA seed leaves this asset without an attached receipt; `ea-asset-beleg-vorschau-dialog` on the same route adds one to exercise the #214 filename button.',
        },
        {
            name: 'ea-einstellungen',
            path: '/steuern?bereich=einstellungen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'EAR settings plus editable per-brand booking kinds for expense and income.',
        },
        {
            name: 'ea-wareneingang',
            path: '/steuern?bereich=wareneingang',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Wareneingang-Tab: Liste der Wareneinkäufe mit Belegnummern und Formular für neue Einträge.',
        },
        {
            name: 'ea-belege',
            path: '/steuern?bereich=belege',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Belege-Tab: privat gespeicherte Belege mit Belegnummer, Größe und Status sowie Upload-Formular.',
        },
        {
            name: 'ea-beleg-vorschau-dialog',
            // The seeded PDF is month 5; the Belege tab filters by month, so
            // the default (current) month would not show its row.
            path: '/steuern?bereich=belege&jahr=2026&monat=5',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            // The dialog is opened from a row, not from the URL. The row is
            // addressed by the seeded file name because a repeated run uploads
            // the same fixed document again, so `nth=0` would be arbitrary.
            nav: [{
                kind: 'click',
                target: 'tr:has-text("ui-review-eigenbeleg.pdf") >> nth=0 >> role=button[name="Vorschau"]',
                waitFor: 'role=dialog[name="Vorschau: ui-review-eigenbeleg.pdf"]',
            }],
            note: 'Beleg-Vorschau (#232) as a dialog from the Belege tab: the seeded PDF preview is the surface the owner asked to distinguish from the "Öffnen" link that leaves the app. The document list is unfiltered by month, so the seeded upload is present on every run. Its twin for #214 opens the same preview from an asset row (see `ea-asset-beleg-vorschau-dialog`).',
        },
        {
            name: 'ea-asset-beleg-vorschau-dialog',
            path: '/steuern?bereich=nutzungseinlagen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaAssetDocumentPreview(context.request)},
            // More than one copy of the seeded PDF can be attached after a
            // repeated run; nth=0 pins the first button deterministically.
            nav: [{
                kind: 'click',
                target: 'role=button[name="ui-review-eigenbeleg.pdf"] >> nth=0',
                waitFor: 'role=dialog[name="Vorschau: ui-review-eigenbeleg.pdf"]',
            }],
            note: 'The asset-side Beleg-Vorschau (#214): the attached receipt used to be a bare filename, now a button opening the same same-origin preview as the Belege tab. The seed attaches the shared PDF to the seeded private asset so the button exists; the dialog name comes from the document file name.',
        },
        {
            name: 'ea-monat',
            path: '/steuern?bereich=monat',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Monat-Tab: Monatsabschluss mit Zeilen E/A/WEB/FR, Summen, Prüfhinweisen mit Lösungswegen, SV/ESt-Block und Stundenbuch.',
        },
        {
            name: 'ea-auswertungen',
            path: '/steuern?bereich=auswertungen',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Auswertungen-Tab: Umsatz, Kosten und Marge je Kunde und Projekt sowie der Monatsverlauf.',
        },
        {
            name: 'ea-antraege',
            path: '/steuern?bereich=antraege',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Anträge-Tab: erfasste Vorgänge mit Status und Formular für neue Anträge.',
        },
        {
            name: 'ea-signatur',
            path: '/steuern?bereich=signatur',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Signatur-Tab: Signaturstatus je Monat mit deutschem Status und Datum, gekennzeichnete Testanbieter und eigener Dialog zum Erfassen einer vorhandenen Signatur.',
        },
        {
            name: 'ea-signatur-dialog',
            path: '/steuern?bereich=signatur',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Signatur-Dialog: dokumentiert eine bereits erfolgte externe Signatur, Anbieter, optionaler Beleg und Notiz; die Belegvollständigkeit bleibt serverseitig erzwungen.',
            nav: [{kind: 'click', target: 'role=button[name="Signatur erfassen"]', waitFor: 'role=dialog[name="Signatur erfassen"]'}],
        },
        {
            // URL from the #206/#207/#208/#209/#212 reports — the deep link the
            // owner used, so the capture reproduces the same month/year state.
            name: 'ea-reisen',
            path: '/steuern?bereich=reisen&jahr=2026&monat=12',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Reisekosten form and Gespeicherte Reisen list (#206–#212): grouping of the many fields, option hints before input, derived business share and the result/save area. Deep-linked to the reported month so the capture is deterministic.',
        },
        {
            name: 'ea-steuer',
            path: '/steuern?bereich=steuer',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Einkommensteuer panel (#219): eleven inputs grouped into four fieldsets (Grundlagen, Einkommen und Lohnsteuer, Pauschalen und Arbeitszimmer, Prognosewerte), with the single "Steuer berechnen" action after all of them, a stale-result warning when inputs change, and the in-panel "Ausfüllhilfe je Kennzahl" above the separate Ausfuellhilfe panel on this tab.',
        },
        {
            name: 'ea-ust',
            path: '/steuern?bereich=ust',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedEaBookkeeping(context.request)},
            note: 'Umsatzsteuer panel (#220): its "Wirtschaftsjahr" line shows the cockpit year passed in from the EA header selector, the seven inputs are grouped into three fieldsets (Zeitraum, Umsatz, IG-Erwerb), and the Kennzahlen/Zahllast table warns when inputs or the year changed.',
        },
        {
            // WF-1: one seeded project with a status change and a Handoff.
            name: 'projects-board',
            path: '/admin-projects',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedWorkflowBoards(context.request)},
            note: 'Projekte-Board (WF-1) mit allen acht Spalten: Anfrage, Angebot, Beauftragt, Rechnung, Bezahlt, Veröffentlicht, Abgeschlossen, Storniert. Zu prüfen: Spaltenüberschriften mit Count-Badges, Kartenlayout und Status-Auswahl. Die geseedete Karte „UIReview Workflow Projekt“ wurde von Anfrage auf Angebot verschoben und per Handoff in den Foto-Track übernommen — sie zeigt daher den grünen Badge „Übernommen“ statt der Handoff-Schaltfläche; die Chronik selbst ist erst im Detail-Dialog sichtbar.',
        },
        {
            // WF-1: same seed, other track. Admin auth because the items were
            // created in the admin session; a photographer only sees items it
            // owns or is assigned to.
            name: 'production-board',
            path: '/boards?tab=production',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedWorkflowBoards(context.request)},
            note: 'Bildbearbeitungs-Board (WF-1) mit allen sechs Spalten, darunter neu „Nicht importiert“, gefolgt von Importiert, Culling, Bearbeitung, Exportiert und Abgebrochen. Zu prüfen: Spaltenüberschriften mit Counts, der Status-Auswahl und den Karten (Titel, Bilderzähler, Zuständigkeit). Die geseedete Karte „UIReview Workflow Auftrag“ liegt in Importiert (der Schritt Nicht importiert → Importiert steht in ihrer Chronik); Kundendaten wie Name, E-Mail oder Preis dürfen auf diesem Board nicht erscheinen.',
        },
        {
            name: 'settings',
            path: '/settings',
            states: ['filled'],
            auth: 'admin',
            note: 'ManagementSettingsView (Einstellungen).',
        },

        // ---- MCP self-service (D-139 / #326) ---------------------------------
        {
            name: 'mcp-access',
            path: '/mcp',
            states: ['filled'],
            auth: 'admin',
            note: 'Self-Service-Seite für MCP-Zugänge: Erstellungsformular mit gruppierten Berechtigungs-Checkboxen und TTL-Auswahl sowie die Liste eigener Zugänge (leer, solange keiner erstellt wurde). Das Secret erscheint nur bei der Erstellung einmal; die URL kann über „URL anzeigen“ pro Zeile erneut abgerufen werden. Jeder Abruf wird protokolliert und rotiert das Secret nicht; der Dialog liegt innerhalb von <main>. Für jeden angemeldeten Nutzer erreichbar.',
        },
        {
            name: 'mcp-access-create-result',
            path: '/mcp',
            states: ['filled'],
            auth: 'admin',
            seeds: { filled: async () => ({ mcpTokenName: 'UIReview MCP Zugang' }) },
            nav: [
                {
                    kind: 'fill',
                    target: 'input[name="name"]',
                    valueKey: 'mcpTokenName',
                    reason: 'The name field is a controlled form value, so the seed must be typed into it before the create button can submit.',
                },
                { kind: 'click', target: '[data-testid="mcp-permission-search.read"]' },
                {
                    kind: 'click',
                    target: 'role=button[name="Zugang erstellen"]',
                    waitFor: '[data-testid="mcp-create-result"]',
                },
            ],
            note: 'Die Ergebniskarte direkt nach dem Erstellen: URL und Secret als auswählbarer Code, Copy-Button und der Warnhinweis, dass die URL wie ein Passwort zu behandeln ist. Das Secret selbst ist nur hier einmal sichtbar; die URL lässt sich später über „URL anzeigen“ in der Zugangsliste erneut abrufen (protokolliert, ohne Rotation). Der Seed legt einen echten Zugang an.',
        },
        {
            name: 'mcp-access-reveal-result',
            path: '/mcp',
            states: ['filled'],
            auth: 'admin',
            seeds: { filled: async () => ({ mcpTokenName: `UIReview MCP Reveal ${Date.now().toString(36)}` }) },
            nav: [
                {
                    kind: 'fill',
                    target: 'input[name="name"]',
                    valueKey: 'mcpTokenName',
                    reason: 'The name field is a controlled form value, so the seed must be typed into it before the create button can submit.',
                },
                { kind: 'click', target: '[data-testid="mcp-permission-search.read"]' },
                {
                    kind: 'click',
                    target: 'role=button[name="Zugang erstellen"]',
                    waitFor: '[data-testid="mcp-create-result"]',
                },
                {
                    // `{mcpTokenName}` is substituted from the seed result: the
                    // access list keeps tokens from earlier runs, so a fixed
                    // label would match several rows and fail strict mode.
                    kind: 'click',
                    target: '[data-testid="mcp-token-row"]:has-text("{mcpTokenName}") >> button:has-text("URL anzeigen")',
                    waitFor: '[data-testid="mcp-reveal-dialog"]',
                },
            ],
            note: 'Der protokollierte URL-Abruf: Nach dem Erstellen eines echten Zugangs öffnet „URL anzeigen“ in dessen Zeile den Dialog innerhalb von <main>. Zu prüfen: die erneut angezeigte URL als auswählbarer Code (mcp-revealed-url), der Hinweis, dass dieser Abruf protokolliert wurde, und die Copy-Aktion. Das Secret bleibt unverändert und wird nicht rotiert.',
        },
        {
            name: 'mcp-access-edit-dialog',
            path: '/mcp',
            states: ['filled'],
            auth: 'admin',
            seeds: { filled: async () => ({ mcpTokenName: `UIReview MCP Edit ${Date.now().toString(36)}` }) },
            nav: [
                {
                    kind: 'fill',
                    target: 'input[name="name"]',
                    valueKey: 'mcpTokenName',
                    reason: 'The name field is a controlled form value, so the seed must be typed into it before the create button can submit.',
                },
                { kind: 'click', target: '[data-testid="mcp-permission-search.read"]' },
                {
                    kind: 'click',
                    target: 'role=button[name="Zugang erstellen"]',
                    waitFor: '[data-testid="mcp-create-result"]',
                },
                { kind: 'click', target: 'role=button[name="Verstanden, ausblenden"]' },
                {
                    kind: 'click',
                    target: '[data-testid="mcp-token-row"]:has-text("{mcpTokenName}") >> button:has-text("Bearbeiten")',
                    waitFor: 'role=dialog',
                },
            ],
            note: 'Bearbeiten-Dialog der MCP-Berechtigungen (#360): dieselbe Auswahlkomponente wie beim Anlegen, mit „Alle Berechtigungen“, einer Checkbox je Anzeigegruppe, gemischtem Zustand bei Teilauswahl und den Zählern (oben Berechtigungen/Tools, pro Gruppe Tools). Zu prüfen: Dialoghöhe und Scrollverhalten bei langer Gruppenliste, eindeutige DOM-IDs gegenüber dem Formular im Hintergrund, deutsche Labels, keine Token-URL oder Secret im Dialog.',
        },
        {
            name: 'mcp-usage',
            path: '/management/mcp-usage',
            states: ['filled'],
            auth: 'admin',
            note: 'Super-Admin-Auswertung der MCP-Nutzung: Zeitraum-Auswahl und kompakte Tabelle mit Nutzer, Zugang, Aufrufzahl, letzter Nutzung (deutsche Relativzeit) und Top-Tool. Roh-IP-Adressen erscheinen bewusst nicht.',
        },

        // ---- Model registration ----------------------------------------------
        {
            name: 'model-registration-public',
            path: '/model-registrierung/:token',
            states: ['filled', 'empty'],
            auth: 'guest',
            seeds: {
                filled: context => seedOpenModelInvite(context.request),
                // Unknown token → the terminal error page ("Einladung nicht gefunden").
                empty: async () => ({ token: 'ui-review-unbekannter-token' }),
            },
            note: 'Public one-time invite link. filled = valid open invite (questionnaire form). empty = unknown token → error page (not a data-empty form).',
        },
        // `/admin-model-invites` redirects to `/admin-models`; the invite form is
        // a modal opened by a button click, which the manifest's nav steps
        // (`goto`/`fill`) cannot trigger — covered by the E2E dialog test instead.
        // ---- Kamera / FTP (neue Oberflaechen) --------------------------------
        {
            name: 'photographer-dashboard',
            path: '/',
            states: ['filled'],
            auth: 'photographer',
            seeds: {
                filled: context => seedPhotographer(context.request),
            },
            note: 'Photographer landing: the FTP inbox with the camera connection table, the credentials button, the account status and the button that opens the setup guide dialog. Photographer-only, so the admin login cannot reach it.',
        },
        {
            // A dialog changes nothing about the URL, so it is only reachable by
            // activation — the `click` nav step exists for exactly this case.
            name: 'photographer-guide-dialog',
            path: '/',
            states: ['filled'],
            auth: 'photographer',
            seeds: {
                filled: context => seedPhotographer(context.request),
            },
            nav: [
                { kind: 'click', target: 'button:has-text("Anleitung öffnen")', waitFor: '[role="dialog"]' },
            ],
            note: 'The camera setup guide as a dialog. Captured because the dialog is the surface the owner asked for and a route load cannot reach it.',
        },
        {
            name: 'admin-models',
            path: '/admin-models',
            states: ['filled', 'empty'],
            auth: 'admin',
            seeds: {
                filled: context => seedRegisteredModel(context.request),
                empty: async () => ({ q: 'ui-review-kein-treffer' }),
            },
            nav: [
                {
                    kind: 'fill',
                    label: 'Suche',
                    // Disambiguator: three controls on this page carry the
                    // accessible name "Suche" (global search input, global
                    // search submit button, model filter input), so the label
                    // alone is a strict-mode violation.
                    target: '#model-filter-q',
                    valueKey: 'q',
                    reason: 'The Models search filters React state, not the URL — the seed value must be typed into the "Suche" input for a deterministic filled/empty table.',
                },
            ],
            note: 'filled = one model registered through the public API (search filters to its unique first name). empty = a search term without matches → EmptyState "Keine Models gefunden".',
        },

        // ---- Dialoge (nur per Klick erreichbar) --------------------------------
        // Like `photographer-guide-dialog` above: a dialog changes nothing about
        // the URL, so each entry needs a `click` nav step to be reachable.
        {
            // Flow: an admin prices a package with the calculator before writing
            // a manual invoice.
            name: 'shooting-calculator-dialog',
            path: '/admin-manual-invoice',
            states: ['filled'],
            auth: 'admin',
            nav: [
                {
                    kind: 'click',
                    target: 'role=button[name="Paket-Kalkulator"]',
                    waitFor: 'role=dialog[name="Standard Tarif Rechner"]',
                },
            ],
            note: 'The package calculator as a dialog on the manual-invoice page. The dialog is named "Standard Tarif Rechner" because the calculator opens in its default mode.',
        },
        {
            // Flow: a photographer creates a new photo job from the production
            // board.
            name: 'photo-job-dialog',
            path: '/boards?tab=production',
            states: ['filled'],
            auth: 'photographer',
            seeds: {
                filled: context => seedPhotographer(context.request),
            },
            nav: [
                // One "Neuer Auftrag" button is rendered per production column,
                // so the name alone matches all of them (strict-mode
                // violation). `nth=0` pins the first column deterministically —
                // which is also the board's default status
                // (`defaultStatus = columns[0].status`).
                { kind: 'click', target: 'role=button[name="Neuer Auftrag"] >> nth=0', waitFor: 'role=dialog[name="Neuen Auftrag anlegen"]' },
            ],
            note: 'The new photo-job form as a dialog. The trigger is an icon-only button whose accessible name comes from its title, hence the role/name locator.',
        },
        {
            // Flow: an admin opens the seeded project card's detail dialog.
            name: 'project-detail-dialog-chronik',
            path: '/admin-projects',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedWorkflowBoards(context.request)},
            nav: [{
                // Several cards exist on a shared dev backend; the stable seed
                // name plus nth=0 pins the seeded one deterministically.
                kind: 'click',
                target: '[data-testid="kanban-card"]:has-text("UIReview Workflow Projekt") >> nth=0 >> role=button[name="Details"]',
                waitFor: '[data-testid="workflow-event-history"]',
            }],
            note: 'Detail-Dialog der geseedeten Projektkarte (WF-1): Kundendaten und Statusfelder oben, darunter die Chronik. Zu prüfen: der Eintrag „Projekt · Anfrage → Angebot“ mit Benutzername und UTC-Zeitstempel, die deutsche Statusbezeichnung und dass die Chronik erst nach dem Seed-Statuswechsel erscheint. Der Handoff hat zusätzlich den Badge „Übernommen“ auf der Karte erzeugt, aber keinen Projekt-Chronik-Eintrag.',
        },
        {
            // Flow: an admin opens the seeded photo job's detail dialog. Same
            // auth choice as `production-board`: the seed uses the admin session.
            name: 'photo-detail-dialog-chronik',
            path: '/boards?tab=production',
            states: ['filled'],
            auth: 'admin',
            seeds: {filled: context => seedWorkflowBoards(context.request)},
            nav: [{
                kind: 'click',
                target: '[data-testid="kanban-card"]:has-text("UIReview Workflow Auftrag") >> nth=0 >> role=button[name="Details"]',
                waitFor: '[data-testid="workflow-event-history"]',
            }],
            note: 'Detail-Dialog des geseedeten Foto-Auftrags (WF-1): Titel, Lightroom-Katalog, Zielgalerie, Bilderzähler, Zuständigkeit, Status und Notiz, darunter die Chronik mit „Bildbearbeitung · Nicht importiert → Importiert“. Zu prüfen: deutsche Statusnamen, Benutzer und UTC-Zeitstempel in der Chronik und dass der Foto-Dialog keine Kundendaten des gemeinsamen Workflow-Items (Kundenname, E-Mail, Telefon, Preis) enthält.',
        },
        {
            // Flow: an admin switches to the Volume-Pricing tab and creates a
            // new preset.
            name: 'volume-preset-dialog',
            path: '/settings',
            states: ['filled'],
            auth: 'admin',
            nav: [
                { kind: 'click', target: 'label.tab:has-text("Volume-Pricing")', waitFor: 'role=button[name="Neues Preset"]' },
                { kind: 'click', target: 'role=button[name="Neues Preset"]', waitFor: 'role=dialog[name="Neues Volume-Preset"]' },
            ],
            note: 'The new volume preset as a dialog. The Volume-Pricing tab is not the default, so the first step activates the tab that the second step acts on.',
        },
        {
            // Flow: an admin searches the seeded model and opens its detail
            // dialog.
            name: 'model-detail-dialog',
            path: '/admin-models',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: context => seedRegisteredModel(context.request),
            },
            nav: [
                {
                    kind: 'fill',
                    label: 'Suche',
                    // Same disambiguator as `admin-models` above — same page,
                    // same three "Suche" controls.
                    target: '#model-filter-q',
                    valueKey: 'q',
                    reason: 'The Models search filters React state, not the URL — the seed value must be typed into the "Suche" input for a deterministic filled/empty table.',
                },
                { kind: 'click', target: 'role=button[name*="UIReview"]', waitFor: 'role=dialog' },
            ],
            note: 'The detail dialog of the seeded model. The search step is copied from `admin-models` above so the table shows that single model. Only `role=dialog` is asserted: the dialog\'s accessible name is the model\'s display name, which the harness cannot substitute.',
        },
        {
            // Flow: an admin opens the KI metadata editor of a delivery gallery.
            name: 'gallery-ai-batch-edit-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                // The dialog maps one row per photo. `seedGallery` alone would
                // open it with no rows, so this adds one photo to that gallery.
                filled: context => seedGalleryWithPhoto(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="KI Beschriftung"]', waitFor: 'role=dialog[name="KI Beschriftung"]' },
            ],
            note: 'KI-Batch-Edit (#224) as a dialog on one seeded delivery gallery with a photo. The trigger sits on the same action row as the other gallery dialogs but is photographer-gated and hidden only when AI is reported as unconfigured; the harness backend runs with AI disabled, which reports it as configured. The seeded photo gives the caption row its real layout.',
        },
        {
            // Flow: an admin assigns the photographers of a delivery gallery to
            // an existing group of the organisation.
            name: 'gallery-photographer-team-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: context => seedGallery(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="Fotografen..."]', waitFor: 'role=dialog[name="Fotografen-Team"]' },
            ],
            note: 'The photographer team of one seeded delivery gallery as a dialog. A gallery has to exist for a dialog scoped to it, so this is the reference entry for the other gallery dialogs: everything else on this action row (Vorgaben, Zugriff, Einladungslink, E-Mail senden) reuses this seed and this route unchanged. Two exceptions: "Bewertungen..." only renders for a selection gallery and needs its own seed, and "KI Beschriftung" needs a photo in the gallery so its per-image rows are not empty. The action row is photographer-gated, which the admin login satisfies because the E2E admin carries every role.',
        },
        {
            // Flow: an admin grants a registered user access to the gallery
            // instead of publishing it.
            name: 'gallery-access-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: context => seedGallery(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="Zugriff..."]', waitFor: 'role=dialog[name="Nutzer-Zugriff verwalten"]' },
            ],
            note: 'The per-user access list of one seeded delivery gallery as a dialog. This trigger is NOT gallery-type-gated: it only needs `onOpenAccess`, which ManagementGalleryView passes whenever `isAdmin` is true — so the delivery seed of `gallery-photographer-team-dialog` is reused unchanged. Because the dialog lists the brand users with a search field, it is captured filled on its first render rather than in an empty state.',
        },
        {
            // Flow: an admin issues a client invite link for the gallery.
            name: 'gallery-invite-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: context => seedGallery(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="Einladungslink..."]', waitFor: 'role=dialog[name="Einladungen verwalten"]' },
            ],
            note: 'The invite management of one seeded delivery gallery as a dialog. This trigger is not gallery-type-gated either — it is the one action on the row that renders for every gallery type, so the delivery seed is reused unchanged. The dialog is captured before a link is generated, so its generated-link field and the invite list are still empty.',
        },
        {
            // Flow: an admin sets the metadata defaults that are applied to
            // every photo of the gallery.
            name: 'gallery-metadata-defaults-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: context => seedGallery(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="Vorgaben..."]', waitFor: 'role=dialog[name="Metadaten-Vorgaben"]' },
            ],
            note: 'The metadata defaults of one seeded delivery gallery as a dialog. This trigger IS gallery-type-gated: ManagementGalleryActions renders "Vorgaben..." only for `gallery.type === "delivery"`, which is why this entry reuses the delivery seed and would show no button at all on the selection gallery.',
        },
        {
            // Flow: a photographer checks which client rated which photo of a
            // selection gallery and blocks the gallery once the rating is done.
            name: 'gallery-rating-status-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                // The second seed — the ONLY trigger on the action row that a
                // delivery gallery cannot satisfy.
                filled: context => seedSelectionGallery(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="Bewertungen..."]', waitFor: 'role=dialog[name="Bewertungen & Status"]' },
            ],
            note: 'The rating and blocking status of one seeded selection gallery as a dialog. This trigger is the inverse of "Vorgaben...": ManagementGalleryActions renders "Bewertungen..." only for `gallery.type === "selection"`, so it needs its own seed — on the delivery gallery of the entries above the button does not exist. The seeded selection gallery has no photos and no ratings, so the capture shows the empty ratings table; the blocking controls appear per rated photo.',
        },
        {
            // Flow: an admin writes a custom mail to everyone on the gallery
            // who opted in to notifications.
            name: 'gallery-email-composer-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                // The ONLY action on the row that is gated on data, not on a
                // role or a gallery type: `canSendMail = notified_count > 0`
                // (ManagementGalleryView.tsx:89), so the button renders
                // disabled until a recipient has opted in. The seed therefore
                // reuses the delivery gallery and ADDS an opted-in client.
                filled: context => seedNotifiedGallery(context.request),
            },
            nav: [
                { kind: 'click', target: 'role=button[name="E-Mail senden..."]', waitFor: 'role=dialog[name="Nachricht an Kunden senden"]' },
            ],
            note: 'The custom-mail composer of one seeded delivery gallery as a dialog. This is the one trigger on the action row whose enabled state depends on seeded DATA rather than on a role or a gallery type: it is disabled while `notified_count` is 0, which is why this entry needs `seedNotifiedGallery` (a client that opted in) and not the plain delivery seed — on that one the click would hang on a disabled button. The dialog is captured before sending, so it shows the default subject/body with the `{user_name}` / `{gallery_name}` / `{link}` variables unexpanded.',
        },
        {
            // Flow: an admin opens the gallery settings to change its type,
            // visibility, licensing mode or folder.
            name: 'gallery-edit-dialog',
            path: '/galleries/:slug',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                filled: context => seedGallery(context.request),
            },
            nav: [
                // The heading pencil is icon-only, so its accessible name comes
                // from the daisyUI `data-tip` — a role/name locator cannot match
                // it. The tooltip attribute is unique in the app (only
                // ManagementGalleryView.tsx:81 carries it).
                { kind: 'click', target: 'button[data-tip="Galerie bearbeiten"]', waitFor: 'role=dialog[name="Galerie bearbeiten"]' },
            ],
            note: 'The gallery settings form of one seeded delivery gallery as a dialog, opened from the pencil next to the gallery title. Not the same trigger as the action-row dialogs: it is the heading pencil, gated on `isPhotographer` (which the harness admin satisfies), and it mounts the SAME `GalleryModal` that the dashboard\'s "Neue Galerie" button opens — the dialog is named "Galerie bearbeiten" here and "Neue Galerie" there, because GalleryModal picks the title from `editingGallery` (GalleryModal.tsx:172). The dialog\'s accessible name therefore happens to equal the tooltip, which is why it is still read from the component rather than assumed.',
        },
        {
            // Flow: an admin creates a reusable text snippet from the admin list.
            name: 'text-snippet-dialog',
            path: '/admin-snippets',
            states: ['filled'],
            auth: 'admin',
            nav: [
                // `name*=` because the button's text is "+ Neuer Baustein"; a
                // plain `name=` would have to reproduce the leading plus.
                { kind: 'click', target: 'role=button[name*="Neuer Baustein"]', waitFor: 'role=dialog[name="Neuen Textbaustein anlegen"]' },
            ],
            note: 'TextSnippet (#225) as a dialog. The route loads the snippet list first, so the dialog is judged over the real list surface; no seed is needed because the create form is deliberately empty. The name differs from the button label because ModalDialogShell names the dialog after the form action.',
        },
        {
            // Flow: an admin opens the meta-gallery settings from the heading
            // pencil of the meta-gallery page.
            name: 'meta-gallery-edit-dialog',
            path: '/meta/:id',
            states: ['filled'],
            auth: 'admin',
            seeds: {
                // The gallery-group seed: the meta-gallery route is addressed by
                // the group's id, not by a gallery slug.
                filled: context => seedGalleryGroup(context.request),
            },
            nav: [
                { kind: 'click', target: 'button[data-tip="Meta-Galerie bearbeiten"]', waitFor: 'role=dialog[name="Meta-Galerie bearbeiten"]' },
            ],
            note: 'The meta-gallery (folder) settings form as a dialog on the meta-gallery page. This is the group-level twin of `gallery-edit-dialog` and it lives on a DIFFERENT route: `/meta/:id` (App.tsx:106), where the id is the gallery group\'s primary id — not a `/galleries/*` slug, which the gallery route reads out of a splat. The trigger is the same icon-only heading pencil, gated on `isAdmin`, and the route mounts `GalleryModals` with `editingGroup={group}` (ManagementMetaGalleryView.tsx:227), so `GalleryGroupModal` renders its editing title "Meta-Galerie bearbeiten" (GalleryGroupModal.tsx:131) and its delete button. The seeded group has no child galleries, so the capture shows an empty meta-gallery behind the dialog.',
        },
        ...actionDraftUiRoutes,
        ...trashUiRoutes,
        ...identityUiRoutes,
    ],
};

export const routes = uiReviewConfig.routes;
