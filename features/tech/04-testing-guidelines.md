---
domain: technical
topic: testing-guidelines
status: active
---

# Technical Concept: Testing Guidelines

* **Internal route-mock ban (STRICT):** Primary E2E flows must use the real internal API and prove the actual system integration. `page.route`/`route.fulfill` for any internal `/api/*` endpoint—including CRUD, authentication/authorization, status/failure fixtures, and configuration responses—is forbidden. Use a real backend/test fixture or a component/integration test for those states.
  * **External boundary exception:** A provider/widget or proxy for an unavailable external service (for example Turnstile or an explicitly documented AI proxy) may be stubbed when the boundary and dummy values are documented. External stubs must not seed application storage or replace the internal application contract.
* **Golden Rule (Features First):** Der `features/`-Ordner ist die primäre Wissensbasis. Jede neue Logik muss dort im Soll-Zustand dokumentiert werden, bevor sie implementiert wird. Der Ordner ist bei jeder Änderung aktuell zu halten.

## 1. Testing Rules (UI-FIRST) & Philosophy
* **No Test-Environment Checks in Production (STRICT):** Production code must never alter its behavior based on test environments (e.g., checking `navigator.userAgent.includes('Playwright')`). Tests must validate the genuine application behavior. If tests flake due to realistic features (like `revalidateOnFocus`), fix the test assertions, do not cripple the application UX.
* **No Shared State / No New Serial Suites (STRICT):** Tests must be isolated and must not depend on state from another `test()` block. New suites must not use `test.describe.configure({ mode: 'serial' })` (or an equivalent serial mode); combine dependent steps into one cohesive test or make setup independent. The existing board/settings regression suites remain a known exception: four suites use serial mode, and the dedicated CI selection also isolates the global billing-details suite. See `features/e2e-test-strategy.md` for the current file list. Do not copy this exception; its isolation/refactoring work is tracked separately.
* **UI-First Synchronization (MANDATORY):**
  * Prefer `expect(locator).toBeVisible({ timeout: 15000 })` for simple UI updates.
  * Prefer `await expect(async () => { ... }).toPass()` for complex SWR/React state transitions where multiple re-renders occur.
  * `page.waitForResponse()` ist **ausnahmsweise erlaubt**, wenn eine Aktion keine sichtbare UI-Änderung erzeugt (z.B. Hintergrund-API-Calls beim Checkout, Locations-Suche). Der Response darf jedoch **nicht** zur Statuscode-Assertion verwendet werden — die Validierung muss immer über die sichtbare UI erfolgen. Die Nutzung muss im Test-Kommentar begründet werden.
* **No `page.goto` for SPA Navigation (STRICT):** Nach erfolgreichem Login MUSS die Seitennavigation ausschließlich über `sidebar.navigateTo()` (SPA Client-Side Routing), UI-Klicks oder API-Aufrufe erfolgen. `page.goto()` ist nur für einen initialen Seitenaufruf vor dem Login, externe URLs (Invite-/Magic-/Reset-Links), Route-Guard-/Brand-Isolations-Tests, Redirect-Simulationen des Zahlungsanbieters und echte Persistenz-Roundtrips erlaubt. Für Persistenz ist `page.reload()` dem `page.goto()` vorzuziehen.
* **LocalStorage injection is forbidden (STRICT):** Do not write application state or `localStorage` with `page.evaluate()` or `addInitScript`, and do not use `page.goto()` to bootstrap injected state. Use the real login/navigation/form flow or the API-based `E2ESessionHelper` setup instead. A documented external-provider widget stub (for example Turnstile) is a separate mocking exception and must not seed application storage.
* **Pragmatische Reload Policy (Asynchronous Processes):** Generell sollte `page.reload()` vermieden werden, um direktes UI-State-Management (z.B. SWR Mutations nach dem Erstellen einer Entität) zu testen.
  * **Ausnahme:** Bei unabhängigen, zeitversetzten oder entkoppelten serverseitigen Prozessen (z. B. das Aktualisieren eines "E-Mail senden"-Buttons, weil ein anderer Nutzer sich im Hintergrund in die Empfängerliste eingetragen hat) ist `page.reload()` oder erneutes Hin-Navigieren ausdrücklich **erlaubt**. In solchen Fällen spiegelt das Neuladen das natürliche Nutzerverhalten wider.
