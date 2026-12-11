---
domain: ecommerce
topic: manual-invoices
status: active
---

# Feature: Manual Invoices (Stateless PDF Tool)

This module enables Super-Admins to generate individual PDF documents for B2B special cases without affecting the system audit (orders/statistics).

## 1. Stateless PDF Generation
- Dokumente werden "on-the-fly" im RAM des Backends generiert und direkt als Stream-Download an den Browser gesendet.
- Es findet **keine serverseitige Speicherung des Dokuments** statt (`orders` oder `invoice_snapshots` bleiben unberührt). Die einzige serverseitig persistierte Spur einer Rechnung ist die Nummernreservierung aus Abschnitt 8 — sie speichert keine Kundendaten und kein PDF. Der Browser-Entwurf aus Abschnitt 9 ist davon getrennt.

## 2. Flexible Positionen & Sorting
- **Positionstypen:** Unterstützung für Leistungen (Menge * Preis), fixe Rabatte (€) und prozentuale Rabatte (%).
- **Kanonischer Wire-Vertrag:** Neue API-Positionen verwenden ganzzahlige Cents für Leistungen und fixe Rabatte (`10,00 € = 1000`) sowie Basispunkte für Prozentrabatte (`10 % = 1000`). Fraktionale Mengen bleiben erhalten, werden aber als Hundertstel übertragen: `quantity_scale: 100`, `0,25 → qty: 25`. Preis und Mengeneinheit dürfen höchstens JavaScripts `Number.MAX_SAFE_INTEGER` (`9007199254740991`) sein. Die gemeinsame Rechen-Engine arbeitet mit geprüften PHP-Integer- und TypeScript-`BigInt`-Intermediaten; eine Gleitkomma-Multiplikation ist kein gültiger Rechenweg. Editor-Major-Units akzeptieren höchstens zwei Nachkommastellen und konvertieren erst nach expliziter Präzisionsprüfung mit begrenztem `Math.round`; dadurch bleibt der Max-Safe-Roundtrip der Wire-Cents erhalten.
- **Legacy-Normalisierung:** Direkte API-Aufrufe ohne `quantity_scale` bleiben kompatibel: Positive numerische Dezimalmengen mit höchstens zwei exakten Nachkommastellen (`0,25`) werden vor der Berechnung in Hundertstel normalisiert. Contract-Snapshots verwenden dagegen weiterhin ausschließlich positive ganzzahlige Stückzahlen. Nicht darstellbare, zu große oder mehr als zwei Dezimalstellen enthaltende Mengen werden abgewiesen. `quantity_scale` wird auf jeder manuellen Wire-Position akzeptiert; bei Rabattpositionen werden `qty` und `quantity_scale` für die Preisberechnung ignoriert.
- **UI-Modus:** `InvoiceItemsTable` verwendet im Manual-Invoice-Modus ausdrücklich `step=0.25` und `min=0.25`; der Contract-Modus verwendet `step=1` und `min=1`. Dadurch bleiben Manual-Invoice-Mengen fraktional, ohne den ganzzahligen Contract-Snapshot-Vertrag aufzuweichen.
- **Reihenfolge-Interaktivität:** Positionen können über Pfeil-Buttons in der UI verschoben werden.
- **Hierarchische Berechnung:** Prozentuale Rabatte beziehen sich immer auf die zum jeweiligen Zeitpunkt aktuelle Zwischensumme aller darüberliegenden Leistungen. Backend und Frontend berechnen Positionssummen und Rabatte als geprüfte Ganzzahlen mit `round-half-up`; das PDF leitet `calculated_percentage` in Anzeigeprozenten (`1000 → 10 %`) ab.
- **Katalog & Batch-Edit:** Häufig genutzte Leistungen und Rabatte werden zur Autovervollständigung in einem zentralen Katalog verwaltet. Die UI trennt dabei strikt nach Typ. Ein responsiver Batch-Edit-Modus ermöglicht die schnelle, gleichzeitige Anpassung von Preisen und Beschreibungen mehrerer Einträge.
- **Architectural Note:** Frontend und Backend implementieren die Parität unabhängig voneinander und sichern sie durch fokussierte PHPUnit-/Vitest-Regressionen ab. Das Frontend liefert die Echtzeitvorschau; das Backend berechnet vor PDF und Stream autoritativ neu.

