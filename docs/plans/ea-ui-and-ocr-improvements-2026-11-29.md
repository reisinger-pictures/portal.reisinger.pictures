# EA UI and OCR improvement plan — 2026-11-29

**Status:** Plan

## Scope

Visual and UX review of the production EAR screens on 2026-11-29, triggered by
the owner's screenshot of `Nutzungseinlagen`. Captures were taken in the
connected production browser at `https://portal.reisinger.pictures/steuern`
for desktop (1281x1143) and mobile (390x844). The PNG files are local captures
(`prod-*.png` in the session temp directory) and are **not** part of the commit:
they contain production booking data. Each finding carries a reproducible URL,
viewport, measured DOM geometry and a source location so it can be re-verified
without the images.

An independent verifier confirmed the seven original findings and the OCR gap
in the source, added one new finding (UX-08/#162), and corrected several
details: UX-04 is high (fixed-height badge overflow), UX-06 is formatting-only
and affects two dialogs, UX-07 must not add a column, UX-01 needs Playwright
geometry rather than jsdom, and the PDF rasterisation precondition was
incomplete. Those corrections are reflected below and in the issues.

One GitHub issue exists per finding; non-UX topics keep one issue per topic.

## Capture inventory

| View | State | Viewport | Local capture | URL / route |
|---|---|---|---|---|
| Nutzungseinlagen | populated (29 private assets) | 1281x1143 | `prod-private-desktop-01.png` | `/steuern?bereich=nutzungseinlagen&jahr=2026&monat=11` |
| Nutzungseinlagen | action cell close-up | 1281x1143 | `prod-private-action-clip.png` | same |
| Nutzungseinlagen | populated, top of table | 390x844 | `prod-private-mobile-01.png`, `prod-private-mobile-table.png` | same |
| Anlagegut bearbeiten | dialog open | 1281x1143 | `prod-asset-edit-dialog.png` | same, first `Bearbeiten` |
| Buchungen | 49 rows loaded | 1281x1143 | `prod-buchungen-table.png` | `/steuern?bereich=buchungen&jahr=2026&monat=11` |
| Buchungen | mobile card layout | 390x844 | `prod-buchungen-mobile-cards.png` | same |

## Findings and planned work

| Id | Issue | Severity | Source | Measured evidence | Planned change | Verification |
|---|---|---|---|---|---|---|
| UX-01 | #153 | high | `EaAssetsPanel.tsx:544-571` | `Aktion` cell 90 px; buttons 31 px (desktop) / 20 px (mobile, `clientWidth` 18, `scrollWidth` 39 / 32). Labels **overflow** (`btn` has `flex-wrap: nowrap`), not wrap. | Non-clipping action layout; one-line labels, >=44 px mobile targets. Do not fix alone — see UX-02. | Playwright geometry assertion (`scrollWidth <= clientWidth`, `rect.width >= 44`); jsdom cannot measure layout. |
| UX-02 | #154 | high | `EaAssetsPanel.tsx:400`, `:455-462`, `:595-626` | Table 815 px inside a 308 px scroll container on mobile; only the first two columns visible. The Belege cell's untruncated `original_name` and auto-width select inflate min-content; batch checkbox lives only in the table. | `md:hidden` card per asset including checkbox, status, actions, receipt; truncate document names, fix select width. Working template: `EaEntriesPanel.tsx:217-268`. | Mobile E2E for edit, selection and receipt assignment; measure `td:last-child` before/after. |
| UX-03 | #155 | medium | `ManagementEaView.tsx:493`, `:516`, `:533-575` | `h1` wraps to three lines; tab bar clipped at "Anlagen…"; 12 month cards fill the 844 px mobile viewport before content (aside precedes `<main>`). | Compact mobile title, scroll affordance on tabs, collapsible month selector. | 390 px check: content starts in first viewport, every tab reachable. |
| UX-04 | #156 | high | `EaAssetsPanel.tsx:503-517`, `:531-542`; `EaEntriesPanel.tsx:297-304` | Badge 112 px in a 136 px cell; `Eigenbeleg EB-3-2026` renders on two lines outside the fixed 24 px daisyUI pill and can overlap the next row. Business tab holds up to three badges; Prüfung badges carry 30-50 char messages. | `whitespace-nowrap`, truncate the number, full value in `title`/detail. **Do not widen the column** (steals width from `Anlagegut`). | Vitest asserts `nowrap`/truncate classes and `title` with long values; E2E proves no overlap on both tabs (jsdom cannot measure layout). |
| UX-05 | #157 | low | `EaAssetEditDialog.tsx:208-209`, `:285`; `EaEntryEditDialog.tsx:255`, `:391` | Both dialogs offer `Schließen` (top right) and `Abbrechen` (bottom) with the same handler. | One labelled dismissal action per dialog; ESC / icon-only close may remain. | Existing dialog tests adjusted. |
| UX-06 | #158 | low | `EaAssetEditDialog.tsx:74` (also `EaAssetCreateDialog.tsx:33`) | Input prefilled `299.12` while rendered money uses `299,12 €`. **Parsing already works** (`:18` replaces comma with dot). | Reuse `euroText` (`EaEntryEditDialog.tsx:55`) or `formatEuroDecimal` (`formatCurrency.ts:180`) in both dialogs. | Vitest `299,12` -> 29912 cents and back, create and edit. |
| UX-07 | #159 | medium | `EaEntriesPanel.tsx:274`, `:287-292`, `:225-230` | `Art` column is 242 px and holds direction badge + category without a category label across 49 rows. | Labelled stacked cell inside the existing column; **do not add a `Kategorie` column** (conflicts with UX-02); update mobile card. | Vitest label + both values. |
| UX-08 | #162 | medium | `EaAssetsPanel.tsx:575-579`, `:285-288` | Reason input for "Zu linear wechseln" has only an `sr-only` label; `Bestätigen` is disabled until 5 characters, so the explanatory message is unreachable. | Visible label/placeholder plus helper text; keep server-side validation. | Vitest hint + disabled state; E2E completes the switch. |
| OCR-PDF | #160 | feature | `EaDocumentController.php:207-218`, `EaReceiptOcrService.php:30-49`, `74-78`, `deployment/Dockerfile:36-38` | `/ocr` returns `supported: false` for PDFs; Tesseract receives raw bytes. ImageMagick is installed but **no Ghostscript** and Debian's policy disables the PDF coder. | Rasterise a pinned page (default first) with a working PDF delegate or a non-ImageMagick rasteriser; reuse advisory `hints()`. Only that page may feed hints, otherwise a page-1 receipt number could be paired with a later page's amount. | Unit tests with fake runner, feature test for PDF, no journal writes. |

## Separate topic already delivered

- #152 revised D-114: `Sacheinlagen`/`Nutzungseinlagen` are pinned to 9130/60 %,
  `Leistungstausch` stays 9040 in both directions. It was tracked through its
  own build-verify loop (commit `658fe3b4`) and is not part of the UX issues.

## Sequencing

1. #153 + #154 — the two high findings block an `APPROVED` UI verdict; fix the
   private-assets action column and mobile layout together so shared markup is
   changed once.
2. #156 — high badge overflow, including the business tab and bookings checks.
3. #155, #159, #162 — shared shell, table and reason-input structure.
4. #157, #158 — dialog polish with component tests.
5. #160 — PDF OCR with its own contract tests and image changes.

## Open follow-up (not a UI defect)

- #161 — the checkout idempotency test with a one-second quote token failed once
  under a full parallel run (422 instead of 200) and passed twice in isolation
  and once in a full rerun. It is test timing, not a production regression; fix
  the fixture margin in its own change.

## Exit criteria

- Every issue is closed by the commit that fixes it (`Closes #N`) or by a quoted
  measurement for a manual check.
- Update `features/ea/05-ui.md` (Mobile section and Nutzungseinlagen section) to
  match the new responsive layout; the current text still describes a
  single-row horizontal-scroll table.
- After each UI change: re-capture only the affected view/state at the same
  viewport, compare old vs new images, and re-run affected Vitest and E2E tests.
  A new defect in the diff blocks closure.
- Full quality gates (`pnpm lint:fix && pnpm build`, `pnpm test:run`,
  `php artisan test --parallel`, `ratchet check`) before each deployment; full
  E2E suite runs in CI.