* **Fail-Fast and retry budget:** The current Playwright config uses `maxFailures: 10` in CI and `0` locally; it does not stop after two failures. Playwright itself retries each CI test up to two times, while an agent gets at most three fix attempts for a failing test. After three unsuccessful fix attempts, stop and return an analysis to the user instead of looping.
* **No `force: true` in Playwright:** Bypassing actionability checks defeats the purpose of E2E tests. If Playwright cannot click an element naturally, a human probably can't either. Always wait for elements to become stable and uncovered (e.g., wait for animations to finish or modals to close via `toBeHidden()`) instead of forcing clicks.
* **No Try-Catch Anti-Pattern:** Never mask failing tests by wrapping production code or assertions in `try-catch` blocks purely to pass a test. Exceptions must bubble up and fail the test clearly.
* **Single Reason to Fail (SRP):** Tests (PHPUnit & Playwright) MUST focus on a single behavior. Avoid monolithic 20-step tests.
* **Semantic Scoping & Landmarks (REQUIRED):** Um "Strict Mode Violations" zu vermeiden (z.B. wenn ein Passwort-Feld sowohl in der Sidebar als auch im Hauptinhalt existiert), MÜSSEN Locators über semantische HTML-Landmarks eingeschränkt werden. Nutze bevorzugt `page.locator('main').locator(...)` anstatt dich auf wechselnde Utility-CSS-Klassen (wie `.input-warning`) zu verlassen.
* **User-Facing Locators (REQUIRED):**
  * Avoid technical selectors (CSS class, ID) if possible.
  * Use role-based locators: `page.getByRole('button', { name: 'Login' })`.
  * Use text-based locators: `page.getByText('Success')`.
  * This ensures tests remain stable against layout changes and verify accessibility.
* **Web-First Assertions:**
  * Use `expect(locator).toBeVisible()` or `expect(locator).toHaveText()` instead of generic `expect(await locator.isVisible()).toBe(true)`.
  * Web-first assertions automatically retry until the condition is met or a timeout occurs.
* **Lazy Loading & Viewports (Mobile):** Bilder mit `loading="lazy"` werden in E2E-Tests auf mobilen Viewports oft nicht geladen, wenn sie sich außerhalb des initialen Sichtbereichs befinden. Bevor Bildeigenschaften (wie `naturalWidth`) geprüft werden, MUSS das Element zwingend mit `scrollIntoViewIfNeeded()` in den Viewport geholt werden, um den Netzwerk-Download des Browsers zu erzwingen.

## 2. E2E Tests (Playwright)

- **Playwright tag:** Playwright uses the singular test option `{ tag: ['@smoke', '@feature:<name>'] }` (or a single tag string). `tags` is not a valid test option. New E2E tests must carry at least one functional tag (`@smoke`, `@regression`, or `@feature:<name>`); device-specific coverage uses `@mobile` in addition to that functional tag.
- **Selection:** Run a subset with `pnpm test:e2e:smoke` or
  `pnpm test:e2e:grep @feature:<name>`. A feature grep is not a reason to run
  untagged tests; untagged legacy tests remain part of the full suite only.
