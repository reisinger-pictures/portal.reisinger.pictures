# PDF Typografie — Schusterjungen / Hurenkinder (orphans / widows)

> **Spec (Soll-Zustand).** Quelle für den CSS-Typografie-Vertrag aller PDF-Templates
> (`pdf.invoice`, `pdf.manual_offer`, `pdf.contract_signatures`), die
> Engine-Entscheidung und die `page-break-inside`-Regeln.
> Stand: 2026-12-30.

## 1. Motivation

Die PDF-Generierung läuft über die native CLI **BloodPDF 1.8.0**
(`App\Support\PdfRenderer` → `BloodPdfRenderer`) mit Blade-Templates. Die
vorherige Engine dompdf 3.x erzwang `orphans`, ignorierte `widows` aber
(Vendor-FIXME `vendor/dompdf/dompdf/src/FrameDecorator/Page.php:426–427`).
Ohne Gegenmaßnahme können WYSIWYG-Absätze (Tiptap: `terms_html`,
`custom_conditions`) so über Seitengrenzen gerissen werden, dass auf der
Folgeseite nur 1–2 Zeilen (Hurenkinder) stehen.

## 2. Engine-Entscheidung: BloodPDF

| Engine | orphans / widows | Bewertung |
| --- | --- | --- |
| **BloodPDF 1.8.0** (gewählt) | Paged-Media-CSS (`orphans`, `widows`, `page-break-inside`), Flate-komprimierte Streams, Zero-Capabilities für HTML | Native CLI, deterministischer Inhalt/Layout (CreationDate/ModDate variieren), SHA256-gepinnt, kein PHP-Vendor-Renderer |
| **dompdf 3.x** (historisch, bis 2026-12-30) | `orphans` ✓, `widows` ✗ (FIXME `Page.php:426–427`) | Ersetzt: PHP-Abhängigkeit, kein `widows`, abweichende Default-Margins |
| **mPDF** | Keine orphans/widows-Unterstützung (mpdf/mpdf#48) | Kein Vorteil |
| **Headless-Chromium / Browsershot** | Voller Chromium-Layout-Support | Schwergewicht (Node/Browser-Infrastruktur im Container) |

**Entscheidung (2026-12-30):** BloodPDF 1.5.3 ersetzt dompdf ohne Fallback
(Issue #563). Der CSS-Typografie-Vertrag (§3) bleibt als Schutz gegen
Hurenkinder und Paginierungslücken verbindlich; alle Templates sind auf
BloodPDF-Paged-Media-Semantik angepasst (Footer im normalen Fluss,
`@page`-Margin-Versatz beim Wasserzeichen, `img max-width`).

## 3. CSS-Typografie-Vertrag (SOLL)

Gültig für alle drei PDF-Templates. Zentrale Quelle:
`backend/resources/views/pdf/fragments/styles.blade.php` (wird von allen drei
Templates im `<head>` includiert).

```css
body { orphans: 2; widows: 2; }
.editor-content p, .editor-content li { page-break-inside: avoid; }
h1, h2, h3, h4, h5, h6 { color: {{ $primaryColor }}; page-break-after: avoid; }
```

- `orphans: 2` und `widows: 2` steuern den Seitenumbruch gemäß Paged-Media-CSS.
- `.editor-content p, .editor-content li { page-break-inside: avoid; }` —
  WYSIWYG-Absätze/-Listenelemente werden nie über Seitengrenzen gerissen
  (kurze Absätze passen immer auf eine Seite; nur sehr lange Absätze
  > 1 Seite könnten theoretisch verschoben werden — in der Praxis nicht
  relevant für Sonderkonditionen-/Vertragstexte).
- `page-break-after: avoid` auf Headings verhindert überschrift-allein-am-
  Seitenende.

**Verbot (SOLL):** Kein `page-break-inside: avoid` auf großen Blöcken (Items-
Tabelle, lange Inhalte) — das erzeugt Paginierungslücken (Block wird komplett
auf die nächste Seite geschoben). Ausnahme: die schmale Invoice-Totals-Zeile
(Wrapper im Invoice-Template, Paginierungsschutz) und das kompakte
`.audit-section`-Block-Element im Vertrags-Template.

## 4. Template-Deduplizierung (Struktur-SOLL)

Die drei Templates duplizierten Items-/Totals-Markup und `<style>`-Blöcke; das
Fragment `pdf/fragments/items_table.blade.php` war tot. SOLL-Zustand:

| Datei | Inhalt |
| --- | --- |
| `pdf/fragments/styles.blade.php` | Einziger `<style>`-Block: Body-Grundlagen, `.invoice-details`, `h1–h6`, `table.items`, `.editor-content`, `.footer` (im normalen Fluss); Parameter `$primaryColor`, `$secondaryColor` |
| `pdf/fragments/items_table.blade.php` | Items-`<tbody>` + Zwischensumme + `discount_rows` + Gesamtbetrag (Rechenlogik `$subtotal`/`$hasDiscounts` NUR hier); Parameter `$items`, `$totalLabel`, `$totalGross`, `$invoiceMode` (Tier-/„Auflösung"-Rows + Spaltenkopf „Preis / Stück" nur Invoice), `$showSubtotal` (Default: nur bei Rabatten), `$separateTotals` (Invoice: eigene Totals-Tabelle im `page-break-inside: avoid`-Wrapper) |
| `pdf/fragments/discount_rows.blade.php` | Unverändert (Rabatt-Rows), wird vom Items-Fragment includiert |
| `pdf/invoice.blade.php`, `pdf/manual_offer.blade.php`, `pdf/contract_signatures.blade.php` | Includieren Styles- + Items-Fragment; keine eigenen `<style>`-Dupes mehr (nur Vertrag-spezifische Regeln bleiben lokal: `.signature-section`, `.audit-section`, `.section-title`) |

## 5. Warnung — `page-break-inside`-Regel (analog Security Risk Register)

Die Regel `.editor-content p, .editor-content li { page-break-inside: avoid; }`
darf **nicht entfernt werden**: sie schützt WYSIWYG-Inhalte vor Hurenkindern
und war bereits die Kompensation für den historischen dompdf-widows-FIXME
(`Page.php:426–427`). **Nicht regredieren.**

## 6. Tests

`backend/tests/Feature/PdfTypographyTest.php` (Feature, configured PostgreSQL
test database; it needs no running HTTP application server):

- Data-Provider über alle 3 Templates: gerendertes HTML enthält `orphans: 2`,
  `widows: 2`, die `.editor-content p/li`-`page-break-inside`-Regel, die
  Brand-Farben (`BrandRegistry::configOrDefault()`), **kein** `#fcfcfc` /
  `border: 1px solid #eee` (Box entfernt), übergebene `<p>`-Inhalte im
  `.editor-content`-Bereich; Gesamtbetrag-Label + formatierter Betrag genau
  einmal (`substr_count` — Dedup-Regression).
- API-Streams (`/api/management/invoices/manual`): Invoice- und
  Offer-PDF beginnen mit `%PDF-1.`; das Angebot enthält `%OFFER_JWT:`
  (bei BloodPDF als ASCII-Marker nach `%%EOF`, damit die Extraktion nicht von
  Flate-Kompression oder eingebetteten CID-Glyphen abhängt).

### Visuelle Regression (2027-01-01)

`PdfVisualRegressionTest` rendert ein synthetisches Rechnungs- und Vertragsdokument
(2 Seiten, Beträge, Unicode, Tabelle, Footer und eingebettetes PNG) mit
`PdfRenderer`. Das geprüfte PDF der bisherigen Engine 1.5.3 dient als Golden;
beide PDFs werden mit demselben installierten Poppler, 96 DPI und aktiviertem
Antialiasing gerastert, um Unterschiede zwischen Poppler-Versionen nicht mit
Änderungen der PDF-Engine zu verwechseln. Seitenanzahl und normalisierter Text
müssen identisch sein; A4-Medienbox höchstens 0,75 pt Abweichung je Achse,
höchstens ein Rasterpixel Größenabweichung je Achse
(überstehende Pixel zählen gegen Weiß), pro Seite höchstens 1 % deutlich
abweichende Pixel (maximale Kanaldifferenz > 32/255) und 0,5 % normalisierter
mittlerer absoluter RGB-Fehler. Die eingebettete Bildregion hat zusätzlich
mehr als 10 % dunkle Pixel, höchstens 5 % deutlich abweichende Pixel und
2 % mittleren RGB-Fehler. Eine erneut gerenderte weiße Bildregion als Negativkontrolle muss
beide lokalen Differenzgrenzen überschreiten. Die A4-Medienbox von 1.8.0 ist durch die Engine
leicht gerundet (595,92 × 841,92 statt 595,28 × 841,89 pt); das ist keine
Behauptung exakter physikalischer A4-Gleichheit. Andere vorhandene PDF-Tests
bleiben unverändert und ergänzen diese eng begrenzte visuelle Probe. Das Golden
wird nicht automatisch aktualisiert.

Zusätzlich vergleicht `PdfTypographyTest` die regulär gerenderte synthetische
Angebots-Blade-View mit BloodPDF 1.5.3 und der aktiven Engine über dieselben
Seitenmetriken. Der bisherige Renderer wird ausschließlich im PHPUnit-Job
über `scripts/install-bloodpdf-test-baseline.sh` mit verifizierten Prüfsummen
installiert. Entwickler müssen dieses Skript auch vor dem lokalen Vergleich
ausführen (Linux x86_64) oder den verifizierten nativen 1.5.3-Pfad über
`BLOODPDF_VISUAL_BASELINE_BINARY` setzen. Die Produktionsinstallation lädt
den bisherigen Renderer nicht.
