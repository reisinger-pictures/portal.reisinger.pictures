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
| `ea_assets` | Anlagegüter | Interne Belegnummer `ANG-<Jahr>-<NNNN>` (serverseitig vergeben, schreibgeschützt), optionale Rechnungsnummer des Lieferanten (`supplier_invoice_no`), Anschaffungsdatum, Kosten in Cent, Wirtschaftsgutart (`movable`/`building`/`land`), Nutzungsjahre 0/2–99 (bei Grund und Boden leer), Betriebsanteil 0–100 % in 5-%-Schritten (bei genau 50 % wählbarer Scope, D-131), AfA-Kennzahl (nicht bei Grund und Boden), Methode, Gebäudesatz 2,5 %/1,5 %; `status = disposed` mit `disposed_on` (Stichtag) und `disposal_proceeds_cents` (Erlös in Cent, #348) |
| `ea_asset_years` | AfA- und Privatnutzungsplan je Jahr | Jahr, Methode, AfA in Cent, Restbuchwert in Cent, Privatanteil, Status; Nummer/Cent/Zeitpunkt des Belegs der Nutzungseinlage (`nutzungseinlage_beleg_*`, V089) |
| `ea_audit_logs` | Audit | Aktion, Akteur, Objekt; keine Dateiinhalte und keine Secrets |
| `ea_travel_trips` | gespeicherte Reisezeilen (D-83a, #285) | Jahr 2026, Brand, Fahrzeug, Kilometer, Land, Tage, Nächte, Geschäftstage/-nächte, Tag-/Nachtplan als JSON, abgeleiteter Betriebsanteil; Cent-Beträge vom Server berechnet, optionale Ist-Fahrt- und Ist-Nächtigungskosten in ganzen Cent |
| `ea_warehouse_entries` | Wareneingangsbuch WEB (D-83b) | Jahr 2026, Monat, Tag, Lieferant, Warenbezeichnung, Belegnummer, Ausgaben-Art, Betriebsanteil aus dem Katalog |

Die Migrationen sind überwiegend additiv; Backfill-Ausnahmen sind in den
einzelnen Schema-Entscheidungen dokumentiert (V079, V084; reine Umbenennungen V075, V089). Der aktuelle Stand
steht ausschließlich in
[`features/tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md#ad-2).

### Datenvertrag #348 — Ausscheidung ohne neue Migration

Die Spalten `status`, `disposed_on` und `disposal_proceeds_cents` sind seit V061
vorhanden und werden nun verwendet; es gibt **keine neue Tabelle und keine
Migration**. `status = disposed` und ein gesetzter Stichtag kennzeichnen das Gut
als ausgeschieden; der Stamm bleibt Löschziel einer separaten, bestätigten
Aktion. Die Jahreszeile des Ausscheidungsjahres ist das letzte Nutzungsjahr:
ihre AfA ist nach der Halbjahresregel gekürzt, ihr `book_value_cents` ist der
Restbuchwert danach. Ungebuchte Folgezeilen werden entfernt, gebuchte Zeilen
(`ea_entry_id` oder `status = booked`) bleiben byte-identisch — ebenso eine
offene Zeile mit bereits vergebener `nutzungseinlage_beleg_no`: ihre Nummer ist
ein ausgestelltes Dokument (D-129/D-131) und überlebt die Ausscheidung.

Die beiden automatischen Buchungen des Betriebsvermögens tragen die
`ea_entries.external_id` `ea_disposal:<assetId>:<jahr>:proceeds` bzw.
`...:residual`. Der Unique-Index `(brand, external_id)` (V065) macht den
Schreibpfad idempotent; ein zweiter Aufruf erzeugt keine zweite Buchung. Die
Rücknahme setzt den Stamm zurück, soft-deleted diese beiden Zeilen über
`SoftDeletable::deleteBy()` und schreibt den offenen Plan über
`EaAssetCreationService::writePlan()` neu; ein erneutes Ausscheiden restituiert
die vorhandenen Zeilen und aktualisiert ihre Beträge (gleiche `external_id`).
Eine wegen ihres Belegs stehen gebliebene, gekürzte Stichtagszeile schreibt die
Rücknahme aus dem `final_row_original` des letzten `disposed`-Audits
byte-identisch zurück — ohne neue Nummer und ohne Zählerverbrauch.

### Schema-Entscheidung V062 (Journal, Belege, Monat)

**Schema.** `ea_entries` erhält nullable `day`, `category`, `description`;
bestehende Zeilen bleiben ohne Tagesdatum gültig (Monat bleibt Pflichtfeld).
Neu: `ea_documents` (Belegmetadaten, Prüfsumme, privater Pfad), `ea_hours`
(Minuten), `ea_warehouse_entries` (Wareneingang in Cent), `ea_applications`
(Anträge; Feature entfernt, Tabelle bleibt ohne UI-/API-Zugriff bestehen),
`ea_signatures` (Signaturstatus) und `ea_monthly_reports`
(Monatsstatus, eindeutig je Brand/Jahr/Monat). Alle Tabellen tragen `brand`,
Geld ist `*_cents`, Zeit `minutes`; es gibt keine Float-Spalten.

**Backfill.** Keiner. Bestehende Buchungen haben kein Tagesdatum; die Anzeige
zeigt dann nur den Monat. Ein Monatsbericht entsteht erst beim Abschluss.

**Rollback.** `down()` ist nach Repository-Policy leer. Der additive Weg
lässt bestehende Buchungen unverändert; neue Tabellen sind unabhängig.

Nachtrag 2026-11-29 ([D-116](04-data-model.md#d-116-stunden-tragen-datum-und-uhrzeit),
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
[D-121](06-api-contracts.md#d-121-jede-wareneingangszeile-braucht-eine-ausgaben-art)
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

`POST /ea/assets/{id}/switch-directory` schreibt nur den strukturellen
Wechsel-Datensatz (`ea_asset_directory_switches` mit Namens-Snapshot `name`,
`ea_document_id: null`, `receipt_no: null`), den Stamm (`scope`,
`is_nutzungseinlage`) und den offenen Plan: gebuchte und Beleg-tragende
`ea_asset_years`-Zeilen bleiben byte-identisch; nur offene Zeilen werden für
das Zielverzeichnis neu erzeugt. Der Stamm wird in der Transaktion gesperrt
und neu gelesen; hat eine parallele Anfrage den Scope inzwischen geändert,
bricht der Wechsel mit 409 ab und es entsteht kein zweiter
Wechsel-Datensatz. **Dokument und Nummer entstehen erst in der
Abschlussvorbereitung des Wechseljahrs (#384/V104):** Der
Verzeichniswechsel-Beleg ist dann ein verschlüsseltes `EaDocument` mit
`receipt_no = WECHSEL-<Jahr>-<NNN>` aus dem Kreis `wechsel`, deutschem
`original_name` `Verzeichniswechsel-Beleg-<Jahr>-<MM>.pdf` und einer
Pivot-Zeile in `ea_asset_documents`; die Nummernvergabe auditiert die
Vorbereitung gesondert. Die Audit-Aktion `verzeichniswechsel_beleg_created`
des Endpunkts trägt altes und neues Verzeichnis, Betriebsanteil, Begründung
und `switch_id` — noch keine Dokument-ID und keine Nummer. Der Beleg
erzeugt keine `ea_entries` und keine neue Spalte; vorhandene Belegnummern
werden nicht umgenummert.

Das **private** Verzeichnis wird wie das Anlagenverzeichnis geführt; zusätzlich
zur steuerlich absetzbaren AfA-Buchung nach [D-133](04-data-model.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)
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
der Privatanteil. Bei `scope = business` entsteht die AfA-Buchung mit
`ea_entry_id` dagegen ausschließlich in der Abschlussvorbereitung (#396);
der Endpunkt antwortet dort mit 422 und erzeugt keine Buchung.

Eine neue Tabelle `ea_asset_documents` verknüpft `ea_asset_id` und
`ea_document_id` (beide FKs, `brand`, eindeutig je Paar). Sie hat **keine**
Jahresspalte: Belege gehören zum Stamm und werden beim Jahreswechsel nicht
kopiert. Der gespeicherte `sha256` bleibt als Inhalts-Fingerabdruck erhalten,
dient aber nicht mehr der Unterdrückung wiederholter Uploads
([D-123](04-data-model.md#d-123-keine-sha-basierte-unterdrückung-wiederholter-beleg-uploads)).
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

**Stand seit V089/D-131 (#289), präzisiert durch #384/V104:** Der gemeinsame
Kreis `eb` und das Format `EB-<Jahr>-<NNN>` gelten nur noch für bereits
vergebene Nummern. Neue Belege laufen in den getrennten Kreisen `ne`
(Beleg der Nutzungseinlage, `NE-…`) und `ia` (interne Ausgabe, `IA-…`);
vorhandene `ea_number_sequences.eb`-Zeilen bleiben byte-identisch. Neue
Nummern vergibt ausschließlich die Abschlussvorbereitung — die Erzeugung
läuft nummernlos (`receipt_no: null`); die folgende historische Aussage
„Die Nummer wird bei der Erzeugung vergeben" ist insoweit superseded. Die
folgenden Absätze beschreiben die historische Entscheidung.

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

**Superseded in zwei Punkten durch V104/#384:** `invoice_no` ist seither
**nullable** (nicht mehr `NOT NULL`), und die Nummer wird **nicht** beim
Anlegen vergeben, sondern erst in der Abschlussvorbereitung; ein neues Gut
entsteht mit `invoice_no === null`. Die folgenden Absätze beschreiben die
historische Entscheidung von 2026-12-02.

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
[D-133](04-data-model.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)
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
  (Beleg am Stamm, markenbegrenzt). `POST
  assets/{id}/book-depreciation` bucht bei `scope = nutzungseinlage` die
  31.12.-AfA (D-133, idempotent); bei betrieblichen Gütern antwortet er mit
  422 und erzeugt keine Buchung — die betriebliche AfA entsteht
  ausschließlich in der Abschlussvorbereitung (#396).
- `POST vat/calc`, `POST travel/calc`, `POST est/calc`
- `GET/POST travel`, `DELETE travel/{id}`, `PUT travel/{id}/document`
  (#305: Belegdatei explizit setzen/ersetzen/entfernen; `document_id` muss im
  Body stehen, `null` entfernt die Verknüpfung); der Reisen-Tab erzeugt daraus
  interne Ausgaben und die zugehörigen Buchungen
  ([D-126](05-ui.md#d-126-reisen-tab-erstellt-eigenbelege-und-buchungen))
- `GET/POST warehouse` (D-83b, Pflichtfelder validiert, `expense_kind` seit
  D-121 für jede Zeile Pflicht, Betriebsanteil aus dem Katalog abgeleitet)

Schreibende Aktionen erzeugen einen Audit-Eintrag ohne Dateiinhalte. Der
Servierer berechnet Preise, Summen und AfA; der Client rechnet nicht nach.

## Owner Decisions

### D-81: Externally signed PDFs — verify on upload, no public `/verify`

The portal produces the PDF, the user downloads it, signs it with an external provider and uploads it back; there is no public `/verify` endpoint, the upload verifies the signature in addition to the existing SHA-256/JWT content binding, and no QES or trust-chain claim is made while `pdfsig` stays out of the image.

### D-83: Migrations approved for travel persistence and the WEB data model

New migrations are approved for travel-trip persistence and for the WEB data model (`business_share`, `expense_kind`, `supplier`, `WE*` receipt numbers, required fields), while the general [migration policy](../../backend/AGENTS.md) stays in force: documented schema, backfill and rollback decision first, deployed migrations never modified, required seeding per the backend rules.

### D-84: PHP CMS/PAdES parser for signed-PDF upload verification

The upload-time signature check of D-81 uses a **PHP CMS/PKCS#7-PAdES parser** in the deployment image, an owner-approved dependency change like D-82, with `pdfsig` still excluded, no public `/verify`, no QES/trust-chain claim and no change to the existing SHA-256/JWT content binding — a successful check means a verifiable signature over those bytes, not a trusted signer. See [EAR data model](04-data-model.md).

### D-85: Per-year asset directories with a separate private directory

The Anlagenverzeichnis is kept **per Wirtschaftsjahr** — entries duplicated per year and carried forward automatically onto one stable master record whose evidence receipts are never duplicated per year — and there are two separately managed directories: business assets book a tax-deductible depreciation, private assets produce a **Beleg der Nutzungseinlage** that documents the theoretical depreciation, a deliberate deviation from EUE-054 that routes sub-50 % assets to the private directory; the private↔business transition stays open in issue [#55](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/55). [D-130](03-engine.md#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) präzisiert die Grenze auf ≤ 50 % und die Planlänge der Nutzungseinlage. [D-133](04-data-model.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112) ersetzt die frühere Aussage „never creates a journal expense": der Beleg bleibt zusätzlich bestehen, und der gekappte Betriebsanteil wird am 31.12. als AfA-Ausgabe gebucht. See [V071 decision](04-data-model.md#schema-entscheidung-v071-anlagenverzeichnisse-je-jahr-d-85), all amounts whole cents per [`AGENTS.md`](../../AGENTS.md).

### D-86: One custom Beleg per trip — no ODS-style leg rows

A trip is **one custom Beleg** carrying all its details: the one-row-per-trip model from V070 stays, no legs table and no repeated Belegnummer are added, brand-wide `receipt_no` uniqueness stays in force (EUE-077 as applied to the portal model), and the domain helpers become a product path only if a future decision adds leg rows. See [EAR data model](04-data-model.md), amounts whole cents per [`AGENTS.md`](../../AGENTS.md).

### D-89: Asset groups are one billing unit, receipts stay on the items

An asset group is its **own master record** with a brand, a name and a whole-percent business share, and it is **one billing unit**: a business group produces exactly one EUE-055 withdrawal (KZ 9040, receipt `GR-<group id>`) over the summed acquisition costs, a private group exactly one Eigenbeleg per year over the summed linear depreciation capped at those costs, member assets produce no individual booking while grouped, the group share overrides the member shares (which stay informational), receipts stay attached to the individual assets (D-85), and grouping a booked year fails closed while detaching restores individual bookings. [D-130](03-engine.md#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) präzisiert die private Gruppenformel (Summe der Mitgliederbeiträge × Gruppenanteil, Ende bei kumulierten Eigenbelegen gleich der Mitgliederkosten). Issue [#57](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/57).

**Entry-year exception (#465):** the booked-year guard on a single asset's master edit has exactly one exception, in entry-year terms — the **entry year (Eintragejahr)** is the calendar year of `ea_assets.created_at` (the stable master's first registration, not the acquisition year), and a full master edit stays permissible while **cumulatively**: the asset is single (no group, no booked group), **all** booked years lie in the entry year, December of the entry year is not locked (`EaMonthLockService::lockReason(entryYear, 12) === null`), the asset has no Nutzungseinlage amendments, and it is not disposed. It applies in both directories (`business` + `nutzungseinlage`); a directory change via PUT stays forbidden (D-131, `switch-directory` only), as does a degressive↔linear method switch (the `switchToLinear` path and its irreversibility rule are unchanged), disposal/undo and all group operations, and deletion stays blocked with a booked year. Under the exception the whole plan is rewritten from the (possibly new) acquisition year through the existing write paths (`EaAssetCreationService::writePlan`); the booked entry-year row keeps its `EaEntry` — same ID, status `booked` — with the rewritten amount (Nutzungseinlage: the new beleg amount; business: the new `business_use_cents`), beleg identity (number/created_at) and booking timestamp preserved, and the normal update audit. Unbooked retro rows before the entry year are replanned too; a booked row outside the entry year means the exception does not apply (BOOKED_ASSET_MESSAGE, 422). If the new plan contains no row in the entry year, the edit fails closed with a German 422 and the transaction rolls back. The entry rewrite itself is delegated to the booking service as the sole `EaEntry` writer (`EaNutzungseinlageBookingService::rewriteBookedEntry`: row lock, authoritative December recheck, previous-amount audit in `rewriteOpenBeleg` style; business entries also follow the new category's `e1a_code`). The asset kind must stay unchanged under the exception (a kind change would bypass the method prohibition), and at exactly 0 % the booked entry and beleg identity stay untouched (0 % noop contract) while the plan is still replanned. `EaAsset::bookedYears()` is the one PHP booked definition (status `booked` or `ea_entry_id` set), shared by candidate, snapshot and guard; group semantics are unchanged. `created_at` is exposed additively in `EaAssetController::serialize()`; the edit dialog's narrow predicate (`eaAssetEditableInEntryYear`) mirrors the constellation from the payload (kind select locked in that mode), while the global `eaAssetHasBookedYear` (group/receipt panels) is unchanged. No migration — `created_at` exists. Issue [#465](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/465).

### D-90: A document position is an allocation; split and merge are two directions of the same link

A **position** is an enriched pivot row on the existing `ea_asset_documents` link (`label`, whole-cent `amount_cents`, `ordinal`, NULLs and no backfill for existing links, no new position master table, no group document store), so **split** allocates one `EaDocument` to N independently billed `EaAsset` items — refusing over-allocation when a `total_cents` exists (422) and reporting a partial allocation as remainder — and **merge** assigns N documents' assets to one existing group that stays one billing unit (D-89); split and merge are therefore mutually exclusive per item, not a double booking. Issue [#59](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/59), schema in [EAR data model](04-data-model.md) (V074).

### D-93: GWG only in the acquisition year; private assets always linear

Immediate expensing is a **depreciation-method** rule with two boundaries: the GWG hint applies only in the asset's acquisition year (no badge and no hint in later years), and a private asset (`scope === 'nutzungseinlage'` or the `is_nutzungseinlage` flag, for a group member decided by the effective group share) is always depreciated linearly over its useful life — never GWG, never degressive — with a later group-share change linearising the open plan while booked years stay untouched and no new private↔business transition workflow introduced. Issue [#55](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/55).

### D-96: SHA-Treffer mit abweichenden Metadaten ist ein Konflikt (superseded by D-123)

Am 2026-11-29 durch D-123 abgelöst: der SHA-Wert unterdrückt keinen Upload mehr und erzeugt keinen Konflikt; der bisherige Vertrag antwortete auf identische Bytes mit abweichendem Monat oder abweichender Belegnummer mit **409** und nannte die vorhandene Dokument-ID samt Monat/Belegnummer, war nie eine stille Umwidmung und blieb bei identischen Metadaten idempotent. Issue [#92](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/92).

### D-113: Wirtschaftsgutarten und Vorgabe-Nutzungsdauer je Kategorie

Die Einlage wird nach der Art des Wirtschaftsguts unterschieden — bewegliche Güter mit dem Teilwert im Einlagezeitpunkt und KZ 9130 über die Restnutzungsdauer (Sofortabschreibung unter 1.000 € netto), Gebäude mit historischen Anschaffungs-/Herstellungskosten oder niedrigerem Teilwert und 2,5 % bzw. 1,5 % über KZ 9130, Grund und Boden ohne laufende AfA und ohne Kennzahl bei der Einlage (D-128) —, und jede Ausgabenkategorie mit einer AfA-Kennzahl (9130, 9134, 9135, 9500; E1B-Präfix wird entfernt) trägt **eine** Vorgabe-Nutzungsdauer in ganzen Jahren (2–99), die das Anlagegut im betrieblichen wie im privaten Verzeichnis vorbelegt und je Gut überschreibbar bleibt; Kategorien ohne AfA-Kennzahl und Einnahmenkategorien lehnen einen Wert ab, alte Katalogzeilen lesen sich als `null`, und der Default-Betriebsanteil bleibt ein eigenes Feld je Zeile (D-110). Issue [#151](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/151).

### D-116: Stunden tragen Datum und Uhrzeit

Stunden erfassen **Datum und Uhrzeit** statt eines Tags 1–31; Monat und Sortierung folgen dem Zeitstempel, und Altdaten mit Tag *N* werden per Migration auf den *N.* des Monats abgebildet. Issue [#119](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/119).

### D-123: Keine SHA-basierte Unterdrückung wiederholter Beleg-Uploads

Die SHA-basierte Unterdrückung entfällt ganz: dasselbe PDF darf mehrfach importiert werden (eine Rechnung, mehrere Buchungszeilen, gleiche Bytes, gleicher Tag, gegebenenfalls gleicher Betrag) — kein 409, keine stille Umwidmung, kein n:m-Modell; das ersetzt D-96. Issue [#92](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/92).

### D-128: Grund und Boden ist ein Sonderfall ohne AfA

Grund und Boden ist ein **Sonderfall im Modell** — ohne AfA-Kennzahl, ohne Nutzungsdauer und ohne AfA-Plan, angesetzt zu Anschaffungskosten bzw. niedrigerem Teilwert, steuerlich relevant erst bei einer späteren Veräußerung; Gebäude werden mit 2,5 % bzw. 1,5 % abgeschrieben, bewegliche Güter wie bisher, und D-113 sowie die AfA-, Eigenbeleg- und Monatsabschlussregeln bleiben unangetastet. Issue [#151](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/151).

### D-129: Deutsche, kanonische Bezeichner der Nutzungseinlage

Die internen Bezeichner des privaten Anlagenverzeichnisses sind deutsch und kanonisch: `is_nutzungseinlage` als DB-/API-/TS-Feld, `scope = 'nutzungseinlage'` als Scope-Wert und die Tab-ID `nutzungseinlagen` mit der URL `?bereich=nutzungseinlagen`. Eine UI-Kompatibilität für die alte Schreibweise ist ausdrücklich nicht erforderlich — `?bereich=private-anlagen` ist kein gültiger Link mehr, und die frühere Kennzeichnung als stabile URL ist überholt. V084 führt die Umbenennung sauber in der Datenbank durch (`ea_assets.is_private_investment` → `is_nutzungseinlage`, Scope-Werte `private` → `nutzungseinlage` in `ea_assets` und `ea_asset_years`), ohne erfundene Zeilen, ohne Geldänderung und mit `down()` als Umkehrung; eine Kompatibilitätsschicht in UI oder API entsteht nicht. [D-130](03-engine.md#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) ändert die Einordnungsgrenze auf ≤ 50 %, nicht die Bezeichner. Schema-/Backfill-/Rollback-Detail: [`features/ea/04-data-model.md`](04-data-model.md#schema-entscheidung-v084-kanonische-bezeichner-der-nutzungseinlage-d-129).

### D-131: 50 Prozent in beiden Verzeichnissen und Verzeichniswechsel mit Beleg

Bei einem effektiven Betriebsanteil von **genau 50 %** darf ein Anlagegut beim Anlegen in beiden Verzeichnissen eingetragen werden; unter 50 % nur in den Nutzungseinlagen, über 50 % nur im Anlagenverzeichnis. Der Client übermittelt `scope` ausschließlich bei genau 50 %; bei jedem anderen Anteil leitet der Server ihn aus dem Anteil ab (0–50 % → `nutzungseinlage`, 50–100 % → `business`, 5-%-Schritte). Innerhalb eines Verzeichnisses bleibt der Anteil auf dessen Band beschränkt; eine Anteilsänderung, die das Verzeichnis wechseln würde, weist der normale Bearbeitungspfad mit einer deutschen 422 ab.

Der Wechsel eines bestehenden Guts zwischen den Verzeichnissen läuft nur über einen eigenen, bewusst aufwendigen Pfad `POST /ea/assets/{id}/switch-directory`: die Begründung ist ein Pflichtfeld (mindestens 10 Zeichen) und der Pfad schreibt nur den Wechsel-Datensatz (`ea_asset_directory_switches`, `document: null`); der **Verzeichniswechsel-Beleg** als Dokument am Stamm des Guts entsteht erst in der Abschlussvorbereitung des Wechseljahrs (#384/V104) — eigener Nummernkreis `WECHSEL-<Jahr>-<NNN>`, PDF mit Gut, altem und neuem Verzeichnis, Anteil und Begründung, Audit-Eintrag der Vorbereitung. Der Endpunkt selbst auditiert den Wechsel ohne Nummer und ohne Dokument (`switch_id`, noch keine Dokument-ID). Der Beleg dokumentiert nur; er bucht selbst nichts. Die Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis (betrieblich: AfA und EUE-055-Entnahme; privat: Beleg der Nutzungseinlage als Dokumentation der fiktiven AfA **und** die AfA-Ausgabe des gekappten Betriebsanteils am 31.12. nach [D-133](04-data-model.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)). Gebuchte Jahre, vorhandene Belege und vergebene Nummern bleiben byte-identisch; offene Jahre werden für das Zielverzeichnis neu geplant. Gruppenmitglieder folgen dem Gruppenanteil; eine Gruppe mit gebuchtem Jahr bleibt gesperrt. Die freie Wahl bei 50 % gilt für einzelne Anlagegüter; eine Anlagegruppe hat keinen eigenen Scope und bleibt bei 50 % eine Nutzungseinlage (D-89). Degressiv ist bei genau 50 % weiterhin unzulässig (D-93/D-130), und die Planlänge der Nutzungseinlage nach D-130 bleibt unverändert. Die alte Aussage in D-85/D-130, 50 % gehöre zwingend in die Nutzungseinlagen, ist damit insoweit überholt.

„Eigenbeleg" war nur ein Sammelbegriff für interne Belege. Die drei Arten erhalten eindeutige deutsche Namen, auch in Datenbank, API und TypeScript: der Beleg der Nutzungseinlage heißt `nutzungseinlage_beleg_*` (vormals `eigenbeleg_*` an `ea_asset_years` und `ea_asset_group_years`, UI „Beleg der Nutzungseinlage"), die monatliche Eigenausgabe heißt `interne_ausgabe` (vormals „Monats-Eigenbeleg", UI „Interne Ausgabe"), und der neue Beleg heißt `verzeichniswechsel_beleg` (UI „Verzeichniswechsel-Beleg"). Vergebene Nummern (`EB-<Jahr>-<NNN>` sowie die historischen Formen `EB-<assetId>-<Jahr>`, `EB-<Jahr>-<Monat>-<ID>` und `EBG-<groupId>-<Jahr>`) bleiben byte-identisch und werden nicht umgenummert; der alte Nummernkreis `eb` bleibt als Bestandszeile erhalten. Neue Belege erhalten eigene Kreise und Präfixe: `ne` / `NE-<Jahr>-<NNN>` für den Beleg der Nutzungseinlage, `ia` / `IA-<Jahr>-<NNN>` für die interne Ausgabe, `wechsel` / `WECHSEL-<Jahr>-<NNN>` für den Verzeichniswechsel-Beleg. Endpunkte, Klassen, Felder, Audit-Aktionen (`nutzungseinlage_beleg_created`, `interne_ausgabe_created`, `verzeichniswechsel_beleg_created`) und Typen folgen den neuen Namen — ohne Backfill historischer Audit-Zeilen, ohne Änderung abgelegter PDF-Namen/-Pfade oder gepinnter EUE-Texte und ohne Kompatibilitätsschicht. Issue [#289](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/289). Präzisiert [D-85](04-data-model.md#d-85-per-year-asset-directories-with-a-separate-private-directory), [D-130](03-engine.md#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) und die Bezeichner aus [D-129](04-data-model.md#d-129-deutsche-kanonische-bezeichner-der-nutzungseinlage).

### D-133: Nutzungseinlage bucht den Betriebsanteil am 31.12.

Für eine Nutzungseinlage entsteht am Jahresende zusätzlich zum **Beleg der Nutzungseinlage** eine echte AfA-Ausgabe-Buchung: `direction = expense`, `kind_type = AfA`, `category = AfA`, `e1a_code = 9130`, `month = 12`, `day = 31`, `business_share = 100` und `amount_cents = business_amount_cents = nutzungseinlage_beleg_cents` (der gekappte Betriebsanteil nach [D-130](03-engine.md#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg), nicht `business_use_cents`); `receipt_no` ist die Nummer des Belegs der Nutzungseinlage (`NE-…`, Bestandsnummern bleiben byte-identisch) — vor der Abschlussvorbereitung `null`; die Vorbereitung zieht die vergebene Nummer an der Buchung nach. Der Beleg selbst bleibt unverändert bestehen und dokumentiert weiter die fiktive AfA; kein Bestandsbeleg wird umgeschrieben oder gelöscht. Bei **0 %** Betriebsanteil entsteht keine Buchung und kein 0-€-Eintrag — die API antwortet mit der deutschen 422 „Für dieses Jahr ist keine betriebliche Abschreibung vorhanden." Bei 0 % entsteht außerdem kein neuer Beleg der Nutzungseinlage und keine Nummer (#383); ein bereits ausgestellter Beleg bleibt unverändert.

Die Buchung ist idempotent über die Verknüpfung in der Jahreszeile (`ea_asset_years.ea_entry_id` bzw. für private Gruppen `ea_asset_group_years.ea_entry_id` aus V091) und entsteht **automatisch am 31.12.** des Jahres über das tägliche Kommando `ea:book-nutzungseinlagen` (abgelaufenes Jahr, am 31.12. zusätzlich das laufende); `POST /ea/assets/{id}/book-depreciation` bleibt als Nachhol-/Altjahresweg erhalten. Ein Gruppenmitglied bucht **eine Buchung je Gruppe und Jahr** über dieselbe Aktion; ein fehlendes Gruppenjahr wird mit 422 abgewiesen. Ein gebuchtes Gruppenjahr sperrt Gruppenänderungen über `hasBookedYear()`. Ein gesperrter Dezember (abgeschlossen oder signiert) wird vom Kommando übersprungen.

#464 Finding 6 ergänzt die Statusführung für **Einzelgüter**: entsteht durch `bookAsset()` eine neue Buchung — oder vervollständigt ein erfolgreicher In-Place-Rewrite im offenen Dezember (`syncAfterShareChange`, #464 redo NEW-1) die gebuchte Summe — nach der alle Verbrauchszeilen gebucht sind und die Summe der gebuchten Belege die Anschaffungskosten erreicht (reihenfolgenunabhängig, #464 redo MEDIUM B), schreibt der einzige Disposal-Record-Writer `EaAssetDisposalService::recordDisposal` `ea_assets.status = disposed`, `disposed_on` auf den 31.12. des letzten Verbrauchsjahrs und `disposal_proceeds_cents = 0` (NE-Invariante aus #441) und einen `disposed`-Audit-Eintrag mit Auto-Verbrauchsgrund. Manuell ausgeschiedene Güter und Replays einer bereits gebuchten Zeile werden nicht überschrieben bzw. erneut ausgelöst. Die bestehende Rücknahme (`EaAssetDisposalService::undo()`) stellt ein solches Gut im offenen Dezembermonat wieder auf aktiv zurück, ohne die Schlussbuchung zu entfernen; ein unveränderter Share-Sync danach löst nicht erneut aus. **Gruppen und Gruppenmitglieder sind in v1 ausgenommen**; ihre Auto-Ausscheidung ist ein eigener Folgeschritt. 0-%-Güter haben keine Belege und scheiden nie automatisch aus.

**Rollback-Schritt zu #464 (Runbook, vor einem Revert mit dem neuen Code ausführen):** Auto-Ausscheidungen zuerst über die bestehende Rücknahme (`EaAssetDisposalService::undo()`, „Ausscheidung zurücknehmen“) aufheben, *solange der neue Code live ist* — ein Revert entfernt die Undo-Ausnahme für die gebuchte Schlusszeile und würde automatisch ausgeschiedene Güter sonst als ausgeschieden stranden lassen. Gebuchte Stub- und Degressiv-Endlauf-Zeilen bleiben danach persistent (byte-identisch, #348) und werden vom alten Code nur als gespeicherte Historie gelesen.

Diese Entscheidung ersetzt die Aussagen „never creates a journal expense" in [D-85](04-data-model.md#d-85-per-year-asset-directories-with-a-separate-private-directory) und „privat: fiktive AfA als Beleg der Nutzungseinlage ohne Ausgabe" in [D-131](04-data-model.md#d-131-50-prozent-in-beiden-verzeichnissen-und-verzeichniswechsel-mit-beleg); der gepinnte ODS-Wortlaut von EUE-054 in `features/eur/cleanroom/rules.json` bleibt unverändert, weil er die Quelle beschreibt. Schema-/Backfill-/Rollback-Entscheidung zu V091: [Datenmodell](04-data-model.md#schema-entscheidung-v091-buchungsverknüpfung-am-gruppenjahr-d-133). Issue [#302](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/302).

### D-135: Signierte Monats-PDF schließt den Monat

Eine gespeicherte signierte Monatsbericht-PDF bedeutet fachlich: **der Monat ist abgeschlossen**. Der erfolgreiche Upload setzt deshalb atomar `ea_monthly_reports.status=closed` und `closed_at` und schreibt den `month_closed`-Audit; bereits geschlossene Monate behalten ihren Abschlusszeitpunkt. Die Regeln aus D-124 bleiben (Nachweis ist weiterhin die signierte Monatsbericht-PDF bzw. der Altname, die gesonderte Berichtigung ist kein Nachweis, Wiederöffnen bleibt ein auditierter Sonderweg), aber der getrennte bestätigungspflichtige Schließ-Schritt entfällt für den Upload-Pfad: **diese Klausel von D-124 ist hiermit superseded**. Ein Upload wird abgelehnt, solange die Beleglage unvollständig ist oder Prüfungen offen sind; damit kann eine signierte Fassung nicht mit einem offenen Monat auseinanderlaufen. Bestehende Monate mit einer qualifizierten signierten PDF werden einmalig per V093 nachgezogen (kein Backfill anderer Zeilen, `down()` leer). Die Monatsübersicht bietet vor dem Upload nur „Monat signieren" und danach den Download der signierten Fassung; der Export-Vertrag (`scope=signed` nur mit lesbaren gespeicherten Bytes, keine 200 aus dem Abschlussstatus) bleibt unverändert. Issue [#320](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/320).

[D-136](04-data-model.md#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) superseded die Klausel „Wiederöffnen bleibt ein auditierter Sonderweg": es gibt keinen Wiederöffnungs-Endpunkt mehr; eine nachträgliche Änderung macht den Monat automatisch dirty, und die signierte Berichtigung schließt ihn erneut.

### D-136: Automatisch dirty nach Signatur, Berichtigung wird neuer Nachweis

Nachdem ein Monat durch eine signierte Monatsbericht-PDF abgeschlossen ist, macht **jede steuerlich relevante EA-Änderung** den Monat automatisch „dirty": `ea_monthly_reports.status` wird wieder `open`, `closed_at` wird gelöscht und ein auditierter `month_dirtied`-Eintrag hält Ursache, betroffene (Jahr, Monat)-Paare und den auslösenden Datensatz fest. Die harte 422-Schreibsperre aus D-97/D-124 entfällt für diese Pfade; ein explizites Wiederöffnen gibt es nicht mehr (`POST /ea/month/reopen` und der UI-Knopf entfallen). Ein fehlgeschlagener Schreibversuch markiert nicht dirty, und der zentrale Guard bleibt als Ort der Monatsauflösung erhalten, wird aber vom Ablehnen auf das Markieren umgestellt.

Steuerlich relevant sind insbesondere Buchungen und Belege aller Monate sowie Anlagen- und Gruppenänderungen mit Buchungswirkung. Die Monatszuordnung folgt der Buchungswirkung, nicht dem Datum der Änderung: bei einer Nutzungseinlage ist der **Dezember** jedes betroffenen Jahres maßgeblich (D-133, Buchung am 31.12.), bei einem Betriebsgut im AV der **Januar** der Folgejahre für die Buchungen auf Vorjahre; Anteile können auch unterjährig wechseln und werden dem jeweiligen Buchungsmonat zugeordnet. Eine Änderung, die mehrere Monate betrifft, markiert jeden dieser Monate dirty.

Die zuvor signierte Monats-PDF bleibt als historischer Nachweis gespeichert und herunterladbar, schließt den dirty gewordenen Monat aber nicht mehr. Die Oberfläche zeigt den Zustand „Änderungen nach Signatur" und bietet statt des ersten Signierlaufs eine **Berichtigung** an. Das Berichtigungs-PDF listet **alle** steuerlich relevanten Audit-Änderungen seit dem letzten wirksamen Nachweis – auch eine reine Anteilsänderung einer Privatanlage mit Dezember-Wirkung und eine Anteilsänderung im AV mit Januar-Wirkung – mit Zeitpunkt, Aktion, Belegnummer, Richtung, Betrag, Betriebsanteil und Beschreibung, sodass der Inhalt inhaltlich prüfbar ist.

Der Upload der signierten Berichtigung schließt den Monat atomar wieder und setzt eine neue Nachweis-Grenze; jede spätere Änderung macht ihn erneut dirty und verlangt eine neue Berichtigung. Damit ersetzt die signierte Berichtigung für einen dirty gewesenen Monat die Klausel aus D-124, dass die gesonderte Berichtigung kein Abschlussnachweis sei; der getrennte bestätigungspflichtige Schließ-Schritt entfällt entsprechend D-135 auch hier. Der Export-Vertrag (`scope=signed` nur aus lesbaren gespeicherten Bytes) bleibt unverändert. Issue [#321](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/321).