- **Trace Viewer & Debugging:** CI never records or uploads Playwright traces, reports, screenshots, videos, or `test-results`, because browser storage and request data can contain credentials or PII. For local debugging, opt in with `PW_TRACE=1` and inspect the trace/report only on the local machine (`npx playwright show-report`).
- **Test Parallelism & Isolation (CRITICAL):** The default local E2E setup is the isolated backend from `scripts/e2e-up.sh` with the PostgreSQL test service from `docker-compose.test.yml` (`portal_db_test`, host port `5433`); CI uses its own PostgreSQL service and database. Tests MUST be isolated and non-destructive and must never be pointed at the developer's working `portal_db`.
  - **Bounded Meilisearch readiness (CR-TEST-012):** The local Compose harness and every CI job with live Scout access (backend PHPUnit and E2E) MUST invoke `scripts/wait-for-meilisearch.sh` before Scout operations. The helper validates positive bounded intervals (total wait at most 300 seconds, retry interval at most 30 seconds, and each HTTP request at most 30 seconds), caps the request and sleep to the remaining wall-clock deadline, and fails setup when the health endpoint does not become available. The E2E job uses the service DNS endpoint `http://meilisearch:7700/health`; the host-networked backend and local Compose harness use `http://127.0.0.1:7701/health`, and the local harness prints Compose diagnostics after a bounded failure.
  - Never share or hardcode specific user emails, gallery names, or order IDs.
  - Always use highly dynamic identifiers (e.g., `Math.random().toString(36)`).
  - Cross-contamination between parallel tests will cause flaky CI pipelines and false positives.
- **Page Object Model (POM):** Do not duplicate Playwright logic. Use provided helper classes (e.g., `ModalHelper`, `SidebarHelper`).
- **Mobile-First Validation:** E2E tests must be explicitly executed against mobile viewports to verify touch targets and z-index issues.

## 3. Backend Tests (PHPUnit)
- **SQLite test harness pragma:** Only the test bootstrap (`Tests\TestCase::createApplication()`) sets `PRAGMA legacy_alter_table = ON` on an explicitly selected SQLite connection, so fresh local/test migrations can rebuild `contract_signers` beside the V039 triggers while production stays on PostgreSQL. The application provider never runs SQLite PRAGMAs.
- **Negative Testing (IDOR):** Jeder Endpunkt, der auf eine spezifische Ressource zugreift (Galerie, Foto, Download), MUSS explizit mit einem unberechtigten Nutzer getestet werden (Insecure Direct Object Reference Protection). Es muss zwingend ein 403 (Forbidden) oder 404 (Not Found) Statuscode erwartet werden.
- **API Resources (Leak Prevention):** In PHPUnit, do not just check HTTP status codes. Always assert the JSON response structure (`assertJsonStructure` or `assertJsonMissing`) to ensure no unintended fields (e.g., `password_hash`) are leaked.
- **Email & Link Integrity:**
  - Deterministic queue/mail fault-injection tests MAY use `Mail::fake()` or a
    narrowly scoped mail-factory double to assert enqueue counts, transaction
    rollback, duplicate-claim suppression, and retry behavior. These tests do
    not prove SMTP delivery and must not be described as delivery evidence.
  - Delivery/integration evidence MUST use the real local Mailpit API. The
    required PHPUnit coverage includes at least one checkout/invoice path that
    reaches Mailpit and a link/HTML assertion where applicable. Mailpit is an
    environment dependency; if unavailable, report the exact connection limit
    and keep the deterministic fault-injection tests as the code-level proof.
  - Tests MUST parse the HTML body of the email, extract generated action links
    (e.g., Magic Links), and confirm that navigating to these links resolves
    successfully (HTTP 200).

## 3a. Backend test groups — smoke and feature runs

`php artisan test` is the backend quality gate and stays the gate before a deployment. Two narrower runs exist for the daily loop; neither replaces the full suite.

**The `smoke` group** is a small, deliberately chosen set of **existing** tests tagged `#[Group('smoke')]` on the single test method (the same PHPUnit attribute the `mailpit` group uses). It covers the critical paths whose breakage means "do not continue": the access/authorization path (`AuthorizationService`, org scope, brand filter, group chain), the notification subscriptions (gallery/group opt-in and their repair commands), the FTP import path (inbox importer and event chain), the model file path (store, encryption, image budget, contact sheet), and the order/payout path (checkout, money fields in cents, ZIP). Seventeen of the nineteen tagged methods live in `tests/Feature`; two (`PersistedMoneyTest`, `CleanRoomParityTest`) live in `tests/Unit`. The parity method is data-driven, so the group runs 63 cases.

