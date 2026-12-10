# Belegnummern im Abschluss (#383, #384, #385)

Owner-Entscheidung vom 2026-12-10. Dieses Dokument ist der bindende Vertrag; die Umsetzung liegt in den Issues #383, #384 und #385.

## 1. Regel

**Eine Belegnummer darf ausschließlich bei der Abschlussvorbereitung vergeben werden.** Entwürfe, Vorschauen, das Anlegen eines Guts und eine Anteilsänderung erzeugen keine Nummer. `EaNumberSequenceService::peek()` und `raiseTo()` bleiben erlaubt, weil sie keine Lücke erzeugen; `next()` darf nur aus der Abschlussvorbereitung stammen.

Ausnahmen, die ausdrücklich entschieden sind:

- **Manuelle Rechnung beim Erzeugen (RE-10, Owner 2026-12-10).** Das auf dem Kundendokument gedruckte `R-<Jahr>-<Ziffern>` wird nicht erst in der Abschlussvorbereitung, sondern atomar bei der PDF-Erzeugung reserviert (`InvoiceController`, `reserveManualInvoiceNumber`): Die Reservierung hebt den Kreis `r` in derselben Transaktion an und schreibt die Reservierungszeile (`manual_invoice_number_reservations`). Die Vorschau bleibt `peek` ohne Verbrauch. Die Abschlussvorbereitung vergibt ihre `R-`Nummern weiter aus demselben Kreis (`next()`) und setzt daher hinter jeder gedruckten manuellen Nummer fort — sie kann eine reservierte Nummer nie erneut vergeben. Vertrag: `features/ecommerce/05-manual-invoices.md`, Abschnitt 8.
- **Genau 0 % Betriebsanteil** erzeugt dauerhaft keinen Eigenbeleg und keine Nummer (#383). Rein privat genutzte Güter haben keine fiktive AfA.
- Ein **Änderungsbeleg `NEÄ-…`** entsteht bei einer Anteilsänderung nach Abschluss des Dezembers. Er gilt als Abschlussvorbereitung der *Berichtigung*: die Nummernvergabe gehört in die Vorbereitung der Berichtigungs-PDF, nicht in die Zeit nach `close()`.

## 2. Lebenszyklus

1. **Entwurf** — Stammdaten und Betriebsanteil werden gespeichert. **Keine Nummer existiert.** Buchungen und Belege dürfen dagegen bereits ohne Nummer bestehen: die interne Ausgabe samt verschlüsseltem Beleg ab ihrer Erzeugung (`receipt_no: null` an Buchung und Dokument), der Beleg der Nutzungseinlage mit Betrag und `nutzungseinlage_beleg_created_at` ab der Plananlage, die Entnahme-Buchung ab der Anlage des Guts und die 31.12.-Buchung einer Nutzungseinlage ab ihrer Erstellung über den Anteils-Sync — jeweils ohne Belegnummer, bis die Vorbereitung sie nachzieht.
2. **Abschlussvorbereitung** — ein expliziter `POST`-Schritt vor dem PDF-Download vergibt die Nummern aller fälligen Entitäten und schreibt die fälligen Buchungen. Die Nummer steht damit in der signierten Monats-PDF.
3. **Signatur** — die heruntergeladene PDF wird signiert und hochgeladen. Zwischen Vorbereitung und Upload ändert sich nichts, was die PDF-Textprüfung (`stale_content`) auslösen würde.
4. **Abschluss** — `EaMonthCloseService::close()` übernimmt den vorbereiteten Stand; er ist idempotent und selbst kein Nummernauslöser. `blockingClose()` bleibt lesend.

Die PDF-Download-URL ist heute ein GET-Link. Weil eine Nummernvergabe auf GET die Idempotenz bricht, führt die Abschlussvorbereitung über einen eigenen `POST`-Endpunkt (`POST /management/ea/closing-preparation`), den die UI vor jedem Monats-, Jahres- und Anlagen-PDF sowie im Signaturdialog beim Download bzw. vor der Signaturerfassung aufruft. Die GET-Endpunkte `EaPdfController::monthly()`, `annual()` und `assets()` bleiben dadurch ohne Schreibzugriff; nur `EaDocumentController::createCorrection()` (selbst ein POST) ruft die Vorbereitung serverseitig auf, bevor er die Berichtigungs-PDF rendert.

Asset-gebundene Belege (Owner-Entscheidung 2026-12-10): Ein Beleg wird immer mit seinem Gut erstellt und ohne Systemnummer hochgeladen (`month` Pflicht, `receipt_no` als `null` gespeichert, Verknüpfung über `ea_asset_documents`). Erst die Abschlussvorbereitung des Buchungsjahrs des Belegs setzt seine Nummer — mit der in dieser Vorbereitung vergebenen `ANG`-Nummer des Guts. Die Belegnummer folgt damit immer der Gutnummer, nie einer Lieferanten- oder Dateinummer; das Füllen der Belegnummer ist kein Buchungsschreibzugriff und schreibt nie eine Buchung in einen gesperrten Monat.

## 3. Geltungsbereich — alle sieben Nummernkreise

| Serie | Feld heute | Neuer Zeitpunkt |
|---|---|---|
| `ia` interne Ausgabe | `ea_entries.receipt_no`, `ea_documents.receipt_no`, Speicherpfad | Abschlussvorbereitung des Buchungsmonats |
| `wechsel` Verzeichniswechsel | `ea_documents.receipt_no`, PDF-Bytes, Audit | Abschlussvorbereitung des Wechselmonats |
| `ang` Anlagegut-Rechnungsnummer | `ea_assets.invoice_no` (NOT NULL), Entnahme-Idempotenz | Abschlussvorbereitung des Anschaffungsjahrs |
| `r` Rechnungsvorbereitung | `ea_invoice_preparations.invoice_number` (NOT NULL, unique), `external_id` beim Bezahlen | Abschlussvorbereitung des Rechnungsjahrs |
| `ne` Nutzungseinlage | `ea_asset_years.nutzungseinlage_beleg_no` | Abschlussvorbereitung des Buchungsjahrs |
| `ne` private Gruppe | `ea_asset_group_years.nutzungseinlage_beleg_no` | Abschlussvorbereitung des Buchungsjahrs |
| `neä` Änderungsbeleg | `ea_entries.receipt_no`, Replay-Key | Vorbereitung der Berichtigungs-PDF |

Bestehende Nummern bleiben byte-identisch und werden nie neu vergeben. Jeder Allokator prüft zuerst das vorhandene Feld. Bestehende `EB-…`-Formen werden nicht umgeschrieben.

Reisebelege nutzen einen eigenen, scanbasierten Kreis (`TravelReceiptNumberGenerator`) und sind von dieser Regel nicht betroffen.

## 4. Buchungen der Anlagegüter im Dezember

Der AfA-Journal-Eintrag eines Anlageguts bleibt auf den **31.12.**, wird aber erst in der Abschlussvorbereitung des Jahres erzeugt — unabhängig vom Anschaffungsmonat. Die Beträge stammen unverändert aus der gespeicherten Jahreszeile (`business_use_cents`). Die Halbjahres-AfA (Kauf ab Juli, Gebäude, Ausscheiden) bleibt in der Planberechnung erhalten; der Zeitpunkt der Buchung verändert keine Beträge.

Nicht Teil dieser Entscheidung: die Entnahme bei Anschaffung und die Veräußerungsbuchung. Die dokumentierte Januar-Wirkung einer betrieblichen Anteilsänderung (D-136, `features/ea/04-data-model.md`) bleibt unverändert.

## 5. Sichtbarkeit (#385)

Ein gespeicherter Buchungszustand wird dauerhaft aus den Daten abgeleitet (verknüpfte `ea_entry_id` bzw. `booked_at`), nicht aus einer verschwindenden Meldung. Der Beleg der Nutzungseinlage ist erkennbar als interaktives Element dargestellt; die Read-Only-Detailansicht bleibt. Bei 0 % gibt es keinen Beleg und keine Detailaktion.

## 6. Schema-Entscheidung V104

Zwei Felder sind heute `NOT NULL` und können die Nummer nicht bis zum Abschluss offenlassen:

- `ea_assets.invoice_no` (`string(64)`) wird **nullable**. Die Idempotenz der Entnahme wechselt von `receipt_no = invoice_no` auf einen stabilen, brand-scoped `external_id` aus Anlagegut-ID, Positionsschlüssel und Jahr; `receipt_no` wird in der Abschlussvorbereitung nachgezogen.
- `ea_invoice_preparations.invoice_number` wird **nullable**; der Unique-Index `(brand, invoice_number)` bleibt und lässt mehrere NULL-Werte zu. `external_id` einer bezahlten Rechnung wird aus der stabilen Vorbereitungs-ID statt aus der Nummer abgeleitet und in der Vorbereitung nachgezogen.
- Neue Tabelle `ea_asset_directory_switches` für den Verzeichniswechsel: sie speichert u. a. den Namens-Snapshot des Guts zum Wechselzeitpunkt (`name`), weil Nummer und Beleg erst in der Abschlussvorbereitung entstehen und den damaligen Namen tragen müssen.

Kein Backfill: alle bestehenden Nummern bleiben byte-identisch, keine Zeile wird gelöscht oder umgeschrieben. `down()` ist leer: deployte Migrationen werden nie zurückgerollt (Repo-Regel in `backend/AGENTS.md`). Die Frontier ist ausschließlich in `features/tech/07-architectural-decisions.md` (AD-2) zu führen.

## 7. Audit und Prüfbarkeit

Audit-Einträge entstehen weiterhin beim fachlichen Ereignis, tragen aber bis zur Vorbereitung keine Nummer. Die Nummernvergabe schreibt einen zusätzlichen Audit-Eintrag mit Entität, Jahr und vergebener Nummer. Historische Audit-Zeilen werden nicht nachträglich umgeschrieben. Jede Allokation ist idempotent und brand-scoped.

## 8. Produktionsbestand

Vor dem Deploy sind Nutzungseinlagen mit 0 % Betriebsanteil und vergebenen `NE-2026-…`- bzw. historischen `EB-…`-Nummern im Produktionsbestand erfasst. Nach dem Deploy werden die Nummern der 0-%-Güter in den buchbaren Jahren ab 2026 entfernt; Pre-2026-Zeilen bleiben als historische Regeljahre unangetastet. Die Bereinigung ist ein bewusster, separat nachgewiesener Datenschritt und kein Bestandteil einer Migration.