## 3. Compliance & Branding
- **Kleinunternehmer-Regelung:** Automatischer Verzicht auf USt.-Ausweis und "Netto"-Begriffe im Layout.
- **Bedingter Rechnungsempfänger:** Wenn keine Adressdaten eingegeben werden, wird der Block "Rechnungsempfänger" im PDF komplett ausgeblendet (für Kleinbetragsrechnungen).
- **Dynamisches Header-Layout:** Verwendet das Wasserzeichen-SVG als zentriertes Logo und lädt Stammdaten (Name, Adresse, IBAN) aus den Systemeinstellungen.

## 4. WYSIWYG Sonderkonditionen
- Ein integrierter Tiptap-Editor erlaubt das Verfassen formatierter Texte (Fett, Listen, H1-H3) am Ende des Dokuments.

## 5. Smart Documents (Polyglot PDFs)
- **Konzept:** Um aus einem gesendeten Angebot später eine Rechnung zu generieren, ohne einen zustandsbehafteten Entwurf in der Datenbank zu speichern, bettet das System die Formulardaten unsichtbar in das PDF ein.
- **Implementierung:** Beim Generieren eines Angebots wird ein JSON-Payload erstellt (Kunde, Leistungen, Rabatte). Dieser wird Base64-kodiert und mittels `hash_hmac` manipulationssicher mit dem `APP_KEY` signiert. Der String (z.B. `%SMART_DOC:payload.signature%`) wird hinter dem `%%EOF` Marker in das Raw-PDF gestreamt.
- **Wiederherstellung:** Über die UI kann das Angebots-PDF hochgeladen werden. Der neue Endpoint `extractOffer` liest den Token aus, verifiziert die Signatur und befüllt das Rechnungsformular im Frontend exakt mit dem Zustand des Angebots.

## 6. Frontend-Validierung & Sicherheit
- **Echtzeit-Sperre:** Der Export-Button ist deaktiviert, solange Titel fehlen, Mengen auf 0 stehen oder der Gesamtbetrag negativ ist.
- **API-Error-Mapping:** Validierungsfehler des Backends (z.B. fehlende Pflichtfelder bei Rabatten) werden von technischen Keys in nutzerfreundliche Texte transformiert.