- A tag is an addition to a test: it never adds a test method and never changes an assertion.
- Every tagged test asserts real behaviour; a skipped or assertion-free test does not belong.
- A tagged test that turns flaky is removed from the group and reported — never retried into it.
- `composer test:smoke` pins the Scout `collection` driver and the `array` mailer, so it needs neither Meilisearch nor Mailpit. Plain `php artisan test --group=smoke` uses the `phpunit.xml` environment (`meilisearch`/`smtp`) and needs both.
- The group is a **3-second sanity subset**: green proves the critical paths and nothing about untagged tests.

**The Feature-only run** carries feature work: `composer test:feature` (with `config:clear` in front) or `php artisan test --parallel --testsuite=Feature`. It runs `tests/Feature` only, so no `tests/Unit` coverage; each ParaTest worker gets its own PostgreSQL database. The full `php artisan test` runs both suites and is the only run that covers everything.

**Local services for the full suite:** Meilisearch `127.0.0.1:7701` (the `search` container of the local Docker stack) and Mailpit on `127.0.0.1:1025` SMTP / `127.0.0.1:8025` API. Mailpit is not part of `docker-compose.test.yml`; it is a separate process (`brew install mailpit`) or any container binding those ports. CI starts both as workflow services. If the Docker daemon is down, mail and search tests fail with connection errors (`cURL error 7`, `TransportException`) — environmental, not defects. Measured 2026-10-21 with the daemon up: 3240 passed, 4 skipped, 14387 assertions, 0 failures. Start a Docker daemon before a full local run.

## 4. Resource Tracking & Isolation (CRITICAL)
- **No Global Cleanups:** Never use global admin scripts to wipe all E2E data. This breaks parallelism.
- **Instance-based Tracking:** Every test file must instantiate a fresh `E2ESessionHelper`.
- **Automatic Teardown:** Resources (Users, Galleries, Groups) created during a test must be registered in the helper instance and cleaned up in `test.afterEach()`.
- **Usage Pattern:**
  ```typescript
  let helper: E2ESessionHelper;
  test.beforeEach(({ request }) => { helper = new E2ESessionHelper(request); });
  test.afterEach(async () => { await helper.teardown(); });
  ```
- **No Static Seeders for Test Data:** Do not rely on static users or resources generated by `DatabaseSeeder.php` for test-specific setup. The documented bootstrap admin may be used only for its intended login/bootstrap path; all feature-specific users and resources are created dynamically through the API helpers.
  - **Reference-data exception:** A dedicated, checked-in fixture may provide immutable cross-browser reference data when the production UI depends on it. The current example is `E2ELocationSeeder` for the Salzburg/Graz/Linz location contract. It must be loaded explicitly only for E2E setup, indexed before tests, and must not contain mutable user/gallery/order state.
