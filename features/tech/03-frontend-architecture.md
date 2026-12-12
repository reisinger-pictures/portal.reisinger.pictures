---
domain: technical
topic: frontend-architecture
status: active
---

# Technical Concept: Frontend Architecture

## 1. Core Stack
- React SPA, Vite, TypeScript, TailwindCSS v4, DaisyUI.
- **Data Fetching:** Strict use of `SWR` for data fetching, caching, and mutation. *(Architekturentscheidung: Eine Migration zu React Query wurde offiziell verworfen. SWR bleibt der feste Standard. Keine Umbauten einplanen!)*

## 2. Component Philosophy
- **Dumb Components:** UI components in `src/ui` should remain stateless. Logic lives in `src/logic/use*.ts`.
- **Error Boundaries:** Critical UI sections are wrapped in React `ErrorBoundary` components to prevent total application crashes on localized data errors.

## 3. UI/UX Rules
- **Modal Actions (Mobile First):** Modal-Buttons im Fußbereich liegen in einer gemeinsamen **Grid**-Aktionsleiste (`form-actions*`: `form-actions` und `form-actions-3` eine Spalte auf Mobilgeräten, `form-actions-5` zwei Spalten auf Mobilgeräten und fünf Spalten ab `sm`, damit die Fünf-Aktionen-Intake-Leiste ohne alleinstehende Aktion bleibt; zwei, drei oder fünf Spalten ab `sm`); jeder Button nimmt seine Zelle voll ein (Grid-Regel `form-actions > *`, ohne eigene `w-full`-Klasse an den Buttons). Flex-Reihen (`flex flex-col sm:flex-row gap-3 w-full`, `modal-action`, `flex justify-end gap-*`) sind damit ersetzt — [D-134](03-frontend-architecture.md#d-134-formulare-und-aktionsleisten-nutzen-grid). Ein einzelnes direktes Kind der zweispaltigen Basis-`form-actions` (nicht `form-actions-3`/`-5`/`-6`) spannt ausnahmsweise die ganze Zeile (`& > :only-child { grid-column: 1 / -1; }` in `index.css`, #468) — ein einzelner primärer Button ohne Gegenstück (z. B. nur „Speichern") nutzt so die volle Aktionsbreite; zwei Kinder behalten ihre halben Spalten.
  - **Dialog-Höhe:** daisyUI macht `.modal-box` zur Scrollregion (`max-height:100vh; overflow-y:auto`). Ein Dialog, dessen Inhalt eine Viewport-Höhe überschreiten kann, setzt `scrollableBody` auf `ModalShell`/`ModalDialogShell` — **opt-in, nicht Default**; Begründung und Regel: `features/tech/08-dialog-height-contract.md`.
  - **Form Standard Styling (STRICT):**
  - **Größen:** Alle Formularelemente (Inputs, Selects, Buttons) nutzen in regulären Formularen die Standardgröße 'md' (DaisyUI Default, kein `-sm` oder `-xs` Suffix). Dies sorgt für bessere Bedienbarkeit auf Touch-Geräten.
  - **Ausnahme (Table Context):** Innerhalb von engmaschigen Tabellen (z.B. Batch-Edits, User-Listen) und für Modal-Schließen-Buttons (`btn-circle absolute`) sind `input-sm`, `btn-sm` und `btn-xs` ausdrücklich erlaubt, um die Übersichtlichkeit zu wahren.
  - **Layout:** Formulare sind konsequent mittels CSS-Grid zu strukturieren. Standard-Pattern: `grid grid-cols-1 md:grid-cols-2 gap-4`. Ein `<select>` als direktes Kind eines `.form-control` füllt seine Grid-Zelle wie ein `<input>` (#314); bewusst schmale Selects behalten ihre eigene Breite.
- **Mobile-First:** Action buttons must not be hidden behind CSS `:hover` states.
- **Feedback:** Use the global `UIContext` (Toast messages). Never use native `alert()`.
- **State via URL:** Application state (search queries, tabs) MUST be derived from the URL.
- **Form State & Validation (Zod Policy):** Strict use of `react-hook-form` and `zod` (`@hookform/resolvers/zod`) for form state management and validation. Avoid cascading `useState` hooks for form fields. Data from insecure local sources (like `localStorage`) MUST be parsed and validated via Zod (`safeParse`) before being applied to the application state.
- **Component Granularity (SRP):** Strictly separate concerns. Components should be small and focused. Extract modals, complex forms, and distinct UI sections (like cards or dropzones) into their own sub-components to prevent "God-Components" and minimize unnecessary re-renders.
- **useEffect & Derived State (STRICT):** Side effects triggered by user events (like file uploads generating object URLs) MUST be handled in event handlers, not in `useEffect`. Values that can be calculated from existing state/props MUST be derived during render, not stored in separate state variables synchronized via effects.
- **Loading States & Anti-Flicker (STRICT):** Formulare und detailreiche UIs dürfen erst gerendert werden, wenn die Initialdaten vollständig vom Server geladen sind (`if (isLoading) return <Spinner />`). Dies verhindert ein unschönes 'Aufblinken' leerer Formulare und das vorzeitige Triggern von Validierungsfehlern durch leere Default-States.
- **Slug Input Handling (Trailing Dashes):** The `toSlug` utility MUST NOT strip trailing dashes on every keystroke (`.replace(/(^-|-$)/g, '')`). Only leading dashes MUST be stripped (`.replace(/^-+/, '')`). Trailing dashes MUST be preserved during typing so that the user can physically type them — the final validation handles any cleanup on submit.
- **Strict Typing (No `any` & No Inline Types):** Inline typing (e.g., `user: { id: string, name: string }` or `Record<string, any>`) is strictly forbidden. Always define explicit `interface` or `type` contracts for form data, component props, state, and API payloads, and import/export them across components. This prevents ESLint violations, redundant type definitions, and brittle code.


## 4. Routing & URL Patterns
- **RESTful URLs:** Das Routing folgt REST-Konventionen, um Vorhersehbarkeit zu gewährleisten.
  - `/galleries` -> Übersicht und Verwaltung aller Galerien und Ordner.
  - `/:slug` (bzw. `/galleries/:slug`) -> Detailansicht einer spezifischen Galerie.
- **Rollen-Ansichten (Views):** Anstatt unterschiedliche URLs für Fotografen und Kunden zu verwenden, wird die selbe Galerie-URL genutzt. Die Steuerung der Ansicht (Management vs. Client) erfolgt dynamisch über die Berechtigungsprüfung im Frontend.
  - Ein erzwungener Wechsel in die Kundenansicht für Fotografen erfolgt über den URL-Parameter `?view=client`.

## 5. Error Handling & Exceptions
- **Keine leeren Catches:** Leere `catch`-Blöcke (Silent Failures / Catch and Ignore) sind extrem gefährlich und strengstens verboten.
- **Kein "Catch & Log":** Das reine Loggen von Fehlern (z.B. `catch (e) { console.debug(e); }`) ohne weitere Fehlerbehandlung oder Propagierung ist ebenfalls untersagt. Fehler müssen entweder sinnvoll im UI behandelt (z.B. Fallback-State, Toast-Message) oder weitergeworfen werden.

## 6. Smart Assistance (Metadata Auto-Complete)
- **Concept:** To accelerate the workflow, IPTC location fields provide smart auto-completion.
- **Behavior:** Selecting a city from a static dataset automatically fills in the `state`, `country` (e.g., Österreich), and `iso_country` (e.g., AT). Manually typing a known country updates the `iso_country` field.
- **UX Constraint:** All fields **must remain fully editable** (no `readonly`).

## Owner Decisions

### D-9: Sidebar portal name

Let the portal name in the sidebar wrap; do not silently truncate it.

### D-134: Formulare und Aktionsleisten nutzen Grid

Alle Formulare und Dialoge des Frontends strukturieren ihre Felder und ihre Buttonreihen mit CSS-Grid. Die Feldcontainer bleiben beim Standard `grid grid-cols-1 md:grid-cols-2 gap-4`; einspaltige Formulare werden ausdrücklich als `grid grid-cols-1 gap-4` gefasst statt als `space-y-*`. Buttonreihen nutzen die gemeinsamen `form-actions*`-Utilities (`form-actions` und `form-actions-3` eine Spalte auf dem Telefon, `form-actions-5` zwei Spalten auf dem Telefon und fünf Spalten ab `sm`, damit die Fünf-Aktionen-Intake-Leiste ohne alleinstehende Aktion bleibt; zwei, drei oder fünf Spalten ab `sm`, Kinder füllen ihre Zelle); `modal-action`, `flex justify-end gap-*`, `flex flex-col sm:flex-row gap-3` und künstliche Zeilenumbrüche per `w-full`-Absatz entfallen. Damit ersetzt diese Entscheidung den Flex-Teil von [`features/tech/03-frontend-architecture.md`](03-frontend-architecture.md#3-uiux-rules) („Modal Actions (Mobile First)"). Tabellen-/Titelkontexte mit zeilengebundenen Kleinstbuttons und reine Filterleisten ohne Formular bleiben ausgenommen, solange sie innerhalb ihrer Zeile konsistent bleiben.

Begründung: gleiche Feld- und Buttonbreiten sowie identischer Umbruch bei 390, 768 und 1280 px; ein zentrales Muster statt duplizierter Flex-Konstrukte in jedem Dialog. Issue [#306](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/306).
