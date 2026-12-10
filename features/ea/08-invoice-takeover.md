# EAR · Automatische Übernahme versandter Rechnungen

Dieser Vertrag beschreibt den Geltungsbereich der automatischen
Rechnungsübernahme im Buchhaltungsmodell. Die aktuelle Migrationsfront steht
ausschließlich in AD-2 in
[`../tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md#ad-2)

## Geltungsbereich

Jede fiskalische Rechnung, die das Portal automatisch erstellt und zum Versand
freigibt, erzeugt genau eine Buchung in `ea_entries`. Fiskalisch ist nur die
`P-`-Nummer aus der gemeinsamen `InvoiceSequence`. Maßeinheit ist der
Sendepfad, nicht die Anzeige: der maßgebliche Schritt ist der durable
Versand-Claim, nicht der spätere SMTP-Status einer Queue.

Übernommen werden:

- Bestell-/Rechnungssnapshots: `InvoiceMailDispatcher::queueOnce()` nach dem
  durable `InvoiceSnapshot::claimInvoiceMailDispatch()`. Das umfasst die
  Checkout- und Mollie-Paid-Wege sowie die Sammelrechnung aus
  `InvoiceService::generateForOrg()`.
- Vertragsrechnungen: `ContractCloseService::createInvoice()` im selben
  Transaktionsrahmen wie der Abschluss der Vertrags-Position.

Nicht übernommen werden:

- **Lieferscheine (`L-`)** und **Angebote (`A-`)**. Ein Lieferschein hat nach
  [`../infrastructure/03-accounting-and-lifecycle.md`](../infrastructure/03-accounting-and-lifecycle.md)
  §2 keine fiskalische Rechnungsnummer; sein Bruttobetrag wird erst in der
  `P-`-Sammelrechnung realisiert. Beide Sendepfade laufen zwar durch
  `InvoiceMailDispatcher::queueOnce()`, dürfen aber keine eigene Buchung
  erzeugen — sonst würde derselbe Umsatz einmal je Lieferschein und einmal
  in der Sammelrechnung gebucht.
- **Payout-Auszüge.** Die buchhalterische Klassifikation der
  Fotografen-Auszahlungen ist nicht festgelegt; ohne Entscheidung wird keine
  Kategorie erfunden. D-58 regelt nur negative Korrekturen nach
  Monatsabschluss, nicht die Zuordnung der Auszahlung selbst.
- **Der manuelle Rechnungsdialog** (`InvoiceController::generateManualInvoice`)
  versendet nicht und löst damit keine automatische Übernahme aus; er liefert
  einen PDF-Download. Die Übernahme erfolgt ausschließlich über den separaten
  Upload eines gültig markierten Rechnungs-PDFs (siehe
  [Manuell erzeugte Rechnungs-PDFs mit Marker](#manuell-erzeugte-rechnungs-pdfs-mit-marker-d-132)).
  Angebote behalten nur den `%OFFER_JWT:`-Marker und buchen nie.
- Weitere automatisch erzeugte Dokumente ohne definierten Sendepfad in der
  Buchhaltung.

### Manuell vorbereitete Rechnungen (#87, D-95)

Der Dialog für vorbereitete Rechnungen war für bestehende Datensätze lesbar
und bezahlbar, hatte aber **keinen eigenen Einstieg mehr** und ist mit #312 als
toter Code entfernt (superseded). Der Einstieg in der Buchhaltung ist der
Datei-Upload (siehe
[Manuell erzeugte Rechnungs-PDFs mit Marker](#manuell-erzeugte-rechnungs-pdfs-mit-marker-d-132)).
Die vorbereitete Rechnung bleibt **unbezahlt**, bis das Zahlungsdatum gesetzt
wird; sie ist über die API abrufbar, hat aber keine UI-Ansicht mehr, ist noch
nicht buchhalterisch wirksam und erzeugt noch keine `ea_entries`-Zeile.

Erst `PUT /ea/invoice-preparations/{id}/mark-paid` mit dem Zahlungsdatum
schaltet hart auf bezahlt: genau eine Einnahme-Buchung entsteht mit
`external_id = invoice-preparation:<id>` (stabil aus der Vorbereitungs-ID,
#384) und `receipt_no = <Nummer>` — `null`, bis die Abschlussvorbereitung
die Nummer nachzieht; Altbuchungen mit `external_id = invoice:<Nummer>`
bleiben findbar. Ein zweiter Aufruf ist idempotent und erzeugt keine zweite
Buchung; eine bezahlte Vorbereitung darf nicht gelöscht werden. Die
Übernahme eines markierten, manuell erzeugten Rechnungs-PDFs nutzt dagegen
weiter `external_id = invoice:<Rechnungsnummer>` (siehe unten). Beide Pfade
sind **getrennt** idempotent — „zusammen höchstens eine Buchung" gilt für
sie nicht mehr, weil ihre Identitätsschlüssel verschieden sind; der
eindeutige Schlüssel `(brand, external_id)` wirkt je Pfad für sich (siehe
[Manuell erzeugte Rechnungs-PDFs mit Marker](#manuell-erzeugte-rechnungs-pdfs-mit-marker-d-132)).

### Manuell erzeugte Rechnungs-PDFs mit Marker (D-132)

`InvoiceController::generateManualInvoice()` hängt für Rechnungen — nicht für
Angebote — einen signierten Datenmarker `%EAINVOICE:<JWT>%` hinter die
unveränderten PDF-Bytes; Angebote behalten ausschließlich `%OFFER_JWT:`. Der
Download bleibt ein Download; die Buchung entsteht erst, wenn das PDF über
`POST /api/management/ea/documents/intake/manual-invoice` hochgeladen und dort
serverseitig erneut eingestuft wird. `EaInvoiceMarkerService` stellt den JWT mit
`doc_type = manual_invoice`, Brand, Rechnungsnummer, Datum im kanonischen Format
`Y-m-d`, `amount_cents` als ganzer Cent-Zahl und einer `jti` aus und verifiziert
ihn bei der Einstufung. Bei mehreren Markern gilt der letzte, am Ende angehängte;
ein kopierter Marker im frei gestalteten PDF-Text darf ihn nicht verdecken. Ein
nicht kanonisches Eingabedatum wird an der Grenze auf `Y-m-d` normalisiert, eine
Rechnung mit 0 Cent mit einer deutschen 422 abgewiesen. Der Marker ist eine
Inhaltsbindung, keine qualifizierte elektronische Signatur; vgl.
[D-132](08-invoice-takeover.md#d-132-ea-upload-klassifiziert-nach-markerart-ohne-doppelten-buchungspfad).

`EaDocumentIntakeService::takeover()` bucht genau **eine** Einnahme über
`EaInvoiceTakeoverService` mit `external_id = invoice:<Rechnungsnummer>`,
`receipt_no = <Rechnungsnummer>` und Quelle `SOURCE_MANUAL_INVOICE`; Datum und
Betrag stammen aus dem verifizierten Marker, alle Beträge bleiben ganze Cent.
Identität und Replay-Verhalten entsprechen den obigen Regeln: ein erneuter
Upload desselben Payloads ist ein No-op ohne zweite Buchung und ohne zweiten
Anlage-Audit, ein abweichender Payload überschreibt nichts und wird als
`invoice_takeover_conflict` auditiert. Der eindeutige Schlüssel `(brand,
external_id)` ist die letzte Instanz. `A-`- und `L-`-Nummern werden ausdrücklich
abgelehnt, weil `SOURCE_MANUAL_INVOICE` die fiskalische Nummernprüfung umgeht;
Angebote buchen nie. Signierte Portal-Dokumente mit `%EURDOC:`-Marker
(`monthly`, `berichtigung` und die weiteren Dokumentarten) laufen in den
Signaturpfad und werden nicht gebucht; alle übrigen Dateien öffnen die Vorschau
mit Zielaktionen und bearbeitbarer Vorlage in den bestehenden Dialogen, ohne
direkte Buchung aus OCR-Werten.

Der Monatsschutz folgt
[D-136](04-data-model.md#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis)
(nicht mehr der harten Sperre aus D-97): ein abgeschlossener oder
signierter Zielmonat wird **nicht** abgewiesen. Eine neue Buchung wird
angelegt, der Beleg gespeichert und der Monat danach automatisch dirty
markiert (`EaDocumentIntakeService` ruft `markDirty()` nur bei einer neu
erzeugten Buchung); ein Replay in einen zwischenzeitlich gesperrten Monat
bleibt ein No-op ohne neuen Beleg und ohne Markierung. Nachweise:
`ManualInvoiceMarkerTest.php`,
`EaInvoiceMarkerServiceTest.php`, `EaDocumentIntakeServiceTest.php` und
`EaManualInvoiceIntakeApiTest.php`.

## Identität und Wiedergabe

Die externe ID ist `invoice:<Rechnungsnummer>` — für die Snapshot- und
Vertragsübernahme sowie den Marker-Intake; eine bezahlte
Rechnungsvorbereitung trägt dagegen `invoice-preparation:<id>` (#384, s. o.).
Die Rechnungsnummer der Snapshot-Quellen stammt aus
der gemeinsamen `InvoiceSequence` und ist Primary Key von
`invoice_snapshots`; sie ist damit für diese Quellen stabil. Der
eindeutige Schlüssel ist `(brand, external_id)` — je Pfad für sich.

- Ein Replay mit identischem Betrag, Datum, Belegnummer, Betriebsanteil und
  Quelle ist ein No-op: es entsteht keine zweite Buchung und kein zweiter
  Anlage-Audit.
- Ein Replay mit abweichendem Payload überschreibt nichts. Der bestehende
  Eintrag bleibt maßgeblich; der Konflikt wird als Audit-Eintrag
  `invoice_takeover_conflict` festgehalten.
- Replays erreichen die Übernahme auch dann, wenn der Versand-Claim bereits
  gesetzt ist (etwa bei Snapshots aus der Zeit vor der Übernahme).
- Ein Opt-out je Dokument unterdrückt die Buchung und wird als
  `invoice_takeover_opted_out` auditiert. Ohne gesetztes Opt-out gilt die
  Übernahme. Das Flag ist für einen künftigen UI-Schalter reserviert; die
  automatischen Pfade rufen ohne Opt-out auf.
- Das Überspringen eines Nicht-Rechnungsdokuments wird als
  `invoice_takeover_skipped_non_invoice` auditiert, ohne eine Buchung zu
  erzeugen.
- Ein Snapshot aus einem Regeljahr (2024/2025) wird als
  `invoice_takeover_skipped_booking_year` auditiert — ebenfalls ohne Buchung,
  und ohne den Sendepfad abzubrechen.
- Parallele Schreiber werden über die Row-Locks der Aufrufer auf Snapshot bzw.
  Vertrag serialisiert. Der Unique-Index `(brand, external_id)` ist die letzte
  Instanz: seine Verletzung bricht den Sendepfad ab (fail closed), statt still
  eine zweite Buchung zu erzeugen.

## Buchungsinhalt

| Feld | Wert |
|---|---|
| `direction` | `income` |
| `amount_cents` | `total_gross` des Rechnungssnapshots, ganzzahlige Cent |
| `business_share` / `business_amount_cents` | `100` / identisch mit `amount_cents` |
| `year`, `month`, `day` | aus dem Erstellungsdatum des Snapshots; nur Buchungsjahre ab 2026 |
| `kind_type`, `category` | `Dienstleistung`, `Rechnung` |
| `e1a_code` | `9040` (Referenz-Fallback EUE-008 für betriebliche Einnahmen) |
| `receipt_no` | Rechnungsnummer |
| `note` | `Automatische Übernahme: <Quelle>` |

Es gibt keine Float- und keine gerundeten Euro-Werte im Schreibpfad. Ein Jahr
vor 2026 (2024 und 2025 sind reine Regeljahre) erzeugt **keine** Buchung und
keine Exception: die Übernahme wird übersprungen und als
`invoice_takeover_skipped_booking_year` auditiert, der Versand läuft weiter. Ein
negativer Betrag bleibt ein Fehler und bricht ab; die Sendung wird nicht mit
einer halben Buchung freigegeben.

## Mandantenfähigkeit und Audit

Brand und externe ID werden gemeinsam gelesen und geschrieben. Die Quelle
liefert den Brand; fehlt er, gilt `BrandRegistry::currentId()`. Ein Replay aus
einem anderen Mandanten trifft daher nicht auf den Eintrag des ersten Mandanten.
Jede erstmalige Übernahme, jeder Konflikt, jedes Opt-out und jeder übersprungene
Lauf (Nicht-Rechnung, Regeljahr) erzeugt einen
`ea_audit_logs`-Eintrag mit demselben Brand und nur fachlichen Feldern
(Quelle, externe ID, Rechnungsnummer, Jahr, Cent-Betrag, Betriebsanteil).

## Korrekturen einer übernommenen Buchung (Portal #71)

Eine **Rechnungskorrektur** dokumentiert eine extern bereits ausgeführte
Teilrückzahlung einer automatisch übernommenen Rechnung. Sie ist eine
**negative Einnahme** (Erlösminderung) im selben Journal, keine
Betriebsausgabe: aus 100,00 € ursprünglichem Erlös und 70,00 € Rückzahlung
wird ein Nettoerlös von 30,00 €. Es wird **keine Zahlung und keine Mollie-
Erstattung ausgelöst**; die Umsatzsteuer-Korrektur bleibt außerhalb dieses
Vertrags. Eine neue Signatur ist ohne gesonderten Vertrag ebenfalls nicht
Teil der automatischen Übernahme.

`POST /ea/entries/invoice-corrections` sucht die Ursprungsbuchung
brand-scoped **zweistufig**: zuerst über
`external_id = invoice:<Rechnungsnummer>`, sonst über
`receipt_no = <Rechnungsnummer>` mit `external_id` im Präfix
`invoice-preparation:` (bezahlte Rechnungsvorbereitung, #384); eine
unbekannte oder fremde Rechnung ist ein 404. Der Rückzahlungsbetrag muss mindestens
1 Cent sein; die **Summe aller Teilrückzahlungen** dieser Rechnung darf den
Rechnungsbetrag nicht überschreiten. Das Jahr muss unterstützt sein, Monat
und Tag gültig und der Grund nicht leer. Zielzeitraum ist der Zeitraum der
Rückzahlung: Jahr und Monat dürfen vom Rechnungsdatum abweichen (etwa eine
Erstattung im Folgejahr mindert das EÜR-Ergebnis des Folgejahres), eine
Kopplung an das Ursprungsdatum gibt es nicht. Ein abgeschlossener oder
signierter Zielmonat wird **nicht** mit 422 abgewiesen: die
Korrekturbuchung wird angelegt, und der Monat wird danach automatisch
dirty markiert (D-136; die Route ist vom zentralen Guard ausgenommen und
markiert selbst).

| Feld | Wert der Korrekturbuchung |
|---|---|
| `direction` | `income` (negative Einnahme, keine Ausgabe) |
| `amount_cents` | `-refund_cents` |
| `business_share` / `business_amount_cents` | `100` / `-refund_cents` |
| `kind_type`, `category` | `Dienstleistung`, `Rechnungskorrektur` |
| `e1a_code` | `9040` (Referenz-Fallback EUE-008) |
| `receipt_no` | Rechnungsnummer der Ursprungsrechnung |
| `description` | `Rechnungskorrektur: <Grund>`, auf 190 Zeichen gekürzt |
| `note` | `null` |
| `external_id` | `invoice-correction:<Rechnungsnummer>:<refund_cents>:<year>-<month>-<day>` |

Die externe ID ist deterministisch; der Unique-Index `(brand, external_id)`
macht einen Replay zum No-op: ein zweiter Aufruf liefert 201 mit derselben
Buchung, ohne zweite Zeile und ohne zweiten Audit-Eintrag — auch dann, wenn
der Zielmonat inzwischen abgeschlossen wurde. Der Audit-Eintrag
`invoice_correction_created` enthält nur fachliche Felder (Rechnungsnummer,
Rückzahlungs- und Restbetrag in Cent, Jahr, Monat, Betriebsanteil), keine
Dateiinhalte und keine Secrets.

## Owner Decisions

### D-80: Internal-only invoice takeover — no external integration API

The invoice takeover is inside the portal: the rest of the portal software may add bookings, nothing external is in scope, and there is no public import endpoint, machine credential, scope-token contract, `Idempotency-Key` requirement or rate-limit contract — the external-API pillar of issue #53 is a deliberate N/A. See D-71 and D-72.

### D-132: EA-Upload klassifiziert nach Markerart ohne doppelten Buchungspfad

Der EA-Upload akzeptiert Dateien nach ihrer Markerart und klassifiziert sie **einmal** anhand der Markerart; bei fehlender oder ungültiger Markerart wird abgelehnt (fail closed), und einen doppelten Buchungspfad gibt es nicht. **Eigene manuell erzeugte Rechnungs-PDFs** mit gültigem signiertem, maschinenlesbarem Datenmarker werden über `EaInvoiceTakeoverService` als **genau eine** Einnahme mit `external_id = invoice:<Rechnungsnummer>` und `SOURCE_MANUAL_INVOICE` übernommen; **Angebote buchen nie**, und `A-`/`L-`-Nummern werden ausdrücklich abgelehnt, weil `SOURCE_MANUAL_INVOICE` die fiskalische Nummernprüfung umgeht. Die Übernahme ist idempotent: ein erneuter Upload desselben Payloads ist ein No-op, ein abweichender Payload ein auditierter Konflikt ohne Überschreiben. Der PDF-Download der manuellen Rechnung bleibt ein Download; der Upload kommt zusätzlich hinzu, und bereits vorbereitete Rechnungen bleiben unangetastet — kein Backfill, keine Löschung.

**Signierte Monats- und Berichtigungs-PDFs** mit `%EURDOC:`-Marker gehen in den Signaturpfad (`storeSigned`) und werden ausdrücklich **nicht** als Rechnung gebucht.

**Alle anderen Dateien** öffnen einen Vorschau-Dialog mit Zielaktionsauswahl — mindestens „Ausgabe erfassen" und „Einnahme erfassen", je nach Fall auch „Signatur hochladen" oder „Beleg zuordnen" —, der den passenden **bestehenden** Dialog mit den verfügbaren Werten vorbelegt. Es wird nichts gebucht, bevor der Nutzer im Ziel-Dialog bestätigt; OCR-Werte sind nur Vorschläge und nie Buchungsquelle, und Abbrechen hat keine Seiteneffekte.

Querschnitt: Beträge ausschließlich ganze Cent in State, API, Datenbank und JWT; deutsche Euro-Texte erst an der Anzeigegrenze; deutsche Fehlermeldungen mit konkreter Ursache (Signatur fehlt oder verändert, fremder Beleg, doppelte Nummer). Am 2026-12-02 ersetzt diese Entscheidung den bisherigen Ausschluss in [`features/ea/08-invoice-takeover.md`](08-invoice-takeover.md) („dort entsteht nur ein PDF-Download und gerade keine Buchung"). Issue [#290](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/290), [#291](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/291), [#294](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/294), [#296](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/296).