## 7. Rechnungsseite im Vertrags-PDF (#350)
- **Ein Dokument, eine Vorlage:** `pdf.fragments.invoice_document` ist der gemeinsame Body der manuellen Rechnung (`pdf.invoice`) und der Rechnungsseite im signierten Vertrags-PDF (`pdf.contract_signatures`). Beide nutzen dieselben Pflichtangaben, Positions-/Summen-Fragmente und deutschen Euro-Texte; es gibt keinen PDF-Merge und keine zweite Vorlage.
- **Nur bezahlte Verträge:** Eine Rechnungsseite erscheint ausschließlich, wenn der Abschluss eine persistierte `InvoiceSnapshot` mit `total_gross > 0` erzeugt hat. TFP- und preisfreie Verträge haben keine Seite; vor dem Abschluss existiert kein Snapshot und damit keine Rechnungsseite.
- **Idempotent gerendert:** Nummer, Positionen, Betrag und Datum stammen ausschließlich aus dem Snapshot. Ein erneutes Rendern oder erneutes Mailen berechnet nichts neu, vergibt keine neue Nummer und ändert keinen Cent-Betrag.
- **Verweis im Vertrag:** Der Vertrag nennt auf seiner Preisseite die Rechnungsnummer und verweist auf die eigene Seite; die Rechnungsseite trägt zusätzlich die Vertragsnummer und den Leistungsbezug („gemäß Vertrag", da Verträge kein separates Leistungsdatum speichern).
- **Testnachweis:** `ContractPdfServiceTest` (Snapshot-Bindung, fehlende Seite ohne Snapshot und bei `total_gross = 0`, Marken-Isolation, Pflichtangaben im Rechnungsblock, Seite vor den Ausweis-Seiten, stabiles Wiederholungs-Rendern ohne neue Nummer); `PdfTypographyTest` pinnt die Pflichtangaben der manuellen Rechnung nach der Fragment-Extraktion.
- **Payload-Integrität:** E2E-Tests validieren die physische Präsenz des signierten Payloads am Dateiende (EOF) mittels Byte-Stream-Analyse.

## 8. Nummernreservierung beim Erzeugen (RE-10, Owner-Entscheidung 2026-12-10)

Die Nummer auf dem gedruckten PDF ist die fiskalische Identität des Dokuments; sie darf je Marke kein zweites Mal gedruckt werden. Die bisherige `peek`-Vorschau blieb unverbindlich und konnte in zwei Sitzungen dieselbe Nummer auf zwei PDFs drucken.

- **Vorschau reserviert nichts.** `EaNumberSequenceService::peek()` und der Endpunkt `next-number` bleiben reine Lesevorgänge ohne Zählerverbrauch. Das Formular zeigt die Vorschau als „Vorschlag des Servers und wird erst beim Generieren reserviert“. Scheitert die Vorschau, bleibt das Feld leer und als *eigene Nummer* beschriftet — ein clientseitiger Zufallswert wird nie als Server-Vorschlag ausgegeben.
- **Reserviert wird exakt beim Erzeugen (PDF rendern/download).** In einer Transaktion: eine `R-<Jahr>-<Ziffern>`-Nummer hebt zuerst unter Zeilensperre den Kreis `r` (`reserveManualInvoiceNumber`/`raiseTo`) — die Abschlussvorbereitung serialisiert mit `next()` an derselben Sperre, und die nächste Vorschau kann die gedruckte Nummer nie wieder vorschlagen. Danach wird die Reservierungszeile geschrieben (`manual_invoice_number_reservations`, UNIQUE `(brand, invoice_number)`, SHA-256 über die kanonisierte Anfrage inkl. Betrag in ganzen Cent). Schlägt Rendern oder Marker fehl, rollt die Transaktion Reservierung und Zähleranhebung zurück: kein Dokument, keine verbrannte Nummer.
- **Eigentum und Freigabe.** Die Reservierung gehört der Marke der Erzeugung und dem einen Vorgang (Payload-Hash). Sie wird **nie freigegeben**: kein Löschen, kein Soft-Delete, kein Rückbau bei Nichtverwendung — eine gedruckte Nummer gehört für immer zu ihrem Dokument. Ein identischer Retry (gleiche Marke, Nummer, Anfrage) findet seine Zeile per Hash wieder und verbraucht keine zweite Nummer.
- **Kollisionen.** Ist die angefragte Nummer inzwischen vergeben (Reservierung, `ea_invoice_preparations` inkl. gelöschter Zeilen, gebuchte `ea_entries.receipt_no` inkl. gelöschter Buchungen, `invoice_snapshots`):
  - War sie unveränderte Server-Vorschau (`invoice_number_is_suggestion`), wird die nächste freie Nummer aus dem Kreis `r` reserviert und gedruckt (belegte Kandidaten werden übersprungen); Erzeugung scheitert nie an einer Vorschau-Kollision. Die tatsächlich gedruckte Nummer steht im Dateinamen, und das Frontend zeigt sichtbar („Die Nummer … war bereits vergeben; die Rechnung wurde mit … erstellt.“), danach ist das Feld als reserviert gesperrt.
  - War sie manuell getippt, antwortet der Server mit 422 „Die Rechnungsnummer … ist bereits vergeben. Bitte eine andere Nummer verwenden.“ und erzeugt nichts — eine stillschweigende Umnummerierung einer vom Nutzer gewählten Identität wäre falsch.
- **Abschlussvorbereitung.** Sie vergibt `R-` weiterhin aus `ea_number_sequences`(`next()`); weil die Reservierung den Zähler in derselben Transaktion angehoben hat, kann sie eine reservierte Nummer nie erneut vergeben, und die Vorschau (`EaInvoicePreparationService::invoiceNumberFloor`) berücksichtigt Reservierungen zusätzlich als Floor. Reserviert, aber noch nicht gedruckt existiert außerhalb der Erzeugungs-Transaktion nicht.
- **Schema-Entscheidung V105.** Neue Tabelle `manual_invoice_number_reservations` (`brand`, `invoice_number`, `payload_hash`, `amount_cents`, `invoice_date`, Timestamps). Begründung im Migrationskopf von `V105__create_manual_invoice_number_reservations.php`: der Zähler allein trägt keinen Payload-Fingerabdruck und keine freien Nummern; `invoice_snapshots` ist global über die Nummer indiziert (keine Marken-Isolation, falsche Domäne); `ea_invoice_preparations` gehört der Abschlussvorbereitung. **Kein Backfill** (bisher gedruckte Nummern sind nicht rekonstruierbar und bleiben unverändert), `down()` leer. Frontier: `features/tech/07-architectural-decisions.md` (AD-2).
- **Testnachweis:** `ManualInvoiceNumberReservationTest` (Vorschau verbraucht nichts; Erzeugung reserviert und nächste Vorschau ist höher; identischer Retry ohne Verbrauch; Rennfall mit Vorschau-Nummer erhält die nächste freie Nummer inkl. Dateiname; manuell getippte belegte Nummer 422; Vorbereitung/Buchung als belegte Quelle; Marken-Isolation; Abschlussvorbereitung setzt nach gedruckter Nummer fort), `EaNumberSequenceServiceTest` (Parse + Anhebung), `useInvoiceDraft.test.tsx`/`ManualDocumentHeader.test.tsx` (kein Zufalls-Fallback, ehrlicher Fehlerhinweis, reserviert-gesperrt, Umnummerierungs-Hinweis).

## 9. Browser-local drafts (RE-16)

- Unfertige Rechnungs- und Angebotsformulare werden getrennt nach authentifiziertem User, aktiver Marke und Dokumenttyp im `localStorage` dieses Browsers gespeichert. Beim erneuten Öffnen muss die Person ausdrücklich **Entwurf wiederherstellen** oder **Entwurf verwerfen** wählen, bevor das Formular bearbeitet wird. Das ist keine Server-, Geräte- oder Browser-übergreifende Speicherung und keine Sicherheitsgrenze; dieselbe Browser-Origin kann auf die gespeicherten Formulardaten zugreifen.
- Der versionierte, Zod-validierte Entwurf enthält Formularfelder, Positionen, Rabatte und die nötigen Bearbeitungsflags. Geldbeträge liegen dort ausschließlich als ganze Cent (`price_cents`); Mengen bleiben nach dem bestehenden Editorvertrag skaliert. Unbekannte Felder und Werte außerhalb der Schema-Grenzen werden verworfen.
- Keine Datei, kein PDF, kein Authentifizierungstoken und keine reservierte Rechnungsnummer wird gespeichert. Eine unveränderte Nummernvorschau wird nicht im Entwurf gehalten; die aktuelle, unverbindliche Vorschau wird nach der Wiederherstellung im Formular angezeigt (Abschnitt 8). Manuell eingegebene Nummern bleiben Teil des Entwurfs.
- Der Browser-Entwurf wird nach erfolgreicher PDF-Erzeugung gelöscht. Ein nicht unterstützter oder blockierter Browser-Speicher verhindert weder die Bearbeitung noch die PDF-Erzeugung.
- Ein PDF wird derzeit nur über `InvoiceController::generateManualInvoice()` erzeugt. Dieser Schreibpfad reserviert für Rechnungen innerhalb derselben Transaktion die Nummer und rendert anschließend das PDF; er ist deshalb kein sicherer Vorschaupfad. Eine PDF-Vorschau darf erst über einen gesonderten nebenwirkungsfreien Backend-Vertrag ergänzt werden.
