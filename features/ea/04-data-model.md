# EAR-Datenmodell und Persistenz

**Status:** gültig für Wirtschaftsjahr 2026

## Grundsätze

- Jede Entität trägt eine Brand-Zuordnung (`brand`). Abfragen laufen über
  `forCurrentBrand()`; fremde IDs sind nicht adressierbar und enden als 404.
- Geld ist ausschließlich ganzzahlige Cent (`*_cents`), Zeit ganzzahlige
  Minuten. Es gibt keine Float-Spalten.
- Betriebsanteile sind ganze Prozent 0–100 in 5-%-Schritten; die API nimmt
  0–100, der Katalog nennt 0.0–1.0, die Umrechnung passiert an der Lesegrenze.
- Es gibt nur das Wirtschaftsjahr 2026; Jahresfelder werden serverseitig
  validiert.
- Das Schema folgt der Anforderung
  [`data-model-requirements.md`](../eur/cleanroom/artifacts/verification/requirements/data-model-requirements.md),
  nicht einem kopierten Zielschema.

## Tabellen

| Tabelle | Inhalt | Pflichtfelder / Regeln |
|---|---|---|
| `ea_customers` | Kunden | Name, Brand; Löschen nur Archivieren |
| `ea_projects` | Projekte | Name, Brand, aktiv/archiviert |
| `ea_entries` | Buchungen (Einnahme/Ausgabe) | Jahr 2026, Monat 1–12, Richtung, Art, Betrag in Cent, Betriebsanteil in 5-%-Schritten, Belegnummer, optionale externe ID der Rechnungsübernahme |
| `ea_assets` | Anlagegüter | Interne Belegnummer `ANG-<Jahr>-<NNNN>` (serverseitig vergeben, schreibgeschützt), optionale Rechnungsnummer des Lieferanten (`supplier_invoice_no`), Anschaffungsdatum, Kosten in Cent, Wirtschaftsgutart (`movable`/`building`/`land`), Nutzungsjahre 0/2–99 (bei Grund und Boden leer), Betriebsanteil 0–100 % in 5-%-Schritten (bei genau 50 % wählbarer Scope, D-131), AfA-Kennzahl (nicht bei Grund und Boden), Methode, Gebäudesatz 2,5 %/1,5 % |
| `ea_asset_years` | AfA- und Privatnutzungsplan je Jahr | Jahr, Methode, AfA in Cent, Restbuchwert in Cent, Privatanteil, Status; Nummer/Cent/Zeitpunkt des Belegs der Nutzungseinlage (`nutzungseinlage_beleg_*`, V089) |
| `ea_audit_logs` | Audit | Aktion, Akteur, Objekt; keine Dateiinhalte und keine Secrets |
| `ea_travel_trips` | gespeicherte Reisezeilen (D-83a, #285) | Jahr 2026, Brand, Fahrzeug, Kilometer, Land, Tage, Nächte, Geschäftstage/-nächte, Tag-/Nachtplan als JSON, abgeleiteter Betriebsanteil; Cent-Beträge vom Server berechnet, optionale Ist-Fahrt- und Ist-Nächtigungskosten in ganzen Cent |
| `ea_warehouse_entries` | Wareneingangsbuch WEB (D-83b) | Jahr 2026, Monat, Tag, Lieferant, Warenbezeichnung, Belegnummer, Ausgaben-Art, Betriebsanteil aus dem Katalog |

Die Migrationen sind überwiegend additiv; Backfill-Ausnahmen sind in den
einzelnen Schema-Entscheidungen dokumentiert (V079, V084; reine Umbenennungen V075, V089). Der aktuelle Stand
steht ausschließlich in
[`features/tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md#ad-2).

### Schema-Entscheidung V062 (Journal, Belege, Monat)

**Schema.** `ea_entries` erhält nullable `day`, `category`, `description`;
bestehende Zeilen bleiben ohne Tagesdatum gültig (Monat bleibt Pflichtfeld).
Neu: `ea_documents` (Belegmetadaten, Prüfsumme, privater Pfad), `ea_hours`
(Minuten), `ea_warehouse_entries` (Wareneingang in Cent), `ea_applications`
(Anträge), `ea_signatures` (Signaturstatus) und `ea_monthly_reports`
(Monatsstatus, eindeutig je Brand/Jahr/Monat). Alle Tabellen tragen `brand`,
Geld ist `*_cents`, Zeit `minutes`; es gibt keine Float-Spalten.

**Backfill.** Keiner. Bestehende Buchungen haben kein Tagesdatum; die Anzeige
zeigt dann nur den Monat. Ein Monatsbericht entsteht erst beim Abschluss.

**Rollback.** `down()` ist nach Repository-Policy leer. Der additive Weg
lässt bestehende Buchungen unverändert; neue Tabellen sind unabhängig.

Nachtrag 2026-11-29 ([D-116](../owner-decisions.md#d-116-stunden-tragen-datum-und-uhrzeit),
Issue #119): `ea_hours` trägt **Datum und Uhrzeit** statt eines Tags; Monat und
Sortierung leiten sich aus dem Zeitstempel ab. Die additive Migration und ihr
Backfill (Tag *N* → *N.* des Monats) sind unten als eigene Schema-Entscheidung
dokumentiert.

### Schema-Entscheidung V063 (#34)

**Schema.** `ea_assets` erhält `category` (nullable, Kategorievorschlag aus
dem Referenzkatalog), `is_private_investment` (bool, default false — der
ursprüngliche Name des Nutzungseinlagen-Flags; der aktuelle Name ist
`is_nutzungseinlage`, siehe §V084 „Kanonische Bezeichner der Nutzungseinlage"
unten), `switched_to_linear_at` (timestamp, nullable) und `switch_reason`
(text, nullable). `ea_asset_years` erhält `ea_entry_id`
(nullable FK auf `ea_entries`) und `booked_at` (timestamp, nullable) für die
idempotente Jahresabschlussbuchung.

**Backfill.** Keiner. Bestehende Anlagegüter bleiben ohne Kategorie und ohne
Wechselmarkierung; die Ableitung aus vorhandenen Jahreszeilen (`method=linear`)
bleibt als Lesefallback erhalten. Bereits gebuchte AfA-Jahre werden nicht
nachträglich verbucht.

**Rollback.** `down()` ist leer. Die neuen Spalten sind nullable; ein Entfernen
würde nur Kategorie, Wechselgrund und Buchungsverknüpfung verlieren, nicht die
AfA-Plane selbst. Ein Rückwechsel auf degressiv bleibt fachlich gesperrt, weil
es keinen Schreibpfad gibt, der `method` nach einem Wechsel wieder auf
`degressiv` setzt.

### Schema-Entscheidung V065 (automatische Rechnungsübernahme)

**Schema.** `ea_entries` erhält nullable `external_id` (190) und den
Unique-Index `(brand, external_id)`. `receipt_no` bleibt Freitext für
Handbuchungen und CSV-Import und wird nicht als Identitätsfeld benutzt: es ist
weder eindeutig noch technisch kontrolliert und würde mit menschlich
vergebenen Belegnummern kollidieren. Die externe ID der Übernahme ist
`invoice:<Rechnungsnummer>`; die `invoice_snapshots`-PK stammt aus der
gemeinsamen `InvoiceSequence` und ist damit quellenübergreifend stabil. Der
Brand ist Teil des Schlüssels, damit gleiche Nummern verschiedener Mandanten
getrennt bleiben.

**Backfill.** Keiner. Bereits vorhandene Buchungen behalten `external_id =
null` und werden nicht nachträglich einer Rechnung zugeordnet. Ein Replay
einer bereits versandten P-Rechnung erzeugt erst beim erneuten Durchlauf des
Sendepfads eine Übernahme; Lieferscheine und Angebote sind keine Buchungsquellen.

**Rollback.** `down()` ist nach Repository-Policy leer. Die Spalte ist
nullable; ein Entfernen würde nur die Zuordnung zur Quelle verlieren, nicht
die Buchung selbst. Ohne Unique-Index ist ein Replay-Schutz nicht mehr
datenbankseitig garantiert — das ist der Grund für den Index.

Der fachliche Vertrag der Übernahme steht in
[`08-invoice-takeover.md`](08-invoice-takeover.md).

### Schema-Entscheidung — signierte Fassung eines Belegs

**Schema.** `ea_documents` erhält fünf nullable Spalten für die extern
signierte Fassung: `signed_storage_path` (255), `signed_sha256` (64),
`signed_mime_type` (40), `signed_size_bytes` (bigint) und `signed_at`
(timestamp). Die Additionsreihenfolge steht in der AD-2-Frontier.
Der private Pfad der signierten Datei wird verschlüsselt auf dem `local`-Disk
gehalten; die Antwort des Uploads enthält ihn als Metadatum, niemals eine
öffentliche URL. `signed_at` ist zugleich die zeitliche Grenze des
Berichtigungs-PDFs (#268): Audit-Zeilen mit `created_at` nach diesem Zeitpunkt
gelten als Änderungen nach der Signatur. Ein Berichtigungs-PDF bleibt ein
eigener `ea_documents`-Eintrag mit eigenem Signaturzustand; es verändert weder
die signierte Monatsbericht-PDF noch deren `signed_at`.

Die ursprünglichen Spalten
(`storage_path`, `sha256`, `size_bytes`, `mime_type`, `original_name`) bleiben
beim Signatur-Upload unverändert. Der Status wechselt von `unsigned` nach
`signed`.

**Backfill.** Keiner. Bestehende Belege bleiben ohne signierte Fassung; es
gibt keine automatische Ersetzung durch Altdaten und keine Annahme, ein
vorhandenes `ea_signatures`-Zeichen sei eine hochgeladene Datei.

**Rollback.** `down()` ist nach Repository-Policy leer. Die neuen Spalten sind
nullable; ein Entfernen würde nur die signierte Fassung und ihre Metadaten
verlieren, nicht den ursprünglichen Beleg oder seine Audithistorie.

**Grenze der Aussage.** Die geprüfte Bindung ist CONTENT-IDENTITY: Der Marker
im unsigned PDF trägt einen signierten JWT-Hash der Ursprungsbytes; beim
Wiedereingang müssen die Upload-Bytes mit den gespeicherten Bytes beginnen und
der Marker muss Marke, Art, Jahr, Monat und diesen Hash binden. Zusätzlich
verifiziert `EaPdfSignatureService` (D-84) den eingebetteten CMS-/PKCS#7-Block
mit der PHP-Bibliothek `lsnepomuceno/signet-pdf`: der `/ByteRange` muss bei 0
beginnen und die Ursprungsbytes abdecken, die Signatur muss über genau diese
Bytes kryptografisch gültig sein und die gesamte Datei abdecken. Das ist
weiterhin **keine** qualifizierte elektronische Signatur: kein Trust-Store,
keine Ketten- oder Revocation-Prüfung, kein Netzwerkzugriff und kein `pdfsig`
im Deployment-Image. `isTrusted` wird nicht ausgewertet. Ein erfolgreicher
Upload besagt, dass eine verifizierbare Signatur über dem Inhalt unseres Belegs
liegt — nicht, dass ein Signer vertrauenswürdig ist.

### Schema-Entscheidung V067 (Reisezeilen, D-83a)

**Schema.** Neue Tabelle `ea_travel_trips` mit den Eingaben des bestehenden
`travel/calc`-Endpunkts (`year`, `month`, `vehicle`, `kilometres`, `passengers`,
`country`, `days`, `meals`, `with_receipts`, `business_share`) und den vom Server
berechneten `kilometre_cents`, `day_cents`, `night_cents`, `total_cents`,
`business_cents` sowie `note`. Wie im AfA-Plan wird das Ergebnis beim Anlegen
berechnet und gespeichert, nicht bei jeder Anzeige neu erzeugt. Geld ist
ausschließlich ganzzahlige Cent, Anteile ganze Prozent in 5-%-Schritten; es gibt
keine Float-Spalten. Die Tabelle trägt `brand` und wird über `forCurrentBrand()`
gescoped; der Index `(brand, year, month)` deckt die Monatsansicht ab.

**Backfill.** Keiner. Reisen existierten vorher nur als flüchtige
Berechnungsergebnisse ohne Identität und werden nicht nachträglich angelegt.
Die bestehenden Journale und Auswertungen werden nicht umgeschrieben; die
neue Tabelle ergänzt die Monatsansicht, ohne Summen zu verdoppeln, solange
keine Reisezeile gespeichert ist.

**Rollback.** `down()` ist nach Repository-Policy leer. Die Tabelle ist additiv
und verändert keine bestehende Tabelle; ein Entfernen würde nur gespeicherte
Reisen und ihre Audit-Hinweise verlieren, nicht Buchungen, AfA-Pläne oder
Belege. Der schreibende Pfad (`POST travel`) ist die einzige Quelle neuer
Zeilen und fällt mit der Tabelle weg.

**Stand seit #285 (superseded):** `business_share` in `ea_travel_trips` ist
kein Eingabewert mehr, sondern ein vom Server aus `business_cents / total_cents`
abgeleitetes Kompatibilitätsfeld. Die Aufteilung liegt in den neuen Spalten;
Bestandszeilen ohne Aufteilung bleiben Aggregatzeilen (siehe V088).

### Schema-Entscheidung V088 (Tages-/Nachtaufteilung, Issue #285)

**Schema.** Additive nullable Spalten an `ea_travel_trips`: `nights`,
`business_days`, `business_nights` (ganze Einheiten), `day_plan` und
`night_plan` (JSON: je Zeile `day`/`night`, `business`, `cents`, `reason`, bei
Nächten zusätzlich `actual_cents`) sowie `night_business_cents` (ganze Cent für
die Buchung mit eigenem Übernachtungsbeleg). Kein Index: die Werte werden
angezeigt und gebucht, nicht als Suchschlüssel verwendet. Der einmalige
Rundungsrest liegt in der letzten bezahlten Zeile, deshalb summieren sich die
Zeilen zum gespeicherten Gesamtbetrag.

**Backfill.** Keiner. Bestandszeilen behalten `null` und werden in der API als
`null` ausgeliefert; die UI zeigt `Keine Tages-/Nachtaufteilung gespeichert`.
Für die 15-Nächte-Kappe zählt bei ihnen weiterhin `days` als Geschäftsnächte;
`month = null` gehört zu keinem Monatsbudget. Der Buchungsdienst liest
`night_business_cents` direkt und rechnet keinen Anteil mehr auf die Pauschale
an; nur Bestandszeilen ohne diese Spalte fallen auf ihren gespeicherten
Gesamtbetrag zurück.

**Rollback.** `down()` bleibt nach Repository-Policy leer; älterer Code liest
die bisherigen Spalten und ignoriert die neuen.

### Schema-Entscheidung V068 (WEB-Datenmodell, D-83b)

**Schema.** Die bestehende Tabelle `ea_warehouse_entries` (V062) erhält drei
nullable Spalten: `supplier` (Lieferant, 190), `expense_kind` (Ausgaben-Art,
190) und `business_share` (ganze Prozent, default-null). Die Pflichtfelder nach
EUE-047 — Monat, Tag, Lieferant, Warenbezeichnung und Belegnummer — werden an
der Schreibgrenze mit 422 erzwungen, nicht als nachträglicher NOT-NULL-Constraint.
Bei Belegnummern mit Präfix `WE` ist zusätzlich eine definierte Ausgaben-Art
nötig (EUE-045/047); sie muss einer `type` aus `expenseKinds()` des gepinnten
Referenzartefakts entsprechen. Seit
[D-121](../owner-decisions.md#d-121-jede-wareneingangszeile-braucht-eine-ausgaben-art)
ist `expense_kind` dagegen für **jede** Zeile Pflicht, nicht nur für `WE…`;
die vorstehende Aussage gilt nur noch historisch. Der Betriebsanteil wird daraus abgeleitet
(`share_percent`, sonst 100) und ist kein Client-Eingabefeld — `business_share`
ist im Request `prohibited`. Damit bleibt die serverseitige Regelquelle der
Katalog (EUE-045).

**Backfill.** Keiner. Das WEB existiert seit V062 und kann Zeilen enthalten;
diese behalten `null` in den neuen Spalten und werden in der Antwort als `null`
ausgeliefert. Es wird kein Lieferant und keine Ausgaben-Art aus Alttext
erraten, und bestehende Beträge werden nicht umgerechnet.

**Rollback.** `down()` ist nach Repository-Policy leer. Die Spalten sind
nullable und die Tabelle ist sonst unverändert; ein Entfernen würde nur die
neuen WEB-Metadaten verlieren, nicht die Wareneingangsbeträge selbst.

### Schema-Entscheidung V069 (DEG-Ausschlussmerkmale)

**Schema.** `ea_assets` erhält fünf Merkmale für die Zulässigkeitsprüfung der
degressiven AfA: `is_used` (DEG-006), `is_immaterial` (DEG-007),
`immaterial_exception` (nullable Enum: `digitalisation`, `eco`, `health`),
`special_depreciation` (DEG-008, gesetzliche Sonder-AfA z. B. Gebäude) und
`is_electric_vehicle` (DEG-008, ausdrücklich zulässig). Die vier Booleans sind
`default false`, das Enum ist `nullable`. Die zulässigen Ausnahmen kommen aus
dem Parameter „Zulässige Ausnahmen" des gepinnten Artefakts
`business-rules/degressive-afa-rules.json` (DEG-007), nicht aus einer zweiten
Hardcoded-Liste. Die Prüfung läuft beim Anlegen: gebrauchte Güter, immaterielle
Güter ohne Ausnahme und Sonder-AfA werden mit 422 abgelehnt; ein Elektroauto ist
auch bei `special_depreciation = true` zulässig. Für lineare Güter sind die
Merkmale zulässig, aber ohne fachliche Wirkung. Der Ausnahme-Enum wird im
Anlagendatensatz gespeichert und in der Übersicht angezeigt (DEG-007).

**Backfill.** Keiner. Bestehende Anlagegüter behalten `false`/`null` und bleiben
damit in der degressiven Methode zulässig; es wird kein Merkmal aus Name,
Kategorie oder Bezeichnung erraten. Bereits berechnete AfA-Pläne werden nicht
neu erzeugt, und ein bereits vollzogener Wechsel bleibt unberührt.

**Rollback.** `down()` ist nach Repository-Policy leer. Die Spalten sind
additiv mit Defaultwerten; ein Entfernen verliert nur die Ausschlussmerkmale,
nicht die Anlagegüter, ihre AfA-Pläne oder Buchungen.

### Schema-Entscheidung V070 (Reise-Verdrahtung)

**Schema.** `ea_travel_trips` (V067) erhält `receipt_no` (64), `start_km` und
`end_km` (bigint), `purpose` (32) und `e1a_code` (8) — alle nullable. Die
Die Belegnummer ist optional; fehlt sie, vergibt `EaTravelController::store()`
eine brand-weit eindeutige Nummer im A-Kreis (`A-<Jahr>-<Nummer>`, D-122), die
in der Antwort zurückgegeben wird (#212). Übermittelte Werte sind brand-weit
eindeutig (EUE-077); weil eine Zeile im Portal genau eine Reise ist, ist eine
Wiederverwendung für eine andere Reise ein Fehler. Dieselbe Belegnummer mehrerer Zeilen einer
zusammengehörigen Reise gibt es im Portal nicht. Nach EUE-067 wird entweder
die Distanz (`kilometres`) **oder** ein Start-/Endkilometerstand angegeben,
nie beides; der Endstand muss größer sein. Die gefahrene Distanz wird
serverseitig aus der Differenz berechnet und wie zuvor auf das Jahreskontingent
gekappt. Die Veranlassung ist `Geschäftlich` oder `Privat`; bei `Privat` sind
die betrieblichen Kosten 0 und die Reise trägt den Status
„Nein (VERANLASSUNG: Privat)" (EUE-073). `e1a_code` wird serverseitig auf die
Reisekennzahl 9160 gesetzt (EUE-081) und ist kein Eingabefeld.

**Backfill.** Keiner. Bestehende Reisen behalten `null` in allen fünf Spalten;
ihre bereits gespeicherten Cent-Beträge werden nicht neu berechnet oder
umgerechnet. Es wird keine Belegnummer aus Notizen oder Datum erfunden.

**Rollback.** `down()` ist nach Repository-Policy leer. Die Spalten sind
additiv und nullable; ein Entfernen verliert nur Belegnummer, Kilometerstände,
Veranlassung und Kennzahl, nicht die Reise selbst oder ihre Beträge.

### Schema-Entscheidung V071 (Anlagenverzeichnisse je Jahr, D-85)

**Schema.** `ea_assets` bleibt der stabile Stamm (Anschaffungsdaten, Belege)
und wird **nicht** pro Jahr dupliziert; das bestehende `ea_asset_years` ist
bereits die jahresbezogene Zeile und trägt nach der Migration `scope`
(`business`|`nutzungseinlage`, 16) und `carry_over_from_year` (integer, nullable).
`ea_assets` erhält zusätzlich `scope` (16, nullable), serverseitig aus dem
ganzzahligen `business_share` abgeleitet: `≤ 50` → `nutzungseinlage`, `> 50`
→ `business` (D-130; die frühere Grenze `< 50` ist überholt; D-131 erlaubt
zusätzlich `business` bei genau 50 %). Die bisherige
Validierung auf `50…100` wird auf `0…100` in
5-%-Schritten erweitert; damit ist die bisher nicht speicherbare Konstellation
unter 50 % darstellbar und landet im gesonderten **privaten** Verzeichnis (D-85,
bewusste Abweichung von EUE-054 — das gepinnte Artefakt bleibt unverändert).
`is_nutzungseinlage` bleibt als Flag erhalten (V084 hat die Spalte umbenannt),
ist aber nicht mehr die Quelle der Einordnung.

### Datenvertrag D-131 (#289) — Verzeichniswechsel ohne Schemaänderung

`ea_assets.scope` bleibt der maßgebliche Verzeichniswert; die Bänder sind
`nutzungseinlage` 0–50 % und `business` 50–100 % in 5-%-Schritten. Genau 50 %
darf in beiden Verzeichnissen liegen, ein Gruppenmitglied bleibt dort immer
`nutzungseinlage`. Der Client übermittelt `scope` nur bei genau 50 % (Anlegen:
aktiver Tab; Bearbeiten: gespeicherter Wert); bei jedem anderen Anteil leitet
der Server den Wert aus dem effektiven Anteil ab und lehnt einen
widersprüchlichen Wert mit einer deutschen 422 ab. Eine Anteilsänderung im
Bearbeitungspfad, die das Verzeichnis wechseln würde, wird ebenfalls
abgewiesen. `EaAsset::resolvedScope()` normalisiert Altzeilen ohne Scope einmal
aus dem Anteil; `isNutzungseinlage()` ist die einzige Entscheidungsquelle für
Planart, Beleg der Nutzungseinlage und Entnahme eines Einzelguts. Bei genau 50 % ist der
gespeicherte Scope maßgeblich: nur `nutzungseinlage` läuft nach D-130 bis zum
Verbrauch der Belege der Nutzungseinlage, `business` erhält den betrieblichen Festplan mit
1-ct-Erinnerungswert. Gruppenregeln (D-89, 50 % → privat) bleiben unverändert.

`POST /ea/assets/{id}/switch-directory` schreibt nur Stamm (`scope`,
`is_nutzungseinlage`) und den offenen Plan: gebuchte und Beleg-tragende
`ea_asset_years`-Zeilen bleiben byte-identisch; nur offene Zeilen werden für das
Zielverzeichnis neu erzeugt. Der Stamm wird in der Transaktion gesperrt und
neu gelesen; hat eine parallele Anfrage den Scope inzwischen geändert, bricht
der Wechsel mit 409 ab und es entsteht kein zweiter Beleg. Der
Verzeichniswechsel-Beleg ist ein
verschlüsseltes `EaDocument` mit `receipt_no = WECHSEL-<Jahr>-<NNN>` aus dem
Kreis `wechsel`, deutschem `original_name` `Verzeichniswechsel-Beleg-<Jahr>-<MM>.pdf`
und einer Pivot-Zeile in `ea_asset_documents`; die Audit-Aktion
`verzeichniswechsel_beleg_created` trägt altes und neues Verzeichnis,
Betriebsanteil, Begründung und Dokument-ID. Der Beleg erzeugt keine
`ea_entries` und keine neue Spalte; vorhandene Belegnummern werden nicht
umgenummert.

Das **private** Verzeichnis wird wie das Anlagenverzeichnis geführt; zusätzlich
zur steuerlich absetzbaren AfA-Buchung nach [D-133](../owner-decisions.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)
trägt es einen **Beleg der Nutzungseinlage**: Er dokumentiert die theoretische
AfA des Jahres nur für den betrieblichen Nutzungsanteil dieses Jahres und bleibt
unverändert bestehen; die Buchung des Betriebsanteils am 31.12. ist eine eigene
`EaEntry`. Dafür trägt `ea_asset_years` die nullable
Felder `nutzungseinlage_beleg_no` (vergebene `EB-…`-Nummern aus dem historischen
Kreis `eb`; neue Nummern `NE-<Jahr>-<NNN>` aus dem Kreis `ne`),
`theoretical_depreciation_cents` (geplante AfA des Jahres), `usage_percent`
(betrieblicher Nutzungsanteil des Jahres, ganzzahlige Prozent),
`nutzungseinlage_beleg_cents` (theoretische AfA × Nutzungsanteil, kaufmännisch auf ganze
Cent gerundet; in der gekappten Schlusszeile der auf den offenen Rest begrenzte
Betrag, D-130) und `nutzungseinlage_beleg_created_at`. Gespeicherte Werte des Belegs
bleiben beim automatischen Beleg der Nutzungseinlage erhalten und werden nicht neu berechnet.
Der Beleg wird **automatisch ohne
Benutzeraktion** erzeugt — beim Anlegen des AfA-Plans und beim Jahreswechsel
über `EaNutzungseinlageBelegService` — und ist über `nutzungseinlage_beleg_created_at`
idempotent. Die bestehende Buchungsaktion des Jahres bleibt als Endpunkt
erhalten und bucht zusätzlich genau eine `EaEntry` über
`EaNutzungseinlageBookingService`; bei einem bereits automatisch erzeugten Beleg
meldet sie `already_created: true`, bei einer vorhandenen Buchung
`already_booked: true` und schreibt kein zweites Mal. Der Buchungsbetrag ist
`nutzungseinlage_beleg_cents`; bei 0 Cent bleibt es bei der dokumentierten 422
ohne 0-€-Eintrag. Der Eigentümer hat die Formel am 2026-11-24 bestätigt:
maßgeblich ist der **betriebliche** Anteil (`100 - private_use_percent`), nicht
der Privatanteil. Bei `scope = business` bleibt die bisherige AfA-Buchung mit
`ea_entry_id` unverändert.

Eine neue Tabelle `ea_asset_documents` verknüpft `ea_asset_id` und
`ea_document_id` (beide FKs, `brand`, eindeutig je Paar). Sie hat **keine**
Jahresspalte: Belege gehören zum Stamm und werden beim Jahreswechsel nicht
kopiert. Der gespeicherte `sha256` bleibt als Inhalts-Fingerabdruck erhalten,
dient aber nicht mehr der Unterdrückung wiederholter Uploads
([D-123](../owner-decisions.md#d-123-keine-sha-basierte-unterdrückung-wiederholter-beleg-uploads)).
Mit dem Wegfall der Unterdrückung muss der **Speicherpfad je Dokument eindeutig**
sein: `ea/{brand}/{sha256}.{ext}` würde bei gleichen Bytes denselben Pfad
belegen, und weil die Chiffre an die Dokument-ID gebunden ist, überschriebe der
zweite Upload den Chiffretext des ersten und machte ihn unlesbar. Jeder Upload
erhält deshalb den Pfad `ea/{brand}/{documentId}/{sha256}.{ext}`; die ID stammt
aus der Datenbank und ist der einzige Anteil, der zwei inhaltsgleiche Belege
trennt. Bestehende Belege werden nicht umgeschrieben und bleiben unter ihrem
gespeicherten Pfad lesbar. Die API liefert nur
`id`, `receipt_no`, `original_name` und `sha256`, nie einen Speicherpfad.

Der Jahreswechsel wird über einen idempotenten Carry-over erledigt: für ein
Zieljahr erhält jedes aktive Anlagegut, das noch keine Zeile hat, eine neue
`ea_asset_years`-Zeile mit dem Restbuchwert und dem ganzzahligen AfA-Betrag
des nächsten Planjahrs; `carry_over_from_year` hält die Herkunft. Bei AV
folgt die Zeile dem festen Nutzungsdauer-Plan, bei einer Nutzungseinlage
(D-130) dem Plan bis zum Verbrauch der kumulierten Belege der Nutzungseinlage, im Zieljahr
(`firstYear = Zieljahr − Anschaffungsjahr`) mit der Summe der vorhandenen
Belege der Nutzungseinlage als Opening und Ende bei **0 ct**. Die alte #226-Fassung mit 1 ct
Rest ist überholt. Bereits vorhandene Zeilen und gebuchte Jahre werden nie
verändert, veräußerte Güter übersprungen.
Alle Beträge bleiben ganze Cent.

**Backfill.** Bestehende Anlagegüter haben ausnahmslos `business_share >= 50`
(alte Validierung) und erhalten `scope = business`; ihre vorhandenen
`ea_asset_years`-Zeilen erhalten denselben Wert und `carry_over_from_year =
null`. Die Belegfelder der Nutzungseinlage und die neue Verknüpfungstabelle bleiben leer; es
werden keine neuen Zeilen, Belege, Belege der Nutzungseinlage oder AfA-Werte erfunden. Weil es
vorher keine Anlage↔Beleg-Verknüpfung gab, bleibt die neue Tabelle leer.

**Rollback.** `down()` ist nach Repository-Policy leer. Alle Änderungen sind
additiv bzw. mit Defaultwerten versehen; ein Entfernen verliert nur die
Verzeichniszuordnung, die Carry-over-Herkunft, die Dokumentation des Belegs der Nutzungseinlage und
die Belegverknüpfung, nicht die Anlagegüter, ihre AfA-Pläne, Buchungen oder
Belege selbst.

### Schema-Entscheidung V072 (eindeutiger Projektstamm, EUE-026)

**Entscheidung des Eigentümers (2026-11-24):** Projekte werden als
**jahresübergreifender Stamm** gespeichert — eine Projektzeile pro Brand,
Buchungen und Stunden tragen ihr eigenes Jahr (dasselbe Muster wie der stabile
Anlagenstamm in D-85). Es gibt damit **keine doppelten Projekte**; ein
Projektname ist pro Brand genau einmal erlaubt.

**Schema.** `ea_projects` erhält einen Unique-Index `(brand, name)` namens
`ea_projects_brand_name_unique`. Der bisherige einfache Index
`ea_projects_brand_name_index` aus V061 wird entfernt, weil er mit dem
Unique-Index redundanzfrei ersetzt wird. Die Groß-/Kleinschreibung ist
Bestandteil des Namens; eine case-insensitive Eindeutigkeit ist nicht
vereinbart. Bestehende `external_id`, Kunden-Zuordnung und `active` bleiben
unverändert; es werden keine Spalten hinzugefügt.

**Preflight.** Vor dem Anlegen des Unique-Index zählt die Migration die
Gruppen `(brand, name)` mit mehr als einer Zeile. Findet sie welche, bricht sie
mit einer benannten `FATAL`-Meldung ab, die bis zu fünf betroffene Gruppen samt
jeweiliger Zeilenanzahl auflistet. Es werden **keine** Zeilen zusammengeführt, umbenannt oder gelöscht —
die Bereinigung bleibt eine bewusste Entscheidung mit eigener Migration. Auf
einer frischen Datenbank (E2E, Tests) gibt es keine Projekte und damit keine
Duplikate.

**Backfill.** Keiner. Der Unique-Index ist rein strukturell; vorhandene
eindeutige Zeilen bleiben inhaltlich unverändert.

**Rollback.** `down()` ist nach Repository-Policy leer. Ein Entfernen des
Unique-Index würde doppelte Namen wieder zulassen, aber keine Zeile verändern.

**Wirkung auf EUE-026.** Die gepinnte Regel verlangt eine ⚠-Warnung mit
Zeilennummer für doppelte Projekte in der ODS-Tabelle. Das Portal verhindert
doppelte Projekte strukturell; die Warnung ist damit gegenstandslos („besser"
gegenüber der gepinnten Regel). Die gepinnten Artefakte werden nicht verändert.

### Schema-Entscheidung V073 (Anlagegruppen, Portal #57 / D-89)

**Entscheidung des Eigentümers (2026-11-24):** Mehrere Rechnungen können eine
wirtschaftliche Einheit sein (Objektiv + separat gekaufte Streulichtblende).
Eine **Gruppe** ist ein eigener Stamm mit einem Betriebsanteil und eine
**Abrechnungseinheit**; Belege bleiben ausdrücklich an den einzelnen Gütern.

**Schema.** Neue Tabelle `ea_asset_groups` mit `id`, `brand` (16), `name`
(190), `business_share` (integer, 0–100 in 5-%-Schritten) und Timestamps;
Unique-Index `(brand, name)`. `ea_assets` erhält das nullable
`ea_asset_group_id` mit FK (`nullOnDelete`) und den Index
`(brand, ea_asset_group_id)`. Neue Tabelle `ea_asset_group_years` mit `id`,
`brand`, `ea_asset_group_id` (`cascadeOnDelete`), `year`, Beträgen in ganzen
Cent, den Belegfeldern der Nutzungseinlage (wie in V071, seit V089 `nutzungseinlage_beleg_*`) und Unique-Index
`(ea_asset_group_id, year)`.

**Abrechnung.** Der Gruppenanteil überschreibt den Anteil der Mitglieder für
`scope` und alle Berechnungen. Betriebliche Gruppen erzeugen **eine** Entnahme
(KZ 9040, `receipt_no = GR-<id>`, Betrag `Σ cost × Privatanteil`); private
Gruppen erzeugen **einen** Beleg der Nutzungseinlage je Jahr über die summierten linearen
AfA-Beträge der Mitglieder (`Kosten / Nutzungsdauer`, halbiert im jeweiligen
Anschaffungsjahr; Gebäude nach ihrem festen `buildingPlan()` mit 1-ct-Rest) mal
Gruppenanteil; der Plan endet bei beweglichen Mitgliedern, wenn die kumulierten
Belege der Nutzungseinlage gleich der Summe der Anschaffungskosten sind, mit Buchwert 0 ct
(D-130; der alte Restbuchwert von 1 ct ist überholt). Eine Gruppe mit Gebäuden
kann vor der Belegsumme enden und behält einen positiven Buchwert. Vorhandene
Jahreszeilen werden wegen der Kappung nicht gelöscht. Mitglieder erzeugen während der Zugehörigkeit keine
einzelnen Entnahmen oder Belege der Nutzungseinlage. Eine Zuordnung mit gebuchtem Jahr wird
abgewiesen; das Trennen stellt die Einzelabrechnung wieder her.

**Backfill.** Keiner. Bestehende Güter bleiben einzeln abgerechnet, bis sie
ausdrücklich zugeordnet werden. **Rollback:** `down()` ist leer.

### Schema-Entscheidung V074 (Beleg-Positionen, Portal #59 / D-90)

**Entscheidung des Eigentümers (2026-11-24):** Ein Beleg kann mehrere
Positionen enthalten; umgekehrt können mehrere Belege eine Abrechnungsgruppe
bilden. Beide Richtungen nutzen die bereits bestehende echte Many-to-Many-Pivot
`ea_asset_documents` — es entsteht **keine** neue Positions-Haupttabelle und
kein gruppeneigener Belegspeicher (D-89 bleibt).

**Schema.** `ea_asset_documents` erhält drei nullable Spalten: `label`
(string), `amount_cents` (bigint, ganze Cent) und `ordinal` (unsigned integer);
der bestehende Unique-Index `(ea_asset_id, ea_document_id)` bleibt, zusätzlich
gibt es einen Index `(brand, ea_document_id, ordinal)`. `ea_documents` erhält
das nullable `total_cents` (bigint) als optionalen Belegbetrag. Alle neuen
Spalten sind nullable.

**Abrechnung.** Der Split erzeugt je Position ein eigenes `EaAsset` mit
eigenem Betrag, Anteil, Nutzungsdauer und eigener AfA; solange es nicht in einer
Gruppe ist, bucht es unabhängig Entnahme bzw. Beleg der Nutzungseinlage. Ist `total_cents`
gesetzt, darf die Summe der Positionsbeträge den Belegbetrag nicht überschreiten
(422); ein Restbetrag ist erlaubt und wird in der API ausgewiesen. Der Merge
ordnet die mit den Belegen verknüpften Güter einer bestehenden Gruppe zu; die
Gruppe bleibt **eine** Abrechnungseinheit, ihr Anteil überschreibt die
Mitgliederanteile (D-89). Ein Gut mit gebuchtem Jahr lässt sich nicht
gruppieren; das Lösen der Gruppe stellt die Einzelbuchung wieder her.

**Backfill.** Keiner — bestehende Verknüpfungen behalten NULL-Werte und bleiben
gültig. **Rollback:** `down()` ist leer.

### Schema-Entscheidung V075 (Namensvereinheitlichung `eur` → `ea`)

**Entscheidung (2026-11-28):** Die Buchhaltungsfunktion heißt im Code und in
der Dokumentation „EA Rechnung". `EA` ist eindeutig; `EUR` würde mit der
Währung verwechselt. Betroffen sind die 16 Tabellen der Funktion und die
sechs Fremdschlüsselspalten mit `eur_`-Praefix (`eur_asset_id`,
`eur_asset_group_id`, `eur_customer_id`, `eur_document_id`, `eur_entry_id`,
`eur_project_id`). Währungsbegriffe (`Euro`, `euro`, `EUR`) sind **nicht**
betroffen.

**Schema.** V075 benennt zuerst die Spalten auf den noch alten Tabellennamen
um, danach die Tabellen selbst. Index- und Constraint-Namen behalten ihre
historischen Namen; sie sind weder Anwendungs- noch API-Vertrag. Die
HTTP-Pfade `/api/management/ea/…` und die frontendweiten `Ea*`-Symbole folgen
derselben Umbenennung; die Währungs- und Preisfelder bleiben unverändert.

**Backfill.** Keiner. `Schema::rename`/`renameColumn` ändern nur Namen, keine
Zeilen, Werte oder Typen; alle Buchungen, Anlagen, Belege und Signaturen
bleiben inhaltlich erhalten.

**Rollback.** `down()` benennt Tabellen und Spalten in umgekehrter Reihenfolge
zurück, ohne Zeilen zu verändern.

### Schema-Entscheidung V076 (vorbereitete Rechnungen, #87 / D-95)

**Entscheidung (2026-11-28):** Eine im Rechnungsdialog erstellte Rechnung ist
zunächst **unbezahlt**. Sie ist in der Buchhaltung sichtbar, aber noch nicht
buchhalterisch wirksam; erst die Eingabe eines Zahlungsdatums schaltet sie hart
auf **bezahlt** und erzeugt genau eine Einnahme-Buchung. Ein Beleg der Nutzungseinlage oder ein
hochgeladenes PDF wird als Beleg verknüpft, niemals als öffentliche URL.

**Schema.** Neue Tabelle `ea_invoice_preparations` mit `id`, `brand` (Index),
`invoice_number` (64), `year`/`month`/`day` (Integer), `amount_cents` (bigint,
Whole Cents), `document_id` (nullable bigint, keine FK — Belege liegen im
privaten Storage), `paid_at` (nullable Timestamp), `note` (nullable, 2000) und
Zeitstempeln; **unique** über `(brand, invoice_number)`. Der zweite
Bezahlt-Schalten-Aufruf ist ein No-Op und erzeugt keine zweite Buchung.

**Backfill.** Keiner: neue Tabelle, keine bestehenden Zeilen. **Rollback.**
`down()` ist leer; wie bei allen V-Migrationen wird er nicht ausgeführt.

### Schema-Entscheidung V078 (gespeicherte OCR-Analyse je Beleg, #183)

**Entscheidung (2026-11-29):** Die OCR war beratend **und flüchtig** — ihre
Hinweise lebten nur im Browser und ein Reload verlor sie. Die Analyse wird
deshalb gespeichert, ohne dass sie zur Buchung wird: sie schreibt weder
`ea_entries` noch zusätzliche Audit-Einträge und verändert den Entwurf nicht.

**Schema.** Neue Tabelle `ea_document_ocr_analyses` mit `id`, `brand` (Index),
`ea_document_id` (**FK** `ea_documents`, `cascadeOnDelete`), `draft_kind`
(nullable, 32), `status` (24: `ok|deviation|unclear|unsupported`),
`reason_code` (nullable, 24: `raster|too_large|environment|no_text|mime`),
`reason` (nullable, 500, deutsche Begründung), `text` (nullable),
`external_receipt_no` (nullable, 64 — **nur** die im Beleg gedruckte Nummer,
nie die eigene `ea_documents.receipt_no`), `document_date` (nullable),
`amount_cents` (nullable bigint, Whole Cents), `expected_amount_cents`
(nullable), `expected_date` (nullable), `candidates` (nullable JSON) und
`checked_at` (nullable Timestamp) sowie Zeitstempel. **Unique** über
`(brand, ea_document_id)`: ein Beleg hat genau eine Analyse, eine erneute
Prüfung schreibt dieselbe Zeile fort.

**Backfill.** Keiner. Bestehende Belege haben keine Analyse; `GET
/ea/documents` liefert für sie `ocr: null`, bis eine Prüfung läuft.

**Rollback.** `down()` ist leer; wie bei allen V-Migrationen wird er nicht
ausgeführt. Ein Rollback würde nur die gespeicherten Analysen verlieren — die
Belege und Buchungen bleiben unberührt.

### Schema-Entscheidung V079 (#119/D-116)

**Schema.** `ea_hours` erhält eine nullable Zeitstempelspalte `started_at`
sowie den Index `(brand, started_at)`. `year`, `month` und `day` bleiben als
abgeleitete, kompatible Spalten erhalten und werden vom Schreibpfad gemeinsam
mit `started_at` gesetzt; bestehende Auswertungen (Analytics, Monatsansicht,
Projektstunden) lesen damit unverändert weiter. Es wird keine Spalte entfernt
und keine Zeile gelöscht.

**Backfill.** Jede Bestandszeile mit `day = N` wird auf den *N.* ihres
`year`/`month` um 00:00 Uhr abgebildet. Liegt *N* über der Monatslänge (etwa
31. Februar), wird auf den letzten Tag des Monats geklemmt, statt in den
Folgemonat zu rollen — die Dauer und der Monat bleiben damit erhalten. Zeilen
mit bereits gesetztem `started_at` bleiben unberührt; der Lauf ist
wiederholbar. Neue Zeilen senden nur `date` und `time`; der Server leitet
`year`, `month`, `day` und die Sortierung ab.

**Rollback.** `down()` ist nach Repository-Policy leer. Die neue Spalte ist
nullable; ein älterer Leser ignoriert sie.

### Schema-Entscheidung V080 (eigene Belegnummer an Buchungen, #172)

**Entscheidung (2026-11-29):** Eine Buchung trägt ihre systemseitig vergebene
Belegnummer (`receipt_no`, bei einer internen Ausgabe heute `IA-<Jahr>-<NNN>`
aus Kreis `ia`; historisch seit V085 `EB-<Jahr>-<NNN>`, Altzeilen behalten
`EB-<Jahr>-<Monat>-<ID>`) unverändert weiter. Zusätzlich darf der Eigentümer eine **eigene** Referenz
erfassen — etwa die Nummer des Papierbelegs. Beide Felder sind getrennt; keines
überschreibt das andere, und die Systemnummer bleibt stabil.

**Schema.** `ea_entries` erhält nullable `own_receipt_no` (`string(64)`, dieselbe
Breite wie `receipt_no`). Kein Index: die Spalte ist Anzeige- und
Referenzdatum, keine Identität und kein Suchschlüssel; die
Vollständigkeitsprüfung (`receipt_no` + Monat) bleibt unverändert. Leere Eingaben
werden zu `null` normalisiert, damit „nicht gesetzt" genau eine Darstellung hat.

**Backfill.** Keiner. Bestehende Zeilen behalten `own_receipt_no = null`; es wird
keine Nummer erfunden, aus `receipt_no` kopiert oder umgedeutet.

**Rollback.** `down()` ist leer. Die Spalte ist nullable; ein Entfernen verliert
nur die eigene Referenz, nicht die Buchung und nicht die Systemnummer.
### Schema-Entscheidung V081 (Belege ohne SHA-Unterdrückung, #92/D-123)

**Entscheidung (2026-11-29):** Dasselbe PDF darf mehrfach importiert werden.
Der Upload wertet den SHA-256 deshalb nicht mehr als Idempotenz- oder
Konfliktschlüssel aus; der Unique-Index `(brand, sha256)` auf `ea_documents`
entfällt. `sha256` bleibt als Inhalts-Fingerabdruck gespeichert.

**Schema.** `ea_documents` verliert den Unique-Index
`eur_documents_brand_sha256_unique` — angelegt in V062 an der damals
`eur_documents` genannten Tabelle; V075 hat die Tabelle umbenannt und die
Index-Namen bewusst historisch gelassen. Ein Ersatzindex entsteht nicht: der
Upload fragt `sha256` nicht mehr ab. Neue Belege erhalten den Pfad
`ea/{brand}/{documentId}/{sha256}.{ext}`; die Dokument-ID kommt aus der
Datenbank und ist Teil des an die Chiffre gebundenen Kontexts.

**Backfill.** Keiner. Keine Zeile wird geändert, umbenannt oder gelöscht.
Bestehende Belege behalten ihren gespeicherten Pfad und bleiben unter ihm
lesbar; der alte Pfad wird nicht umgeschrieben.

**Rollback.** `down()` ist leer; ein erneuter Unique-Index würde bereits
vorhandene Mehrfach-Uploads ungültig machen.

### Schema-Entscheidung V082 (Wirtschaftsgutarten, #151/D-128)

**Entscheidung (2026-11-29):** Ein Anlagegut trägt seine Wirtschaftsgutart.
Bewegliche Güter (`movable`, Default und damit der Altbestand) behalten
Teilwert, KZ 9130, die AfA über die Restnutzungsdauer und die
GWG-Sofortabschreibung unter 1.000 € netto. Gebäude (`building`) werden linear
mit **2,5 % oder 1,5 % pro Jahr** abgeschrieben; der Satz ist die
Rechengrundlage, kein daraus abgeleitetes ganzzahliges Nutzungsjahr.
Grund und Boden (`land`) ist der ausdrückliche Sonderfall: **keine
AfA-Kennzahl, keine Nutzungsdauer, kein AfA-Plan** — der Ansatz bleibt
Anschaffungskosten/Teilwert, steuerlich erst bei Veräußerung relevant.

**Schema.** `ea_assets` erhält `asset_kind` (`string(16)`, Default `movable`),
`building_rate_per_10000` (`integer`, nullable; 250 = 2,5 %, 150 = 1,5 %) und
macht `useful_life_years` nullable, weil Grund und Boden keine Nutzungsdauer
besitzt. Ein mitgesendeter Wert wird für `land` ignoriert und als `null`
gespeichert; dasselbe gilt für `category`. Gebäude tragen weiterhin eine
Nutzungsdauer als Stammdatum (2–99), aber der Jahresplan folgt dem Satz.

**Backfill.** Keiner. Bestehende Güter, Jahreszeilen und Pläne bleiben
unverändert; der Spalten-Default `movable` erhält ihr bisheriges Verhalten.
Für Grund und Boden entstehen weder Jahreszeilen noch Belege der Nutzungseinlage noch
AfA-Buchungen; die Entnahme bei Anschaffung bleibt wie bei den anderen Arten.
In einer privaten Anlagegruppe tragen nur abschreibbare Mitglieder Basis und
Startjahr des Gruppen-Belegs der Nutzungseinlage; Gebäude enden mit ihrem Satzplan, Grund und
Boden zählt dort nicht mit. Jedes Mitglied trägt erst ab seinem eigenen
Anschaffungsjahr bei — ein später angeschafftes Mitglied erhöht den
Gruppen-Beleg der Nutzungseinlage nicht rückwirkend.

**Rollback.** `down()` ist nach Repository-Policy leer. Die Spalten sind
additiv bzw. nullable; ein älterer Leser ignoriert sie.

### Schema-Entscheidung V083 (Ist-Kosten der Reise, AUDIT-H4/EUE-081)

**Entscheidung.** Eine Reise kann zusätzlich zu den Pauschalen die tatsächlichen
Fahrt- und Nächtigungskosten tragen. Der Reisende meldet sie als optionale
ganze Cent; ohne Wert bleibt die bisherige Pauschale maßgeblich. Nach dem
Artefakt (EUE-069/081) ersetzen Ist-Nächtigungskosten die Nächtigungspauschale
und Ist-Fahrtkosten das Kilometergeld, während das Tagesgeld und alle
Pauschalregeln unverändert bleiben. Der betriebliche Anteil wirkt wie zuvor auf
Fahrt, Tages- und Nächtigung.

**Schema.** `ea_travel_trips` erhält zwei additive nullable `bigInteger`-Spalten
`actual_drive_cents` und `actual_night_cents`; beide liegen im Brand-Scope der
Reise, haben keinen Index und enthalten ausschließlich ganze Cent mit einer
festen Obergrenze. Die berechneten `kilometre_cents`/`night_cents` tragen den
jeweils wirksamen Betrag (Ist-Kosten oder Pauschale), damit Summen, Buchung und
Monatsausweis aus einer Quelle lesen.

**Backfill.** Keiner. Bestehende Reisen behalten `null` und ihre bisherigen
Cent-Beträge; es wird kein Ist-Wert aus Notizen oder Belegen erfunden.

**Rollback.** `down()` ist leer; das Entfernen der Spalten würde nur die
Ist-Kosteninformation neuer Reisen verlieren, nicht deren Buchungen.

### Schema-Entscheidung V084 (kanonische Bezeichner der Nutzungseinlage, D-129)

**Entscheidung (2026-12-01):** Die internen Bezeichner des privaten
Anlagenverzeichnisses sind deutsch und kanonisch: `is_nutzungseinlage` als
DB-/API-/TS-Feld, `nutzungseinlage` als Scope-Wert und `nutzungseinlagen` als
Tab-ID (`?bereich=nutzungseinlagen`). Eine UI-Kompatibilität mit der alten
Schreibweise gibt es nicht: `?bereich=private-anlagen` ist damit kein gültiger
Link mehr, und die frühere Kennzeichnung als stabile URL ist überholt.

**Schema.** `ea_assets.is_private_investment` wird mit `renameColumn` in
`is_nutzungseinlage` umbenannt — eine echte Umbenennung, keine neue Spalte:
Typ, Nullability, Default und Eloquent-Cast bleiben erhalten. Die Spalten
`ea_assets.scope` und `ea_asset_years.scope` behalten Typ und Länge; nur ihre
gespeicherten Werte ändern sich. `business` bleibt unverändert, die 50-%-Grenze
des Betriebsanteils wird nicht neu bewertet. Eine Kompatibilitätsschicht für
alte Bezeichner entsteht weder in der UI noch in der API.

**Backfill.** Ein set-basiertes UPDATE ersetzt in beiden Tabellen jeden
Scope-Wert `private` durch `nutzungseinlage`; der Lauf ist idempotent, weil
bereits kanonische Zeilen nicht gematcht werden. Es werden keine Zeilen
angelegt, keine Zuordnungen erfunden und keine Beträge, Anteile oder AfA-Pläne
verändert. Nach `up()` gibt es weder den alten Spaltennamen noch einen
Alt-Scope-Wert.

**Rollback.** Anders als bei den additiven Migrationen stellt `down()` den
alten Zustand her: zuerst werden die kanonischen Scope-Werte in
`ea_assets.scope` und `ea_asset_years.scope` zurück auf `private` gesetzt, dann
wird `is_nutzungseinlage` zurück in `is_private_investment` umbenannt. Auch
dabei werden keine Zeilen erfunden und keine Beträge verändert; eine
UI-/API-Kompatibilität für die alten Bezeichner gibt es in keiner Richtung.

### Schema-Entscheidung V085 (gemeinsame Eigenbeleg-Nummernkreise, #267)

**Stand seit V089/D-131 (#289):** Der gemeinsame Kreis `eb` und das Format
`EB-<Jahr>-<NNN>` gelten nur noch für bereits vergebene Nummern. Neue Belege
laufen in den getrennten Kreisen `ne` (Beleg der Nutzungseinlage, `NE-…`) und
`ia` (interne Ausgabe, `IA-…`); vorhandene `ea_number_sequences.eb`-Zeilen
bleiben byte-identisch. Die folgenden Absätze beschreiben die historische
Entscheidung.

**Entscheidung (Owner, 2026-12-02):** Beide Eigenbeleg-Arten — der automatische
Anlagegut-Eigenbeleg und der monatliche Eigenbeleg — erhalten dasselbe Format
`EB-<Jahr>-<NNN>` (drei Stellen, nullgepolstert) aus **einer** Serie je Brand
und Jahr. Die Nummer wird bei der Erzeugung vergeben und ist race-sicher. Eine
Zeile mit vorhandener Nummer behält sie; es wird kein Zählerstand verbraucht
und keine Bestandsnummer umgeschrieben. `own_receipt_no` bleibt die einzige
optionale Zusatznummer; es entsteht keine zweite sichtbare Systemnummer.

**Nummernkreise.** `EB-` ist ausschließlich der Kreis `eb` für Eigenbelege und
läuft getrennt von `R-` (manuelle Rechnung), `P-` (Onlineshop), `L-`
(Lieferschein), `ANG-` (Anlagegut-Belegnummer, #211) sowie den
Belegnummernkreisen `E` (Einnahmen) und `A` (Ausgaben). Es gibt keine
gemeinsame Zählerressource mit diesen Kreisen.
Neue Nummern beginnen je Brand und Jahr bei `001`; Werte über 999 wachsen
über die Polsterbreite hinaus (`1000`), statt zu überlaufen. Die Herkunft des
Eigenbelegs steht in der Zeile bzw. im PDF, nicht in der Nummer.

**Kreis `r` (manuelle Rechnung, #265).** Dieselbe Tabelle und dieselbe
UNIQUE-Spalte werden ohne Schema-Änderung und ohne neue Migration auch für den
Kreis `r` genutzt. Die Nummer hat das Format `R-<Jahr>-<NNN>` und gehört zum
Rechnungsdatum, nicht zum Panel-Jahr. Solange noch keine Zeile
`(brand, 'r', year)` existiert, wird der Startwert aus dem Maximum der
numerischen Suffixe der Bestandsnummern `R-<Jahr>-<Ziffern>` in
`ea_invoice_preparations.invoice_number` desselben Brands und Jahres gebildet
(`R-2026-347` → erste neue Nummer `R-2026-348`; über 999 vierstellig). Nicht
numerische Suffixe werden ignoriert, alte Nummern nie umgeschrieben. Danach
zählt nur noch die Sequenzzeile; `peek()` bleibt lesend, `next()` reserviert
beim Speichern und `raiseTo()` hebt den Stand auf eine mitgelieferte
vorschauierte Nummer an, damit keine vergebene Nummer erneut angeboten wird.
Der Kreis `P-` (Onlineshop) bleibt unabhängig.

**Schema.** Neue Tabelle `ea_number_sequences` mit `id`, `brand` (`string(16)`,
indexiert), `circle` (`string(16)`, z. B. `eb`), `year` (`integer`),
`current_value` (`integer`, Default 0) und Timestamps. UNIQUE
`(brand, circle, year)` (`ea_number_sequences_brand_circle_year_unique`)
sperrt je Marke, Kreis und Jahr genau einen Zähler. Der Service
`EaNumberSequenceService` reserviert die Nummer mit `insertOrIgnore` und
`lockForUpdate` (Deadlock/Lock-Timeout → HTTP 503) und bietet ein reines
`peek()` ohne Lücke. Weitere Kreise können dieselbe Tabelle mit eigenem
`circle`-Schlüssel nutzen.

**Backfill.** Keiner. Es gibt keinen Altbestand im Format `EB-<Jahr>-<NNN>`.
Bestehende Nummern (`EB-<assetId>-<Jahr>`, `EB-<Jahr>-<Monat>-<ID>`) bleiben
unverändert und kollidieren nicht mit den neuen Nummern. Für `eb` werden keine
Zähler aus alten Werten abgeleitet und keine Belege neu nummeriert. Der Kreis
`r` liest den Altbestand nur als Startwert, sobald seine erste Nummer vergeben
wird; auch dort bleibt jede bestehende Nummer unverändert (siehe Absatz oben).

**Rollback.** `down()` ist nach Repository-Policy leer; die Tabelle ist
additiv und wird von keinen bestehenden Spalten referenziert.

### Schema-Entscheidung V086 (Anlagegut-Belegnummer, #211)

**Entscheidung (Owner, 2026-12-02):** `ea_assets.invoice_no` wird zur
**internen, serverseitig vergebenen, schreibgeschützten Belegnummer**
`ANG-<Jahr>-<NNNN>` (vier Stellen; Werte über 9999 wachsen über die
Polsterbreite hinaus). Die echte Rechnungsnummer des Lieferanten gehört in die
neue nullable Freitextspalte `supplier_invoice_no` (`string(64)`). Die Alternative,
die Nummer weiter vom Nutzer tippen zu lassen oder nur umzubenennen, wurde
verworfen: die Entnahme bei Anschaffung (EUE-055) braucht eine stabile Nummer
unter der das Gut und seine Buchung zusammenfinden, und die Lieferantennummer
darf dabei nicht verloren gehen.

**Schema.** `ea_assets` erhält `supplier_invoice_no` (`string(64)`, nullable,
kein Index). `invoice_no` bleibt `NOT NULL` und behält ihren Namen — der
Schlüssel bleibt zwischen Anlagegut, Entnahme-Buchung und
`EaAssetShareSimulationController` identisch. Der Kreis `ang` nutzt dieselbe
Tabelle `ea_number_sequences` wie `eb` und `r`, mit eigener UNIQUE-Zeile je
`(brand, 'ang', year)`. Vergeben wird beim Anlegen in
`EaAssetCreationService::create()` (auch für Split-Positionen), ohne
Reservierung und race-sicher über `next()`. Das Jahr ist das Kaufjahr aus
`purchase_date`. Ein ausdrücklich mitgelieferter Wert wird byte-identisch
übernommen; nur wenn er `ANG-<Jahr>-<Ziffern>` entspricht, wird der Zähler mit
`raiseTo()` auf mindestens diesen Stand gehoben (wie beim Kreis `r`).
`ANG-` ist als Präfix für manuell getippte Buchungs- und Reisebelegnummern
reserviert und wird mit HTTP 422 abgelehnt.

**Backfill.** Keiner. Alle vorhandenen `invoice_no`-Werte — auch Altdaten wie
`RF 16mm` — bleiben byte-identisch; es gibt keine Formatprüfung beim Update,
keine Umschreibung und keine Ableitung eines Zählerstands aus Bestandsnummern.
Die neue Serie beginnt je Marke und Jahr bei `0001`.

**Rollback.** `down()` entfernt nur die hinzugefügte Spalte
`supplier_invoice_no`; `invoice_no` und alle Bestandsnummern bleiben
unverändert.

### Schema-Entscheidung V089 (Bezeichner der internen Belege, D-131/#289)

**Entscheidung (Owner, 2026-12-02):** „Eigenbeleg" war nur ein Sammelbegriff
für drei interne Belegarten; die technischen Namen folgen jetzt der
Fachlichkeit. Der Beleg der Nutzungseinlage heißt `nutzungseinlage_beleg_*`
(UI „Beleg der Nutzungseinlage"), die monatliche Eigenausgabe heißt
`interne_ausgabe` (UI „Interne Ausgabe") und der Verzeichniswechsel-Beleg
behält `verzeichniswechsel_beleg` (D-131). Endpunkte, Klassen, Payload-Felder,
Audit-Aktionen (`nutzungseinlage_beleg_created`, `interne_ausgabe_created`,
`verzeichniswechsel_beleg_created`) und TypeScript-Typen tragen diese Namen.

**Schema.** `ea_asset_years` und `ea_asset_group_years` erhalten je drei echte
`renameColumn`-Umbenennungen: `eigenbeleg_no` → `nutzungseinlage_beleg_no`,
`eigenbeleg_cents` → `nutzungseinlage_beleg_cents` und
`eigenbeleg_created_at` → `nutzungseinlage_beleg_created_at`. Typ,
Nullability, Indizes und alle gespeicherten Werte bleiben unverändert; es
entsteht keine zweite Spalte und keine Kopie. Die Umbenennungen sind über
`Schema::hasColumn` abgesichert; `down()` kehrt sie in umgekehrter Reihenfolge
zurück.

**Nummernkreise.** Vergebene Nummern (`EB-<Jahr>-<NNN>`, `EB-<assetId>-<Jahr>`,
`EB-<Jahr>-<Monat>-<ID>`, `EBG-<groupId>-<Jahr>`) und vorhandene
`ea_number_sequences.eb`-Zeilen bleiben byte-identisch; es gibt keinen
Backfill, keine Umnumerierung und keine Kompatibilitätsschicht. Neue Belege
erhalten eigene Kreise: `ne` / `NE-<Jahr>-<NNN>` für den Beleg der
Nutzungseinlage — auch für neue Gruppenzeilen, während bestehende `EBG-…`
unverändert bleiben —, `ia` / `IA-<Jahr>-<NNN>` für die interne Ausgabe und
`wechsel` / `WECHSEL-<Jahr>-<NNN>` für den Verzeichniswechsel-Beleg.
Abgelegte PDF-Namen/-Pfade (etwa `Eigenbeleg-<Jahr>-<MM>.pdf`) und gepinnte
EUE-Texte bleiben unverändert; alte Audit-Zeilen werden nicht umgeschrieben.

**Backfill.** Keiner. **Rollback.** `down()` benennt die sechs Spalten zurück;
Werte, vergebene Nummern und Zählerstände bleiben unberührt.

### Schema-Entscheidung V090 (Zeitpräzision für Signatur und Audit, #295)

**Entscheidung.** Die Berichtigung ordnet Buchungen weiterhin strikt nach
`created_at > signed_at`. Beide Spalten waren `timestamp(0)`; eine Buchung in
derselben Sekunde wie der Signatur-Upload war damit nicht von einer Buchung vor
der Signatur zu unterscheiden. Die Auflösung steigt auf Mikrosekunden; die
Sortierregel selbst bleibt unverändert.

**Schema.** `ea_documents.signed_at` und `ea_audit_logs.created_at` werden per
`->change()` von `timestamp(0)` auf `timestamp(6)` gestellt (PostgreSQL
`timestamp(6) without time zone`, MariaDB `timestamp(6) NULL`; SQLite führt die
Spalte als `datetime`). Nullability, Defaults, Indizes und alle anderen Spalten
— insbesondere `updated_at` — bleiben unverändert. Weil der Query-Builder
`DateTimeInterface`-Bindings auf ganze Sekunden formatiert, bindet
`EaCorrectionAuditService` die Vergleichsgrenze als `Y-m-d H:i:s.u`-String; der
Vergleich bleibt `>`.

**Backfill.** Keiner. Vorhandene Werte sind ganze Sekunden und bleiben
byte-identisch; keine Zeile wird umgeschrieben. Die beiden Modelle, die die
verglichenen Zeitpunkte schreiben und lesen — `EaDocument` (`signed_at`) und
`EaAuditLog` (`created_at`) — nutzen `$dateFormat = 'Y-m-d H:i:s.u'`; ohne diese
Einstellung würde Eloquent trotz `timestamp(6)` weiterhin sekundengenau
schreiben und #295 bliebe bestehen. Die JSON-Serialisierung bleibt unverändert:
`serializeDate()` gibt weiterhin ISO-8601 mit `.000000Z` zurück.

**Rollback.** `down()` setzt beide Spalten ausdrücklich auf Präzision 0 zurück.
Nachkommastellen, die seit der Migration gespeichert wurden, gehen dabei
verloren (gekürzt); dieser Datenverlust ist der Preis des Rollbacks und wird
nicht gepuffert.

### Schema-Entscheidung V091 (Buchungsverknüpfung am Gruppenjahr, D-133)

**Entscheidung.** Eine private Anlagegruppe bucht seit
[D-133](../owner-decisions.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)
genau eine AfA-Ausgabe je Gruppe und Jahr. Die Einzelgüter tragen ihre Buchung
bereits in `ea_asset_years.ea_entry_id` (V063); für die Gruppe fehlte ein
Äquivalent. Eine neue Migration ist hier unvermeidbar, weil die fachliche
Identität der Gruppenbuchung wäre anderenfalls nur über die Belegnummer auffindbar
wäre und eine Replay-Prüfung ohne gespeicherte Verknüpfung eine zweite Buchung
zuließe.

**Schema.** `ea_asset_group_years` erhält zwei nullable Spalten:
`ea_entry_id` (`foreignId`, FK auf `ea_entries`, `nullOnDelete`) und
`booked_at` (`timestamp`, nullable). Die Migration ist additiv und guardet
beide Spalten mit `Schema::hasColumn`-Prüfungen; bestehende Tabellen, Indizes,
Belegnummern, Beträge und Zeilen bleiben unverändert. Das Modell `EaAssetGroupYear`
ergänzt Fillable/Casts und die Relation `entry()`; der Gruppenserializer liefert
`ea_entry_id`/`booked_at` an die UI. `EaAssetGroupService::hasBookedYear()`
erkennt die neue Verknüpfung zusätzlich zu gebuchten Mitgliedsjahren und sperrt
damit Gruppenänderungen nach der Buchung.

**Backfill.** Keiner. Bestandsgruppenjahre bleiben ohne Buchungsverknüpfung und
werden nicht nachträglich gebucht; das Kommando und der Endpunkt buchen nur
offene Jahre. **Rollback.** `down()` entfernt die beiden Spalten (FK zuerst),
ohne `ea_entries` oder andere Daten anzutassen; die Buchungen bleiben als
Journalzeilen erhalten, verlieren aber die Verknüpfung zum Gruppenjahr.

### Schema-Entscheidung V092 (Belegdatei an der Reise, #305)

**Entscheidung.** Eine Reise kann seit Issue #305 ausdrücklich eine bereits
hochgeladene Belegdatei tragen. Es gibt keine bestehende Tabelle dafür: die
Pivot `ea_asset_documents` verknüpft Belege ausschließlich mit Anlagegütern,
und `ea_entries.external_id = travel:<id>` verknüpft die Reise mit ihren
Buchungen, nicht mit einem Upload. Eine neue Migration ist daher unvermeidbar.
Alternativ verworfen: die Belegnummer der Reise als Verknüpfung umzunutzen —
deren Wert ist die eigene, brand-weite eindeutige Referenz der Reise, während
die OCR-Nummer des Uploads die Lieferanten-Rechnungsnummer ist; eine
Vorbelegung daraus erzeugt fachlich falsche und kollidierende Werte.

**Schema.** `ea_travel_trips` erhält eine nullable Spalte `document_id`
(`foreignId`, FK `ea_documents`, `nullOnDelete`) und den Unique-Index
`(brand, document_id)`. Der Index verhindert, dass ein Beleg zwei Reisen
desselben Brands gleichzeitig zugeordnet ist; mehrere NULL-Werte sind zulässig.
Serverseitig prüft `EaTravelController::resolveDocumentLink()` vor jedem
Schreiben: Brand, Existenz, Jahr und Monat der Reise, MIME-Typ aus
`application/pdf|image/png|image/jpeg` und keine bereits bestehende
Zuordnung zu einer anderen Reise. Das Setzen erfolgt nur über `document_id`
beim ausdrücklichen `POST /ea/travel` oder über `PUT /ea/travel/{id}/document`
(mit Pflichtschlüssel; `null` entfernt die Verknüpfung ausdrücklich). Die
Antwort trägt `document_id` und `document_name`; Geldbeträge bleiben ganze Cent.

**Backfill.** Keiner. Bestandsreisen behalten `null`; es wird kein Beleg aus
einer Belegnummer oder einem Dateinamen erfunden. **Rollback.** `down()` entfernt
Index und FK-Spalte; Belegzeilen und alle Beträge bleiben unverändert.

### Schema-Entscheidung V093 (Monatsabschluss bei signierter PDF, D-135)

**Entscheidung.** Eine gespeicherte signierte Monatsbericht-PDF bedeutet fachlich, dass der Monat abgeschlossen ist (D-135). Der Upload-Pfad schließt künftig selbst; Bestände mit einem solchen Nachweis werden einmalig nachgezogen. `ea_monthly_reports` trägt `(brand, year, month)`, `status` und `closed_at` bereits — die Migration ist nur wegen des Daten-Backfills nötig, nicht wegen des Schemas.

**Schema.** Keine Änderung: keine Spalte, kein Index und keine Tabelle wird angefasst; `note` bleibt unverändert.

**Backfill.** Ausgewählt werden nur bestehende `ea_monthly_reports`-Zeilen mit `status <> 'closed'`, zu denen `ea_documents` im selben Brand, Jahr und Monat eine signierte Monatsfassung trägt: `Monatsbericht-<J>-<MM>.pdf` oder der Altname `Berichtigung-monthly-<J>-<MM>.pdf`, `signed_storage_path` nicht null, neueste Zeile zuerst (höchste `id`) — dieselbe Regel wie `EaMonthLockService::signedMonthlyPdf()`. Diese Zeilen werden auf `status=closed` und `closed_at = signed_at` der neuesten Fassung gesetzt (bei null auf den Migrationszeitpunkt). Fremde Brands, andere Monate, die gesonderte `Berichtigung-<J>-<MM>.pdf` und unsignierte Fassungen schließen nichts; ohne Nachweis bleibt die Zeile `open`, bereits geschlossene Zeilen behalten ihren `closed_at`. Es werden keine Monatszeilen erfunden, kein `note` beschrieben; der Lauf ist idempotent.

**Rollback.** `down()` ist leer; einen Rückwärts-Backfill gibt es nicht. Für Änderungen nach dem Abschluss gibt es kein Wiederöffnen mehr: Der Monat wird automatisch dirty und eine signierte Berichtigung schließt ihn erneut (D-136). Der Backfill selbst bleibt unverändert.

## Beziehungen

- Buchung → genau ein Kunde und optional ein Projekt; Reise analog.
- Anlagegut → AfA-Plan je Jahr; der Plan wird beim Anlegen berechnet und
  gespeichert, nicht bei jeder Anzeige neu erzeugt.
- Ein Wechsel degressiv → linear ist einmalig, ab dem zweiten Jahr und nur mit
  Begründung; gebuchte Jahre bleiben unverändert (DEG-009 … DEG-014).
- Privatanteil > 50 % und < 100 % verlangt eine Entnahme-Buchung unter
  derselben Belegnummer (EUE-055).
- Reise → Buchung(en) und interne Ausgabe(n): die Verknüpfung läuft über
  `ea_entries.external_id = travel:<id>` bzw. `travel:<id>:night` (D-126);
  eine eigene Fremdschlüsselspalte braucht es dafür nicht. Dieselbe
  Belegnummer verbindet Reise, Buchung und Beleg für die
  Vollständigkeitsprüfung, ohne sie doppelt zu zählen.
- Reise → optional genau ein hochgeladener Beleg (#305) über
  `ea_travel_trips.document_id`; die Verknüpfung ist brand-, jahres- und
  monatsgebunden und ersetzt nicht die eigene `receipt_no` der Reise.
- Ein Reiseteil mit `0` Cent (etwa eine Reise ohne Kilometer, Tage und
  Nächtigung) erzeugt weder Buchung noch interne Ausgabe; die Reise bleibt mit
  ihren 0-Cent-Summen gespeichert und löschbar.

## API-Vertrag

Alle EAR-Endpunkte liegen unter `/api/management/ea/*`, sind authentifiziert
und auf die Management-Rollen begrenzt. Geld geht als ganzzahlige Cent über
die Leitung, Anteile als ganze Prozent, Sätze als Basispunkte. Antworten sind
brand-scoped; ein fremder Datensatz liefert 404, eine ungültige Eingabe 422.

- `GET reference`, `GET/PUT settings`, `GET summary`
- `GET/POST/PUT/DELETE entries`
- `GET/POST assets` (Index mit optionalem `scope=business|nutzungseinlage`),
  `GET assets/compare`, `GET assets/{id}/plan`,
  `POST assets/{id}/switch-to-linear`, `POST assets/carry-over` (idempotent,
  `{year}` aus `EaYear::SUPPORTED`), `POST/DELETE assets/{id}/documents`
  (Beleg am Stamm, markenbegrenzt). Die Buchungsaktion `POST
  assets/{id}/book-depreciation` erzeugt bei `scope = nutzungseinlage` einen
  Beleg der Nutzungseinlage ohne Journalbuchung.
- `POST vat/calc`, `POST travel/calc`, `POST est/calc`
- `GET/POST travel`, `DELETE travel/{id}`, `PUT travel/{id}/document`
  (#305: Belegdatei explizit setzen/ersetzen/entfernen; `document_id` muss im
  Body stehen, `null` entfernt die Verknüpfung); der Reisen-Tab erzeugt daraus
  interne Ausgaben und die zugehörigen Buchungen
  ([D-126](../owner-decisions.md#d-126-reisen-tab-erstellt-eigenbelege-und-buchungen))
- `GET/POST warehouse` (D-83b, Pflichtfelder validiert, `expense_kind` seit
  D-121 für jede Zeile Pflicht, Betriebsanteil aus dem Katalog abgeleitet)

Schreibende Aktionen erzeugen einen Audit-Eintrag ohne Dateiinhalte. Der
Servierer berechnet Preise, Summen und AfA; der Client rechnet nicht nach.