- **On-the-fly Creation:** E2E tests MUST create their own isolated users on-the-fly via the API in `test.beforeEach()` (or a single cohesive test's setup). Use the `E2ESessionHelper.createIsolatedUser()` utility to generate a fresh user with the required role.

## 5. Helper Classes & DRY (Don't Repeat Yourself)
- **SRP in Helpers:** E2E Helpers müssen strikt nach Domänen getrennt sein. Vermeide God-Objects.
- **Aktuelle Helper-Struktur:**
  - `AuthHelper`: Login, Logout, Session Handling.
  - `E2ESessionHelper`: API-basiertes Erstellen isolierter Test-User und Sitzungsverwaltung.
  - `ModalHelper`: Steuerung und Assertion von DaisyUI Modals.
  - `SidebarHelper`: Navigation und Mobile-Menu Handling.
  - `UploadHelper`: Hochladen von Testdateien und Warten auf das Bild-Rendering.
  - `GalleryHelper`: Kapselt wiederkehrende Prozesse wie das Erstellen und Öffnen von Galerien.

## 6. Form Validation & HTML5
- **Required Fields:** E2E Tests dürfen niemals blind auf Submit-Buttons klicken, wenn native HTML5 `required` Felder existieren. Der Browser blockiert die Navigation stumm, und Playwright läuft in Timeouts. Fülle Formulare immer vollständig aus.

## 6a. Fallen, die 2026-09-27 gemessen wurden

Diese Regeln sind aus Fehlschlägen entstanden, nicht aus Vermutungen. Jede nennt den Nachweis.

- **Ein Wächter, der nicht scheitern kann, ist schlimmer als keiner.** `AuthHelper.login()` wartete auf `app-loader` mit `toBeHidden()`. Dieses Element wird *innerhalb* der lazy geladenen Route gerendert und existiert während des Chunk-Fetches **nicht** — gemessen: Anzahl 0. `toBeHidden()` passte in **4 ms** von 15 s, während `getByRole('main')` **0** Elemente hatte. **Regel:** Um zu beobachten, dass etwas *noch da* ist, `toBeVisible()`; um zu beobachten, dass der Boot *fertig* ist, auf **Abwesenheit** warten (`toHaveCount(0)`). Ein Timeout, der sofort passt, hat nichts geprüft.
- **Kein Selektor auf eine globale CSS-Klasse.** `.loading-spinner.loading-lg` steht an **43 Stellen** in `src/`; ein `.first()` band in **10 von 10** Messungen an einen fremden Spinner. `data-testid="app-loader"` existiert genau zweimal.
- **Ein verschlucktes Timeout verschiebt die Schuld.** `NetworkHelper` fing den 15-s-Timeout und gab `null` zurück; `ModalHelper` prüfte darauf und meldete danach „Modal nicht verborgen" — 30 s Fehlausgabe, während das echte Signal nach `stdout` verschwand. **Regel:** Ein Timeout **muss** an der Wartestelle scheitern und den Endpunkt nennen. `page.waitForResponse` wirft bereits; ein `.catch()` darauf ist der Defekt, nicht die Lösung.
- **Ein Wächter gegen einen nicht scheiternden Wächter muss selbst beweisen, dass er lebt.** Sonst ist eine geschlossene Tür, die niemand auslöst, von einer zu unterscheiden, die nicht funktioniert. Sabotage **mit Negativkontrolle**: wenn die Sonde auch im Fehlerfall nicht feuert, misst sie nichts.
- **Ein Test, der einen Defekt festschreibt, ist keine Beweislage.** `getByRole(..., {exact: true})` war ein **Typfehler** (`exact` ist kein `ByRoleOptions`-Mitglied) und wurde zur Laufzeit **stillschweigend ignoriert**; ein anderer Test pinnte, dass drei Felder als `"%"` antworten, und kommentierte das selbst als „the pre-refactor state of this file". **Regel:** Prüft ein Test einen Zustand und nennt ihn in einem Kommentar *vorher*, ist er eine Freigabe, ihn zu behalten.
- **`tsc -b` ist inkrementell.** Ein veraltetes `tsbuildinfo` hat 50 echte Fehler in Testdateien verdeckt. **Nach parallelen Läufen immer `tsc -b --force`** — und: Testdateien, die in *keinem* TS-Projekt liegen, werden weder von `tsc` noch von `pnpm build` geprüft, laufen aber. Nach Inbetriebnahme von `tsconfig.tests.json` kam das um 50 sichtbare Fehler hoch.
- **Ein `serial`-Describe braucht `--workers 1`.** `--repeat-each N` mit `workers > 1` lässt N *gleichzeitige* Kopien auf demselben geteilten Zustand laufen — das ist ein Messfehler, kein Defekt (Nachweis: isoliert 8/8, ganzes File 60/60 mit `--workers 1`).
- **Loadzahlen ohne Kontext sind wertlos.** Ein grüner Lauf bei Load 264 sagt weniger als einer bei Load 5. Immer die Last mitschreiben; ein fremder Prozess auf der Box (hier 1678–1709 % CPU) kann jede Zahl eines anderen Projekts erzeugen.
- **Harte Assertion-Formen brauchen die Form, die die Bedeutung trägt.** Ein Klick auf einen `type="submit"`-Button unterscheidet **nicht** ein formularweites `onSubmit` von einem Button-`onClick` — dafür `fireEvent.submit(form)` nutzen und den Typ separat prüfen. `getByDisplayValue('')` ist mehrdeutig, wenn zwei Felder leer starten; Felder über ihr Label adressieren, nicht per Index.
- **Playwright löscht `test-results/` bei jedem Start.** In parallelen Sessions flüchtet damit jedes Bildartefakt.
- **Markenweit geteilter Testzustand braucht eine Sperre, nicht getrennte Fixtures.** Die E2E-Test-Benutzer sind markenübergreifend, also teilen sich alle Specs dieselbe Einstellungszeile; zwei Specs, die dieselben Settings schreiben, kollidieren abhängig von der Shard-Zuteilung. Eine `mkdir`-Mutex über das Dateisystem schließt das Fenster, zwei beforeEach-Schreiber verengen es nur.
- **Ein Round-Trip-Test ist blind für den Einheitenwechsel.** Das ist derselbe Fehler in der Money-Skala: Er beweist, dass ein Wert **angekommen** ist, und nie, in welcher Einheit. `frontend/tests/e2e/helpers/E2ESessionHelper.ts:36-50` liest die Calculator-Settings per `String(value)` in einen `Record<string, string>` — es schreibt den gelieferten Wert zurück, ohne die Einheit zu prüfen. Bei der Umstellung von `calc_base_price` von `'50'` auf `'5000'` hätte dieser Helper `'50'` **weitergegeben** und **jede** E2E-Spec wäre grün geblieben: Der Helper ist die Fixture, und eine Fixture, die die alte Einheit weitergibt, schützt den alten Zustand. Dasselbe Muster im Backend: `ShootingCalculatorSettingsTest` nutzt `RefreshDatabase` (`:15`), aber **ohne Seeder** — die Zeile stammt aus der Migration (`'35.00'`, Euro) statt aus dem Seeder (`'8000'`, Cent), und `test_update_accepts_decimal_for_numeric_calc_fields` (`:202-213`) pinnt deshalb den Euro-Zweig. **Regel:** Ein Test, der einen Geldbetrag über die Leitung schickt, muss die Einheit **beider** Seiten nennen — als Zahl, nicht als Format. `assertSame('49.99', …)` sagt „irgendein String kam an"; `assertSame(4999, …)` sagt „4999 Cent kamen an". Wer nur die Ankunft prüft, schreibt den Zustand fest, den er messen wollte.
- **Ein Flake, der nur im Volllauf auftritt, ist ein Hinweis auf geteilten Zustand — nicht auf einen Defekt im Test.** Am 2026-10-21 fielen im Volllauf (8 Worker, eine SQLite-Datenbank) drei Stellen auf: `frontend/tests/e2e/admin/documents/wysiwyg-editor.spec.ts:19`, `frontend/tests/e2e/admin/pricing/package-calculator-config.spec.ts:69` und `frontend/tests/e2e/admin/galleries/meta-gallery-licensing.spec.ts:29`. Isoliert und in der Kombination laufen alle drei grün; der Calculator-Pfad ist im Diff unverändert, und das Backend-Log des Laufs ist fehlerfrei. **Regel:** Ein solcher Befund wird **nicht gebucht**, bevor ein Lauf mit protokollierter Last vorliegt — siehe „Loadzahlen ohne Kontext sind wertlos" oben. Verdacht: Suchindex-Lag (Scout/Meilisearch) oder DB-Lock unter 466 Tests. Die Position bleibt im Board offen, bis die Ursache belegt ist.
- **Ein Test muss die Einheit benennen, die er prüft — sonst prüft er die Skala nicht.** Für die Cent-Regel ist der Wächter eine **Invariante**, kein Wert: der gerundete Preis darf keinen Fraction-Anteil tragen **und** muss im Euro-Skalennetz liegen (Tabelle in [`../ecommerce/07-psychological-pricing.md`](../ecommerce/07-psychological-pricing.md)). Ein Assert auf „ist eine ganze Zahl" ist in beiden Skalen grün und beweist nichts.

## 7. Brand Context in E2E Tests (Referer Header)

* **Brand context via request origin (never via `data.brand`):** The current
  static brand configuration contains only `rp`. Management API calls may set a
  matching frontend origin through the `Referer` header; the brand assignment is
  resolved by the server-side brand context. Sending a `brand` field in a request
  body is not an override and is forbidden.
  * **Current default:** `Referer: http://localhost:4321/` or the configured
    frontend origin may be omitted when the server's default applies.
  * **Legacy names:** `srp`, `buy.localhost`, and `createIsolatedUser(...,
    { brand: 'srp' })` are historical and must not be used by new tests.
* **Forbidden pattern:**
  ```typescript
  await request.put(`/api/management/users/${userId}`, {
      data: { brand: 'rp' }, // not an override
  });
  ```
* **Supported pattern:**
  ```typescript
  await request.put(`/api/management/users/${userId}`, {
      data: { flatrate_level: 'print' },
      headers: {
          Cookie: adminToken,
          Accept: 'application/json',
          Referer: 'http://localhost:4321/'
      }
  });
  ```
  Do not resend `role_ids` after `createIsolatedUser()` has already assigned
  them. A new brand requires a reviewed config/enum change, not a test-only
  fixture value.

## 8. Verification gate dispatcher

`scripts/gates.sh` is the executable definition of the project tiers:

- `sh scripts/gates.sh fast` is the local-safe gate: frontend `pnpm lint:fix`
  and `pnpm build`, backend Pint check, and `git diff --check`. It does not run
  PHPUnit, Vitest, Playwright, or other test suites.
- `sh scripts/gates.sh full <group>` is restricted to GitHub Actions and is
  invoked by the existing parallel CI jobs. Groups are `security`, `backend`,
  `postgres`, `frontend`, and `e2e`; the E2E group receives the matrix shard
  arguments. CI setup, services, and job-level environment remain in the
  workflow, and each job invokes its group once.
- The `security` group retains the repository's infrastructure/security
  contracts, including `verify-image-nonroot.sh`; its workflow job has no image
  dependency so it can continue checking the published image boundary when
  image-dependent jobs are unavailable.

## 8a. Tear property and model tests

- Property tests live at `frontend/src/logic/__tests__/*.tear.test.ts`
  (`@anomaly/tear/pbt/vitest`) and run inside the Vitest gate like any
  other unit test. A failure saves its minimal counterexample under
  `frontend/.tear-failures/` (gitignored) and prints a `PBT_REPLAY=…`
  token that replays that one input.
- Model tests (`*.tear.ts`) run through the Tear CLI
  (`pnpm test:tear`), which requires Bun on `PATH`; Bun is a pinned
  devDependency, so after `pnpm install` the `node_modules/.bin`
  entry provides it with no manual PATH setup. The CI frontend gate
  runs `pnpm test:tear` (`scripts/gates.sh full frontend` → lint,
  build, Vitest, Tear models), so a model failure fails CI like any
  Vitest failure.

## Owner Decisions

### D-19: Management organization view tests

Maintain unit-test files for both `ManagementOrgsView` and `ManagementOrgDetailView`.
