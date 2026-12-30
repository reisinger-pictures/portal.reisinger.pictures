# EAR · API-Vertrag für die Buchhaltungsansicht

Alle Endpunkte liegen unter `/api/management/ea/*`, sind authentifiziert und
brand-scoped. Geld ist immer ganzzahlige Cent, Zeit ganze Minuten, Anteile
ganze Prozent in 5-%-Schritten. Ein fremder Datensatz ist ein 404, eine
ungültige Eingabe ein 422. Alle Antworten enthalten keine Paritäts- oder
Technikdetails.

**Abgrenzung zur gepinnten OpenAPI:** Das Handoff-Artefakt
`prototype/docs/openapi.yaml` beschreibt eine Server-to-Server-Integrations-API,
die das Portal nicht implementiert und nicht produktiv nutzt. Es ist
Übergabeinformation, nicht der Portal-Vertrag ([D-71](06-api-contracts.md#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract)).
Token-Scopes, `Idempotency-Key`, `409`, `429`/`Retry-After`, Ratenlimit und
`POST /integrations/invoices` sind daher keine Portal-Anforderungen. Der
Betriebsanteil wird an der Portal-Grenze zwischen Katalog (0.0–1.0) und API
(0–100) explizit konvertiert; die Engine wird serverseitig gerufen, niemals vom
Browser.

## Jahr

`GET /ea/years`

```json
{
  "pinned_years": [2024, 2025, 2026],
  "bookable_years": [2026],
  "last_pinned_year": 2026,
  "default_year": 2026,
  "active_years": [2026],
  "closed_months": [{"year": 2026, "month": 11}]
}
```

`pinned_years` sind die **Regeljahre** mit eingepflegter, gepinnter Basis
(Tarif, SV-Tabellen, Kilometergeld, AfA); sie tragen die Vorjahresvergleiche
EUE-056/057 und bleiben deshalb auch 2024 und 2025. `bookable_years` ist die
Schnittmenge aus `pinned_years` und den **Buchungsjahren**, die mit 2026
beginnen. `last_pinned_year` ist das jüngste Regeljahr; es ist der Fallback für
jedes spätere Buchungsjahr. `default_year` ist das laufende Jahr, wenn es
buchbar ist, sonst `last_pinned_year`. Ein `warnings`-Feld gibt es nicht mehr.

`active_years` sind die Jahre mit mindestens einer Buchung im aktuellen Brand.
Die UI zeigt im Jahres-Selector nur diese Jahre plus das laufende Jahr; das ist
eine Anzeigeregel, keine Einschränkung der akzeptierten `year`-Werte.

`closed_months` (#430) nennt die abgeschlossenen Monate des aktuellen
Brands als `{year, month}`-Paare, chronologisch sortiert: nur
`ea_monthly_reports` mit `status = closed` und gesetztem `closed_at`
(der Monatsabschluss setzt beides gemeinsam, eine Verunreinigung danach
beides zurück). Die UI nutzt die Liste, um ohne Deep-Link den frühesten
offenen Monat defaultmäßig zu wählen — auch über die Jahresgrenze.

Alle übrigen Endpunkte akzeptieren `year` als Query-Parameter (GET) oder im
Body (POST/PUT). Buchbar ist jedes Jahr ab 2026; 2024, 2025 und frühere Jahre
sind kein Buchungsjahr und ergeben ein 422 mit der Meldung aus
`EaYear::assertBookable()` („Buchungsjahre ab 2026 …"). Ohne Parameter gilt das
laufende Buchungsjahr (`EaYear::currentOrLast()`): 2026 in 2026, 2027 ab 2027,
und vor 2026 das letzte Regeljahr.

Alle Lese-Endpunkte akzeptieren dieselbe Grenze — nur Buchungsjahre ab 2026.
Buchungsdaten vor 2026 gibt es nicht: das Buchhaltungsschema wurde mit V061 für
das Buchungsjahr 2026 eingeführt, die `ea_*`-Tabellen sind vor dem ersten
Buchen leer.

Fehlt für ein Buchungsjahr die gepinnte Regelbasis (`year > last_pinned_year`,
heute 2027), bricht der Request **nicht** ab: Tarif, SV-Werte, Kilometergeld,
Reise-Ländertabelle und Regelparameter werden über `EaYear::effective()` aus
`last_pinned_year` gelesen, und die UI weist mit beiden Jahreszahlen darauf hin
(siehe [05-ui.md](05-ui.md#regelbasis-und-jahres-hinweis-eue-002003)).

Die HTTP-Endpunkte akzeptieren ausschließlich Buchungsjahre ab 2026; 2024 und
2025 sind dort kein gültiger `year`-Wert (422). Die Regel-Lookups dahinter —
`YearTables`, `ReferenceTables`, `RuleValues` — bedienen 2024 und 2025 intern
weiter, weil die Vorjahresvergleiche EUE-056/057 und bestehende AfA-Pläne diese
Regelbasis brauchen. Diese interne Auflösung ist kein akzeptierter
Request-Parameter.

Der AfA-Jahreswechsel (`POST /ea/assets/carry-over`) ist **keine** Buchung: er
schreibt Jahreszeilen und akzeptiert deshalb sowohl die Regeljahre 2024/2025
(bestehende Pläne, Vorjahresvergleiche EUE-056/057) als auch jedes Buchungsjahr
ab 2026 — 2027 eingeschlossen. Die Jahreszeile entsteht zieljahresunabhängig
aus dem Plan (Planindex `Zieljahr − Kaufjahr`, degressiver Satz am Anlagegut);
eine private Gruppe erhält ihre Zieljahres-Zeile samt Beleg der Nutzungseinlage
(`EBG-<id>-<jahr>` historisch, `NE-<jahr>-<nnn>` für neue Zeilen). Jahre vor 2024 lehnt der Endpunkt mit 422 und der Meldung
aus `EaYear::assert()` ab (`year` ist Pflichtfeld).

## Journal und Monat

`GET /ea/month?year=2026&month=5`

```json
{
  "year": 2026,
  "month": 5,
  "lines": [
    {"type": "E|A|WEB|FR", "day": 5, "description": "…", "amount_cents": 12000,
     "business_amount_cents": 12000, "vat_kind": null, "receipt_no": null,
     "warnings": [], "hints": []}
  ],
  "totals": {"income_cents": 0, "expense_cents": 0, "journal_expense_cents": 0,
             "warehouse_cents": 0, "vat_cents": 0, "hours_minutes": 0},
  "checks": [{"code": "BE-ART", "ok": true, "message": "…", "hint": "…"}],
  "social_insurance": {"amounts_cents": {}, "rates_per_10000": {}},
  "income_tax": {"profit_cents": 0, "tax_cents": 0},
  "report": {"status": "open", "closed_at": null},
  "signature": {"status": "none", "provider": null, "is_test": false},
  "e1_by_code": {"E1A": {"9040": {"income_cents": 19900, "expense_cents": 0}}, "E1B": {}}
}
```

`e1_by_code` trägt je Gruppe und Kennzahl **beide** Seiten als ganze Cent:
`income_cents` und `expense_cents` werden aus der Buchungsrichtung gefüllt (nie
aus der Kennzahl geraten), beide Schlüssel sind immer vorhanden, `0` heißt
„auf dieser Seite nicht gebucht". Eine Korrekturbuchung behält ihr Vorzeichen
auf der gebuchten Seite (`9160` = −7000 → `expense_cents: -7000`), der Saldo
ist `income_cents + expense_cents` ([Issue #252](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/252)).
Die Jahres- und PDF-Verbraucher lesen daraus weiter einen Centbetrag
(`E1Statement::netOf()`), die gruppierten Netto-Werte `e1a`/`e1b` bleiben
unverändert.

`totals.expense_cents` ist die A-Summe **ohne** die AfA-/Anlagegut-Buchungen;
`totals.journal_expense_cents` ist der Journalbetrag **einschließlich** AfA und
die Quelle der KPI-Kachel „Ausgaben" sowie der Prüfung „Betriebsausgaben gegen
E1A" — beide müssen dieselbe Zahl zeigen ([Issue #253](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/253)).

Jede Zeile meldet fehlgeschlagene Prüfungen als deutsche `warnings`. Der
`RECEIPT`-Check gilt für **beide Richtungen**: eine Einnahme ohne `receipt_no`
— etwa Altdaten — erscheint damit in den Monats-Warnungen und blockiert den
Abschluss nach
[D-118](06-api-contracts.md#d-118-fehlgeschlagene-checks-blockieren-den-monatsabschluss)
mit 422 und deutschem `{message, error}`.

Portal #58 ergänzt zwei Hinweise zur realen SV-Buchung
(38,85 € im gepinnten Zahlungsplan, KZ 9225; Issue #110). `sv_reminder` und
`message` bleiben **nicht blockierend**; der `SV-9225`-Eintrag im
`checks`-Array unterliegt hingegen der Regel aus D-118 und blockiert den
Abschluss, solange die Quartalszahlung tatsächlich fehlt. `GET /ea/summary`
liefert zusätzlich `sv_reminder` mit `target_per_quarter_cents` (3885),
`quarters` (`quarter`, `booked_cents`, `done` und seit Issue #179
`status: "done"|"missing"` für Q1–Q4), `open_quarters` und
einem deutschen `message` (null, wenn der gedeckte Quartalswert erreicht ist).
`open_quarters` und `message` nennen ausschließlich **Q2** — der einzige im
gepinnten Sheet belegte Zahlungstermin; Q1/Q3/Q4 werden nicht gemahnt.
`prepared_booking` ist seit Issue #179 die Vorlage für den normalen
Ausgaben-Dialog: `{quarter, year, month, direction: "expense", kz, amount_cents,
business_share}`. `amount_cents` ist `max(0, Quartalssumme − bereits gebuchte
9225-Beträge im selben Quartal)`: die Quartalssumme stammt aus den Monatswerten
von `sv_monthly` (April–Juni) und ist damit jahresabhängig, der gepinnte
3885-ct-Wert bleibt ausschließlich die Erinnerungsschwelle. Bereits gebuchte
KZ-9225-Beträge desselben Quartals werden abgezogen (Issue #186), damit eine
Teilbuchung nicht denselben Betrag erneut anbietet; Buchungen anderer Quartale
zählen nicht. `prepared_booking` ist `null`, wenn keine SV-Berechnung vorliegt,
wenn das Quartal gedeckt ist oder wenn die Buchungen die Berechnung bereits
decken, der gepinnte 3885-ct-Plan aber noch unerfüllt ist — dann bleibt die
Zeile „fehlt" sichtbar, jedoch ohne Button, und es wird kein Betrag erfunden.
Der Entwurf schreibt nichts; gespeichert wird über `POST /ea/entries`.
Die Summe zählt
brand-scoped alle 9225-Buchungen der jeweiligen Quartalsmonate; mehrere
Buchungen addieren sich in ganzen Cent. Der Wert wird **nicht** aus
`svMonthly()` hergeleitet und verändert weder `booked_sv_cents` noch die
SV-Berechnung (EUE-109/115, D-79 bleiben unberührt). `GET /ea/month` enthält
**nur im Monat 6** einen Check mit `code: "SV-9225"` im bestehenden
`checks`-Array (`JournalRules::check`-Form mit ⚠/💡); Q1, Q3 und Q4 haben
keinen belegten Zahlungstermin und liefern deshalb keinen Check. Der Check ist
kein Sonderfall: seit
[D-118](06-api-contracts.md#d-118-fehlgeschlagene-checks-blockieren-den-monatsabschluss)
blockiert **jeder** Check mit `ok === false` den Monatsabschluss, auch
`SV-9225`; die frühere Aussage „Der Monatsabschluss bleibt uneingeschränkt
möglich" ist damit überholt.

`GET /ea/help-texts` und `GET /ea/help-texts?kz=9216` liefern die
Ausfüllhilfe je Kennzahl aus dem gepinnten Artefakt
`artifacts/verification/e1a-ausfuellhilfe.md`, Abschnitt 3. Jede Zeile hat
`kz`, `bezeichnung`, `hilfetext` und `portal_note` (`null` oder ein
Portalseitiger Hinweis). Die Spalte „Zelle" aus der Quelle wird nicht
ausgeliefert; die Texte sind reine Hilfe, keine zweite Regelquelle. Sie stammen
unverändert aus dem gepinnten Artefakt (Cleanroom-Parität); nur die
redaktionellen Korrekturen in `E1aHelpTexts::CORRECTIONS` ersetzen den
angezeigten Text bei Tippfehlern und unbrauchbaren Doppeltexten — das Artefakt
selbst bleibt unberührt (Issue #256: getrennte Texte für 9215/9217,
„Vermöglich" → „Verpachtung", Hilfetexte für 9134/9135). Für `kz=9225` ergänzt `portal_note` den Doppelzählungs-Hinweis
aus EUE-023/EUE-115. Ein ungültiges `kz` ist ein 422.

`GET /ea/reference` ergänzt `kz_catalogue` mit `expense_codes` (27 diverse
Kennzahlen), `income_codes` (5), `e1b_codes` (6, inklusive der geteilten 9135)
und `distinct_expense_count`. Die Vektoren stammen aus der gepinnten `DOMAIN.md`,
nicht aus der Ausfüllhilfe und nicht aus einer zweiten Liste im Code; die
Ausfüllhilfe hat einen anderen Scope (Einnahmen/Pauschalen ohne E1B).

`POST /ea/month/close` mit `{year, month, note?}` schließt den Monat
idempotent (200, auch beim zweiten Aufruf) und erzeugt einen Audit-Eintrag.
Der Abschluss hat serverseitige Vorbedingungen: **ohne die signierte Fassung des
Monats** antwortet der Endpunkt mit **422** und einem deutschen Feldfehler; vor
dem Upload des signierten PDFs ist `closed` nicht beanspruchbar. Ebenso
blockiert ein fehlgeschlagener Check (`ok === false`) den Abschluss
([D-118](06-api-contracts.md#d-118-fehlgeschlagene-checks-blockieren-den-monatsabschluss)).
Die idempotente 200 gilt nur, wenn die signierte Fassung vorliegt und kein Check
fehlschlägt; erst dann ist der Abschluss ein echter Schreibschutz
([D-124](06-api-contracts.md#d-124-echter-monatsabschluss-nach-dem-signierten-pdf)).
Die Antworten im Einzelnen: fehlt die signierte Fassung, antwortet der Endpunkt
mit `{message, error, blocked: "signed_pdf", year, month}`; schlägt ein Check
fehl, mit `{message, error, blocked: "checks", failed_checks: [{code, ok,
message, hint}], count, year, month}`. Nur `ok === false` blockiert —
Info-Checks mit `ok: true` (`CODE`, `RENTAL`, `VAT`) bleiben hinweisend. Die
Prüfungen stehen vor dem idempotenten Replay, damit ein Altbestand mit offenen
Checks nicht als abgeschlossen bestätigt wird. Als Nachweis der signierten
Fassung gilt die signierte Monatsbericht-PDF des Monats
(`Monatsbericht-<Jahr>-<MM>.pdf`) oder — für Altbestände ohne Umschreiben und
ohne Backfill — der frühere Name (`Berichtigung-monthly-<Jahr>-<MM>.pdf`),
jeweils mit gespeicherter signierter Fassung. Die eigene Berichtigung
(`Berichtigung-<Jahr>-<MM>.pdf`) ist kein Nachweis und sperrt den Monat nicht;
es gibt keinen zweiten Upload-Weg. `GET /ea/month` liefert dazu
`signature.signed_pdf` (bool) und `close: {allowed, blockers: [{code,
message}]}`; `allowed` ist false, solange die signierte Fassung fehlt, ein
Check `ok === false` meldet oder Belege fehlen, und `blockers` nennt je Grund
einen Code und den deutschen Satz. Fehlende Belege erscheinen als Blocker
`missing_receipts` mit derselben deutschen Meldung, mit der der
Abschluss-Endpunkt mit 422 ablehnt (D-105); bereits geschlossene Monate
bleiben wie im Schreibpfad idempotent abschließbar.

`GET /ea/entries` liefert zusätzlich je Buchung `checks: [{code, ok, message,
hint}]`, `external_id` und das serverseitig abgeleitete `correctable`. Letzteres
ist nur für eine übernommene Rechnung wahr (`direction: "income"` und
`external_id` mit Präfix `invoice:` oder — bei einer bezahlten
Rechnungsvorbereitung seit #384 — `invoice-preparation:<id>`); bearbeitet
werden können jedoch **alle** Buchungen in einem eigenen Dialog (#93). `category` wird nach D-107 aus
`kind_type` abgeleitet und gespeichert; ein abweichender Wert wird mit 422
abgewiesen. Nach
[D-119](06-api-contracts.md#d-119-kategorie-ist-pflicht-katalogauswahl-kind_type-bleibt-bindend)
ist `category` **Pflicht** und eine Katalogauswahl, kein Freitext; `kind_type`
bleibt die bindende Art. `description` ist seit D-104 Pflicht — fehlende Werte
erzeugen einen 422-Feldfehler, nicht nur einen Hinweis. `#80`: `day`
(1–31) und `receipt_no` (1–64 Zeichen, nicht leer) sind bei jeder Buchung und
auch beim CSV-Import **Pflicht**. Eine Zeile ohne diese Werte wird mit Grund
übersprungen, nicht still angelegt. **Ausnahme (#393-HIGH1, nur Update):** eine
gespeicherte Buchung ohne Nummer (`receipt_no = null`, vor der
Abschlussvorbereitung) darf im `PUT` leer/`null` bleiben; mit gespeicherter
Nummer bleibt sie Pflicht. Das Buchungsdatum (`year`/`month`/`day`) darf
nicht in der Zukunft liegen — heute ist erlaubt, ein unverändertes
Bestandsdatum bleibt im Update korrigierbar (#404). Zusätzlich muss
`year`/`month`/`day` ein **echter Kalendertag** sein: der 30. Februar wird
mit 422 auf `day` („Der Tag liegt nicht im gewählten Monat.") abgewiesen,
der 29. Februar im Schaltjahr bleibt zulässig (#455) — auch für jede
CSV-Zeile über dieselbe Validierung. Der Entity-Header einer
Buchung trägt den Tag, nicht den Monatsersten.

`POST /ea/entries` und `PUT /ea/entries/{id}` nehmen seit #172 zusätzlich das
**optionale** Freitextfeld `own_receipt_no` (max. 64 Zeichen) an;
`GET /ea/entries` liefert es je Buchung mit. Es ist die eigene Referenz des
Eigentümers, etwa die Nummer des Papierbelegs, und ersetzt die
Pflicht-Belegnummer `receipt_no` nicht: `receipt_no` bleibt die systemseitige
bzw. gebuchte Nummer und wird nie umgeschrieben. Leerraum und `''` werden als
`null` gespeichert, und ein `PUT` **ohne** das Feld lässt den gespeicherten Wert
unverändert — nur ein ausdrücklich gesendetes Feld schreibt oder leert ihn.
`own_receipt_no` ist nicht Teil der Import-Identität.

`POST /ea/entries/import` legt keine Zeile ein zweites Mal an. Die Identität
einer Zeile ist `(Brand, year, month, day, direction, kind_type,
business_share, amount_cents, receipt_no)`; die Belegnummer wird dafür
whitespace-normalisiert. Zwei echte Positionen desselben Belegs — anderer Tag,
andere Art oder anderer Betriebsanteil — bleiben damit zwei Buchungen. Nullable
Zusatzfelder (E1A-Kennzahl, USt-Art, Zahlart, Projekt/Kunde, Beschreibung,
Notiz) sind bewusst nicht Teil der Identität. Geprüft wird gegen die
vorhandenen Buchungen desselben Brands und gegen die früheren Zeilen derselben
Datei. Ein gültiges Duplikat wird übersprungen und je Zeile unter
`duplicate_rows: [{line, receipt_no, message}]` gemeldet; die Antwort enthält
weiterhin `created` und `errors` sowie `skipped` (ungültige Zeilen plus
Duplikate) und den Teilmengenzähler `duplicates`. Ungültige Zeilen bleiben
Zeilenfehler in `errors`.


### Verwaltbare Buchungsarten (#81)

`GET /ea/kinds` liefert `{expense: EaKind[], income: EaKind[]}`. Die Richtung
liegt im Listen-Schlüssel, nicht in einem Formular-Select (D-95). `PUT /ea/kinds`
(`super_admin`) speichert beide Listen als **vollständige, autoritative** Liste
des Brands: eine geänderte oder entfernte Art bleibt nicht als gepinnter
Default daneben stehen. Ein Brand ohne gespeicherte Liste liest die gepinnten
Default-Arten; sobald er speichert, gilt seine Liste (analog zur
Seeder-Autorität, `backend/AGENTS.md`). Pro Richtung darf eine `type` nur einmal
vorkommen (Vergleich `mb_strtolower(trim(...))`), sonst 422. `share_percent`
ist ein ganzzahliges Prozent in 5-%-Schritten (0–100). `default_life_years`
ist eine ganze Zahl von 2 bis 99 oder `null` und nur bei Ausgabenarten mit
AfA-Kennzahl (9130, 9134, 9135, 9500; `E1B `-Präfix wird vor der Prüfung
entfernt) zulässig; ein Wert bei einer anderen Art oder einer Einnahmeart wird
mit 422 abgelehnt (D-113). Bestehende Zeilen ohne das Feld lesen sich als
`null`. Der gepinnte Referenzkatalog bleibt unverändert; die
Referenzantwort `GET /ea/reference` verwendet dieselben verwalteten Listen.

Die Zusatz-Vorgaben `Kameras` und `Objektive` (#236, #288) tragen KZ `9130`,
`share_percent: null` und eine ausdrückliche Vorgabe-Nutzungsdauer von je 5
Jahren (`default_life_years`); sie stehen nicht im gepinnten Artefakt. Ein
Brand mit eigener gespeicherter Liste ersetzt die Vorgaben vollständig und
ergänzt die beiden Arten einmal in den Einstellungen.

Die drei Zusatzarten werden serverseitig gepinnt: `Sacheinlagen` und
`Nutzungseinlagen` tragen als Ausgaben die AfA-Kennzahl `9130`
(„Anlagegüter" im Kennzahlenkatalog) mit 60 % Betriebsanteil; `Leistungstausch` steht in
**beiden** Listen und trägt 9040. Bewegliche private Güter brauchen die
AfA-Kennzahl, die am selben Tag zuerst festgelegte 9040-Zuordnung der beiden
Einlage-Arten ist damit überholt (D-114). Ohne Zuordnung würden sie auf den
Ausgaben-Fallback `9230` und den pauschalen 100-%-Anteil zurückfallen.

`POST /ea/leistungstausch` nimmt
`{year, month, day, description, receipt_no, income: {type, amount_cents, business_share}, expense: {type, amount_cents, business_share}}`
und legt in **einer Transaktion** genau zwei Journalzeilen an: eine Einnahme
und eine Ausgabe mit identischem Jahr/Monat/Tag, Beschreibung und Belegnummer.
Die Beträge und Betriebsanteile der beiden Seiten sind unabhängig; der Client
schickt beide Werte. `type` muss in der jeweiligen verwalteten Liste liegen,
sonst 422 ohne Zeilen. Kennzahl und Kategorie kommen aus der Katalogzeile
(D-107); bei einem Betriebsanteil von 0 bleibt die Kennzahl leer
(EUE-033/EUE-048). Der Tag muss im gewählten Monat liegen. Der Monatsschutz
(D-97) gilt für beide Zeilen gemeinsam. Antwort 201 mit
`{income: EaEntry, expense: EaEntry}`.

`POST /ea/entries` und `PUT /ea/entries/{id}` leiten die Richtung aus der Art ab,
wenn die Art in genau einer der beiden verwalteten Listen vorkommt
(`EaKindService::directionFor()`): ein widersprüchlich gesendetes `direction`
wird mit 422 abgewiesen (Issue #81, fail-closed). Steht die Art in beiden Listen
(D-114: `Leistungstausch`), entscheidet das gesendete `direction` über die
aufgelöste Katalogzeile; ein nicht auflösbarer Freitext aus Altdaten oder
CSV-Import wird weiterhin mit 422 abgewiesen. `direction` bleibt deshalb
Pflichtfeld im Vertrag.

`amount_cents` ist eine **ganze Zahl mit Vorzeichen**: negative Werte sind
Korrekturbuchungen (z. B. `R-2026-005` −70,00 €, `A1-GUT` −5,00 €) und werden
unverändert gespeichert, einschließlich des anteiligen
`business_amount_cents` (kein Klemmen auf 0, keine Doppelnegation; Issue #105).
`category` ist kein Freitext mehr, sondern der aus `kind_type` abgeleitete
Namens-Snapshot (D-107); `description` ist ein Pflichttext bis 190 Zeichen
(D-104). Beide werden über `POST`/`PUT` übermittelt. Die Bearbeiten-Aktion
der Buchungsliste ist **nicht** an `correctable` gebunden — dieses Flag
bezeichnet weiterhin nur übernommene Rechnungen; jede Buchung lässt sich über
einen eigenen Dialog korrigieren (Issue #93).

Zusätzlich zu den gepinnten Default-Arten stehen `Reisen/Diäten` und
`Nächtigung` (KZ `9160`) als Defaults zur Verfügung; die Einlage-Arten sind
wie oben beschrieben auf `9130` (Sacheinlagen/Nutzungseinlagen) bzw. `9040`
(Leistungstausch) gemappt (D-114). `Kameras` und `Objektive` (#236, #288) kommen
mit KZ `9130`, ohne Betriebsanteil und mit je 5 Jahren
Vorgabe-Nutzungsdauer hinzu; `GET /ea/reference` liefert sie über dieselben
verwalteten Listen.
Eine gespeicherte Brand-Liste ersetzt die Defaults weiterhin vollständig
(Issue #109). Interne Ausgaben der Reisen erhalten `9160`, alle anderen `9230`. Der
SV-Hinweis ist auf Q2 mit 3885 ct gepinnt (Issue #110).

### Vorbereitete Rechnungen (#87, D-95)

`GET /ea/invoice-preparations?year?` liefert
`{preparations: EaInvoicePreparation[]}` mit `id`, `invoice_number`, `year`,
`month`, `day`, `amount_cents`, `document_id`, `paid_at`, `note`. `paid_at ===
null` bedeutet **unbezahlt**: die Rechnung ist in der Buchhaltung sichtbar,
aber noch nicht wirksam.

**`GET /ea/invoice-preparations/next-number?year=YYYY`** liefert
`{invoice_number: "R-2026-004"}`. Das Jahr wird wie bei den anderen
EA-Endpunkten über `yearRule()` geprüft (Buchungsjahre ab 2026; sonst 422). Die
Antwort ist eine **reine Leseoperation ohne Reservierung**: `peek()` schreibt
keine Zeile in `ea_number_sequences`, ein Abbruch des Dialogs verbraucht keine
Nummer. Der Startwert ist das Maximum der numerischen Suffixe aller
Bestandsnummern `R-<Jahr>-<Ziffern>` desselben Brands und Jahres (nur einmal,
solange die Sequenzzeile fehlt); nicht numerische Suffixe werden ignoriert.
Über 999 wächst die Nummer vierstellig (`R-2026-1000`), ohne den Kreis zu
wechseln. Derselbe nicht reservierende Vorschlag wird im manuellen
Rechnungsformular (`useInvoiceDraft.ts`) angezeigt: er ist ein Leseergebnis mit
deutschem Hinweis. Verbindlich vergibt die Nummer erst die
Abschlussvorbereitung (#384) — nicht das Anlegen und nicht die Vorschau.
Ein Abbruch des Formulars verbraucht keine Nummer.

`POST` legt eine vorbereitete Rechnung an (201). Seit #384/V104 ist
`invoice_number` **nullable** und wird beim Anlegen **nicht** vergeben: eine
mitgesendete Nummer wird verworfen und als `null` gespeichert (mehrere
NULL-Zeilen sind über den Unique-Index `(brand, invoice_number)` erlaubt);
die Nummer `R-<Jahr>-<NNN>` vergibt erst die Abschlussvorbereitung
(`POST /ea/closing-preparation`, s. u.). Bereits vorhandene Nummern bleiben
byte-identisch; die Vorschau (`next-number`) bleibt ein reines `peek()`
ohne Schreibzugriff und ohne Zählerverbrauch. Eine Nummer anderer Kreise
(z. B. `RE-`, `P-`) als Altbestand bleibt unverändert und beeinflusst den
`r`-Zähler über den Floor der Vorbereitung nicht über ihren numerischen
Suffix hinaus.

`PUT /ea/invoice-preparations/{id}/mark-paid` mit `{paid_date: "YYYY-MM-DD"}`
schaltet hart auf bezahlt und erzeugt genau **eine** Einnahme-Buchung mit
`external_id = invoice-preparation:<id>` (stabil, #384) und
`receipt_no = <Nummer>` (`null`, bis die Abschlussvorbereitung die Nummer
nachzieht; Altbuchungen mit `external_id = invoice:<Nummer>` bleiben
findbar). Ein zweiter
Aufruf ist ein No-Op (keine zweite Buchung). Die Nummer ist die des Belegs: nur
bei den Snapshot-Quellen (Checkout, Sammelrechnung, Vertrag) unterscheidet das
`P-`-Präfix Rechnung, Lieferschein (`L-`) und Angebot (`A-`); eine hier
vorbereitete Rechnung bucht unabhängig vom Präfix, damit die Zahlung nie
stillschweigend ungebucht bleibt. Ein `paid_date` in einem Regeljahr (vor 2026)
oder in der Zukunft (heute ist erlaubt, #404) wird mit 422 abgewiesen, statt
die Rechnung ohne Buchung auf „bezahlt" zu setzen. `DELETE /ea/invoice-preparations/{id}`
lehnt bezahlte Rechnungen mit 422 ab. Fremde IDs → 404. Beträge sind immer
ganze Cent.

### Rechnungskorrektur (#71/#88)

`POST /ea/entries/invoice-corrections` mit
`{invoice_number, refund_cents, reason, year, month, day}` dokumentiert eine
extern ausgeführte Teilrückzahlung als negative Einnahme (Erlösminderung,
`category: "Rechnungskorrektur"`, `business_amount_cents: -refund_cents`) der
automatisch übernommenen Rechnung. Antwort `201 {entry: {...}}` mit `id`,
`year`, `month`, `day`, `direction`, `amount_cents`, `business_amount_cents`,
`e1a_code`, `category`, `receipt_no`, `description`, `external_id`.

Unbekannte oder fremde Rechnung → 404 (`"Rechnung nicht gefunden."`),
ungültige Beträge/Daten oder eine die Rechnungssumme überschreitende Summe
der Teilrückzahlungen → 422. Die Ursprungsbuchung wird zweistufig gefunden:
zuerst über `external_id = invoice:<Nummer>`, sonst über
`receipt_no = <Nummer>` mit `external_id` im Präfix
`invoice-preparation:` (bezahlte Rechnungsvorbereitung, #384). `year`/`month`
bezeichnen den Rückzahlungszeitraum und dürfen vom Rechnungsdatum abweichen.
Das Rückzahlungsdatum (`year`/`month`/`day`) darf nicht in der Zukunft
liegen — heute ist erlaubt; Zukunftsdaten werden mit 422 auf `day`
abgewiesen (Owner-Entscheidung zu #454: API an UI angeglichen, wie die
Buchungspfade). Zusätzlich muss es ein echter Kalendertag sein — der
30. Februar wird ebenfalls mit 422 auf `day` abgewiesen (#455).
Ein abgeschlossener oder signierter Zielmonat wird **nicht** mit 422
abgewiesen: nach der Buchung wird er automatisch dirty markiert (D-136; die
Route ist vom zentralen Guard ausgenommen und markiert selbst). Die externe
ID `invoice-correction:<invoice_number>:<refund_cents>:<year>-<month>-<day>`
macht den Aufruf idempotent: ein Replay liefert 201 mit derselben Buchung,
ohne zweite Zeile und ohne zweiten Audit-Eintrag, auch nach Monatsabschluss.
Es wird keine Erstattung ausgelöst; die USt-Korrektur ist nicht Teil des
Endpunkts. Siehe
[`08-invoice-takeover.md`](08-invoice-takeover.md#korrekturen-einer-übernommenen-buchung-portal-71).

## Belege, Stunden, Wareneingang, Signaturen

- `GET/POST /ea/documents` — Upload als `multipart/form-data` mit `file`,
  `year`, `month`, `receipt_no` und optional `asset_id` (die ID eines Guts
  desselben Brands). **Beide Zuordnungsfelder sind Pflicht**
  ([D-106](06-api-contracts.md#d-106-kein-beleg-upload-ohne-monat-und-belegnummer));
  fehlt eines, antwortet die API mit 422 und deutschem `{message, error}`. Die
  UI prüft interaktiv vor dem Absenden. Es gibt keinen zuordnungsfreien
  „Inbox"-Beleg. **Ausnahme für asset-gebundene Belege** (Owner-Entscheidung
  2026-12-10): Mit `asset_id` bleibt `month` Pflicht, `receipt_no` wird
  optional und ohne Wert nummerlos als `null` gespeichert — die Systemnummer
  folgt erst der `ANG`-Nummer des Guts in der Abschlussvorbereitung des
  Buchungsjahrs; eine mitgeschickte `receipt_no` bleibt unverändert. Ein
  unbekanntes oder fremdes `asset_id` antwortet mit deutscher 422
  (`{message, error, errors}`), nie mit 404 und ohne Belegzeile oder Pivot.
  Ein asset-gebundener Upload an ein ausgeschiedenes Gut (`disposed_on` gesetzt
  oder `status = disposed`) antwortet mit 422 `{message, error}` und
  „Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen." — ohne
  Beleg, Pivot oder Datei (#442); ohne `asset_id` bleibt der Upload unverändert.
  Antwort `{document: {...}}` ohne Storage-Pfad; mit `asset_id` kommen
  additiv `attached: true` und `already_linked: bool` hinzu (sonst abwesend).
  Jeder Upload
  legt ein eigenes Dokument an: der SHA-256 wird gespeichert, aber nicht
  ausgewertet, es gibt keinen 409 und keine Wiederverwendung
  ([D-123](04-data-model.md#d-123-keine-sha-basierte-unterdrückung-wiederholter-beleg-uploads));
  der Speicherpfad trägt die Dokument-ID. Die Datei liegt
  im privaten Disk. Seit #183 trägt jedes Dokument
   `ocr`: die gespeicherte Analyse (siehe unten) oder `null`, solange keine lief.
  `POST /ea/documents` und `POST /ea/documents/ocr` behalten beide ihren
  API-Vertrag, validieren und speichern aber über denselben internen Pfad
  (`EaDocumentController::persistDocument`). MCP und Intake-Takeover dürfen
  diesen serverseitigen Validierungs- und Speicherpfad nicht umgehen.
- `GET /ea/documents/{id}/download` — authentifizierter Download,
  fremde ID → 404. `DELETE /ea/documents/{id}` löscht Metadatum, Datei und
  schreibt einen Audit-Eintrag — aber nur nach der Client-Bestätigung und nur,
  wenn der Beleg keine signierte Fassung trägt: ein Beleg mit signierter
  Fassung (`status: signed` oder vorhandenem `signed_storage_path`) wird mit
  422 und deutschem `{error, action}` abgewiesen, weil er der Nachweis des
  Monats ist. Ein Beleg zu einer Buchung in einem abgeschlossenen oder
  signierten Monat ist dagegen löschbar (gleiche `receipt_no`, gleiches
  `year`/`month`): das Löschen ist erlaubt, und der zentrale Guard markiert
  den Buchungsmonat danach automatisch dirty (D-136). `linked_entry_ids`
  nutzt dieselbe brand-scoped Belegnummern-Zuordnung; fremde IDs bleiben
  404. Mit dem Beleg wird auch seine gespeicherte OCR-Analyse gelöscht
  (`cascadeOnDelete`).
  Zusätzlich liefert die Liste `linked_own_receipt_nos: string[]` — die
  eigenen Nummern (#172) der verknüpften Buchungen, dedupliziert und ohne
  leere Werte; das ist eine Lese-Projektion, die Belegliste schreibt sie
  nicht.
- `POST /ea/documents/ocr` — Beleg anlegen **und** im selben Request prüfen
  (#183). Dieselben Pflichtfelder wie `POST /ea/documents` — einschließlich
  der `asset_id`-Ausnahme (nummerloser, ans Gut gebundener Beleg); einen
  SHA-Abgleich
  gibt es nicht ([D-123](04-data-model.md#d-123-keine-sha-basierte-unterdrückung-wiederholter-beleg-uploads)),
  jeder Upload legt ein eigenes Dokument mit eigenem Speicherpfad an.
  Zusätzlich optional `expected_amount_cents` (Cent), `expected_date`
  (`Y-m-d`) und `draft_kind` als reine **Vergleichsgrößen**. Antwort `201`
  `{document, ocr}` (mit `asset_id` additiv `attached`/`already_linked`).
  Ein OCR-Problem ist **kein** Upload-Fehler: der Beleg
  bleibt gespeichert und `ocr.status` ist `unsupported` mit typisiertem
  `reason_code` und deutschem `reason`. Nichts wird gebucht.
- `POST /ea/documents/{id}/ocr` — erneute Analyse desselben Belegs (#183,
  früher D-82-Hinweise). **Idempotent:** sie schreibt dieselbe Analysezeile fort
  (kein zweiter Beleg, keine zweite Zeile) und antwortet `{document, ocr}`.
  Fehlen Erwartungswerte im Request, gelten die zuletzt gespeicherten, damit
  eine Wiederholung den Vergleich fortsetzt. Fremde IDs → 404; ein nicht
  entschlüsselbarer Beleg → 422 (`"Der Beleg kann nicht gelesen werden."`).

  **Analyseform** (`ocr`): `status` ∈ `ok|deviation|unclear|unsupported`,
  `reason_code` (`raster|too_large|environment|no_text|mime`, sonst `null`),
  `reason` (deutsche Begründung oder `null`), `text`, `external_receipt_no`
  (**nur** die im Beleg gedruckte Nummer — nie unsere `receipt_no`; sie ist ein
  Hinweis und keine Zuordnung), `date`, `amount_cents`,
  `expected_amount_cents`, `expected_date`, `candidates`
  (`[{start, end, cents, role, matches_draft}]` mit **UTF-8-Byte-Offsets** in
  `text`) und `checked_at`. Die **Liste** (`GET /ea/documents`) lässt `text`
  weg, weil sie nur Badge und Kennzahlen rendert (#187); Upload- und
  Wiederholungsantwort enthalten ihn unverändert. Die Liste liefert additiv
  `berichtigung_readiness: [{month, signed_pdf, has_changes, allowed}]` je
  Monat des angefragten Jahres (#451) — dieselben Voraussetzungen wie die
  beiden 422-Bedingungen der Berichtigung; die UI sperrt den Knopf mit
  sichtbarem Grund, der Endpunkt bleibt Autorität.

  **Vergleich (#180).** Gibt es genau einen gelabelten Gesamtbetrag
  (`Summe|Gesamt|Endbetrag|Zahlbetrag|Total|Amount due|abgebucht|Abbuchung`),
  wird genau dieser mit `expected_amount_cents` verglichen. Fehlt er und stehen
  genau zwei Positionen bereit, werden `a+b`, `a-b`, `b-a` und `|a|-|b|`
  geprüft; bestätigt ist der Beleg nur, wenn genau **ein** Ergebnis passt.
  Mehrere Gesamtbeträge, mehrere passende Rechenwege, mehr als zwei Positionen
  ohne Gesamtbetrag oder gar kein Betrag ergeben `unclear` mit deutschem
  `reason` — dann bleiben die Kandidaten sichtbar und nichts wird übernommen.
  `deviation` trägt die beiden Werte über `amount_cents` und
  `expected_amount_cents`; weicht nur das Datum ab (beide Seiten vorhanden),
  nennt `reason` das ausdrücklich. `ok` heißt: Betrag gleich, Datum
  unauffällig. Die Rollen kommen aus dem Label derselben Zeile (bzw. der
  vorigen, wenn die Zeile nur die Zahl trägt): `total`, `tax` (`USt`/`MwSt`),
  `net` (`Netto`), sonst `position`. „Gutschrift", „Credit Note", „Korrektur",
  „Rabatt" oder ein Vorzeichen machen den Betrag negativ. Ein negatives
  Ergebnis bestätigt keinen positiven Entwurf.

  **Belegnummer (#180).** Unsere `receipt_no` ist die einzige
  Zuordnungsnummer; sie wird nie aus dem Text abgeleitet und nie mit ihm
  abgeglichen. `external_receipt_no` ist ausschließlich ein Hinweis, darf
  fehlen und mehrfach vorkommen (z. B. Korrektur mit gleicher Rechnungsnummer);
  Duplikatprüfungen bleiben bei unserer Nummer (#174).

  **Verarbeitung.** Ist `text` bereits im PDF vorhanden, wird zuerst
  `pdftotext -layout -f 1 -l 1` verwendet (kein Bild, kaum Speicher). Erst bei
  leerem Ergebnis wird die **erste Seite** mit poppler (`pdftoppm`, begrenzte
  lange Kante) gerastert und an Tesseract-deu gegeben, damit Belegnummer und
  Betrag nicht aus verschiedenen Seiten stammen. Tesseract-deu nutzt das im
  Deployment-Image gepinnte `tessdata_best`-Modell; kleine Raster werden vorher
  per GD begrenzt vorverarbeitet (siehe [D-82](../infrastructure/01-deployment.md#d-82-tesseract-deu-is-approved-for-the-deployment-image)).
  Ein anderer Dateityp ergibt `unsupported`/`mime`. D-82 steuert die
  Deployment-Abhängigkeiten.
- `POST /ea/interne-ausgaben` — interne Ausgabe (`year`, `month`, `day`,
  `description`, `amount_cents`, `business_share?`, …; `day` darf kein
  Zukunftsdatum sein, #404). Er erzeugt die Ausgabe **und** persistiert die
  generierte interne Ausgabe als verschlüsseltes `EaDocument`
  (`application/pdf`, privater Disk, `sha256`). **Nummernlos erzeugt
  (#384):** Buchung und Dokument entstehen mit `receipt_no: null`, das PDF
  ohne Nummer unter `ea/<brand>/eigenbeleg/ia-<entryId>.pdf`; die Nummer
  `IA-<Jahr>-<NNN>` aus dem eigenen Kreis `ia` (eine Serie je Brand und
  Jahr, race-sicher) vergibt erst die Abschlussvorbereitung
  (`POST /ea/closing-preparation`) und verschiebt die Datei dabei auf den
  nummerierten Pfad. Bis dahin fehlt der Buchung die Belegnummer, und die
  Vollständigkeit des Monats scheitert. Vergebene `EB-…`-Nummern aus dem
  historischen Kreis `eb` bleiben unverändert. Bestehende Nummern im
  Alformat `EB-<Jahr>-<Monat>-<Entry-ID>` bleiben unverändert und
  verbrauchen keinen Zähler. `own_receipt_no?` (#172) ist die optionale
  eigene Referenz und wird getrennt von dieser Systemnummer gespeichert.
  Antwort `{entry: {...}, document: {...}}` ohne Storage-Pfad. Scheitert
  die PDF- oder Chiffre-Persistenz, bleiben weder Buchung noch Beleg noch
  Audit-Eintrag zurück; auditiert wird nur der vollständig persistierte
  Zustand.
- `GET/POST/DELETE /ea/travel` — Reisezeilen (`year`, `month`, `receipt_no?`,
  Fahrzeug, Kilometer, Land, Tage, Mahlzeiten, `purpose`, `business_share`,
  `night_receipt_no?`). Ohne übermittelte (oder bei leerer) `receipt_no` vergibt
  der Server genau eine brand-weite eindeutige Nummer im A-Kreis nach D-122
  (`A-<YYYY>-<NNN>`, auch für 2026: die Owner-Ausnahme betrifft nur den nicht
  verbindlichen Vorschlag im Dialog). Sie wird als `receipt_no` und als
  `trip.receipt_no` der `POST`-Antwort zurückgegeben und von Buchung und
  interner Ausgabe übernommen; ein explizit übermittelter Wert bleibt unverändert
  (Doppelbeleg weiterhin 422). `POST` berechnet serverseitig in ganzen Cent und legt
  nach [D-126](05-ui.md#d-126-reisen-tab-erstellt-eigenbelege-und-buchungen)
  in derselben Transaktion die Ausgabenbuchung(en) mit KZ `9160` und den/die
  verschlüsselten Beleg(e) der internen Ausgaben an: ohne eigenen Beleg eine Zeile für die
  ganze Reise, mit `night_receipt_no` eine eigene Zeile und eine eigene interne Ausgabe
  für die Übernachtung. Die Belegnummer der Buchung entspricht der Reise
  (EUE-077), `external_id = travel:<id>` bzw. `travel:<id>:night` macht den
  Vorgang idempotent. `DELETE` entfernt Reise, Buchungen und interne Ausgaben; der
  Monats-Guard (D-97) gilt für alle Schreibwege. Antwort `{receipt_no, trip,
  entries, documents}` beim Anlegen, `{trips, total_cents, business_cents}`
  beim Lesen. #305: `POST` akzeptiert optional `document_id` einer bereits
  hochgeladenen Belegdatei; `PUT /ea/travel/{id}/document` setzt, ersetzt oder
  entfernt die Verknüpfung nur mit ausdrücklich im Body enthaltenem
  `document_id` (`null` entfernt). Serverseitig geprüft werden Brand, Existenz,
  Jahr und Monat, MIME-Typ (`pdf|png|jpeg`) und dass der Beleg nicht bereits an
  eine andere Reise desselben Brands gebunden ist. Der Monats-Guard (D-97) gilt
  auch für `PUT`: Zielmonat ist der der Reise, und Setzen, Ersetzen und Entfernen
  der Verknüpfung in einem abgeschlossenen oder signierten Monat sind eine
  deutsche 422. Antwort und Liste tragen `document_id`/`document_name`;
  `receipt_no` bleibt die eigene Referenz der Reise und wird nie aus einer
  OCR-Nummer vorbelegt.
  Die FR-Zeile bleibt sichtbar, zählt aber nicht doppelt.
  **SUPERSEDED durch Issue #285:** der folgende Absatz über BT/PT-Zeiten und
  den Prozent-Input beschreibt den früheren Vertrag. `business_share` wird
  nicht mehr als Berechnungsgrundlage verwendet, sondern vom Server aus
  `business_cents / total_cents` als ganze Prozentzahl abgeleitet (0 bei
  Gesamtbetrag 0). BT/PT-Minuten dürfen keine Beträge mehr beeinflussen.
  EUE-072/071: mit `business_time_minutes` und `private_time_minutes` (ganze
  Minuten, paarweise erforderlich, zusammen > 0) leitet der Server den
  Betriebsanteil aus BT/PT ab und rundet ihn kaufmännisch in 5-%-Schritten;
  ohne Zeiten gilt das übermittelte `business_share`. Der Anteil wirkt auf
  Fahrt-, Tages- und Nächtigungsgeld. `outbound_return: true` oder eine
  `travel_minutes`-Zeile mit `ledger_minutes` und `chained_leg`, die die
  Zeit-/Entfernungsgrenze erfüllt, streicht das Tagesgeld (Hin-/Rückfahrt);
  die Nächtigung bleibt. `calc` und `POST` antworten mit `business_share`,
  `outbound_return` und `status`; `POST` speichert den abgeleiteten Anteil.
  Reisezeiten sind ganze Minuten (0 … 1.000.000); BT/PT-Zeiten treten paarweise
  auf. Gebrochene, negative oder zu große Werte liefern 422 mit dem
  Laravel-Feldfehler unter `errors`, wie jedes andere validierte Pflichtfeld
  (etwa `business_share`). Nur wenn beide BT/PT-Zeiten zusammen 0 ergeben und
  das Verhältnis damit nicht bestimmbar ist, trägt die 422 den deutschen
  Fachhinweis `{message, error}`. Die Pauschaltabellen bleiben unverändert.
  EUE-081: `actual_drive_cents` und `actual_night_cents` sind optionale ganze
  Cent (0 … 1.000.000.000) und brand-scoped gespeichert. Ist-Werte ersetzen
  genau die zugehörige Pauschale (Ist-Nächtigung nach EUE-069 statt
  Nächtigungspauschale), ohne Tagesgeld oder Pauschalregeln zu ändern; die
  wirksamen Beträge stehen in `kilometre_cents`/`night_cents`, `total_cents`
  und `business_cents`. Eine eigene Übernachtungsbuchung trägt den Ist-Wert.
  Gebrochene, negative oder zu große Werte werden mit deutschem
  `{message, error}` als 422 abgelehnt.
  **Issue #285 (gültiger Vertrag):** `nights` (0 … `days`, Default bei
  Bestandsaufrufen `days`), `business_days` (0 … `days`) und `business_nights`
  (0 … `nights`) ersetzen den Prozent-Input. `calc` und `POST` antworten mit
  denselben Werten, `day_plan` und `night_plan` (je Zeile Nutzung, Cent,
  deutscher Grund; Nächte zusätzlich `actual_cents`) sowie
  `night_business_cents`. Tagesgeld zählt nur Geschäftstage (5-Tage-Kappe),
  Nächtigung nur Geschäftsnächte (15-Nächte-Kappe abzüglich bereits gespeicherter
  Geschäftsnächte desselben Brands/Jahres/Monats, sortiert nach `id`, eigene
  Reise ausgenommen). `month = null` zählt in kein Monatsbudget. Private
  Einheiten erzeugen 0 und verbrauchen kein Kontingent. `actual_night_cents`
  darf alternativ eine Liste mit einem ganzzahligen Cent-Wert je Nacht sein
  (`null` = Pauschale); ein Sammelbetrag bleibt als Kurzform zulässig. Die
  Antwort `business_cents` ist summiert aus Fahrt + Geschäftstage +
  Geschäftsnächte; `business_share` ist nur ein abgeleitetes
  Kompatibilitätsfeld. Verletzungen der Grenzen (`nights > days`,
  `business_days > days`, `business_nights > nights`, zu viele oder gebrochene
  Ist-Cent je Nacht) liefern 422 mit deutschem `{message, error}`.
  Bestandsreisen ohne `day_plan` werden als Aggregatzeile ausgeliefert; kein
  Backfill.
- `GET/POST /ea/hours` — POST-Body `{date, time, minutes, project?,
  description?}`, `minutes > 0`; `year` und `month` leitet der Server aus `date`
  ab. `date` darf nicht in der Zukunft liegen (heute ist erlaubt, #404;
  sonst 422 mit deutscher Meldung). `GET` filtert weiterhin über `?year=&month=`, Antwort `{hours: [...],
  total_minutes: n}`.
  [D-116](04-data-model.md#d-116-stunden-tragen-datum-und-uhrzeit) löst den
  Tag durch **Datum und Uhrzeit** ab; Monat und Sortierung werden aus dem
  Zeitstempel abgeleitet, die Antwort behält `total_minutes`. Altdaten mit Tag
  *N* werden per Migration auf den *N.* des Monats abgebildet.
- `GET/POST /ea/warehouse` — `{year, month, day?, description, amount_cents,
  receipt_no?, expense_kind}`, Antwort `{entries: [...], total_cents: n}`;
  ein mitgegebenes Buchungsdatum darf nicht in der Zukunft liegen (#404).
  `expense_kind` ist nach
  [D-121](06-api-contracts.md#d-121-jede-wareneingangszeile-braucht-eine-ausgaben-art)
  für **jede** Zeile Pflicht (422 mit deutschem Feldfehler).
- Die Anträge-Endpunkte (`GET/POST/PATCH /ea/applications`) sind entfernt;
  die Tabelle `ea_applications` bleibt ohne UI-/API-Zugriff bestehen
  (eingefrorener Bestand, keine Migration in dieser Änderung).
- `GET/POST /ea/signatures` — `{year, month, ea_document_id?, provider,
  status?, note?}`, Antwort `{signature: {...}, is_test: bool}`. Provider mit
  `test` im Namen ist als Testprovider gekennzeichnet. Die UI erfasst eine
  bereits erfolgte externe Signatur mit `status: "signed"`; dann setzt der
  Server `signed_at` (bei erneutem Signieren bleibt der erste Zeitpunkt
  erhalten). Andere Statuswerte lassen `signed_at` leer. `#91`: ein Monat darf
  nur signiert werden, wenn **jede** Buchung einen Beleg hat (hochgeladenes
  `EaDocument` oder automatisch erzeugter Beleg, abgeglichen über
  `receipt_no` **und** `year`/`month`). Eine gleiche Belegnummer aus einem
  anderen Monat deckt die Buchung nicht. Andernfalls 422 mit
  `{message, error, missing_receipts, count}`.
  Systembuchungen sind durch ihre Quelle belegt und brauchen keinen eigenen
  Beleg: AfA-Buchungen (`kind_type = "AfA"`, Belegnummer `AV-<id>-<Jahr>`) und
  Gruppenentnahmen (`GR-<group id>`) stehen deshalb nicht in der Lückenliste.
  Ein bereits vollständiger Monat bleibt idempotent signierbar.
- `POST /ea/signatures/sign-all` — Sammelaktion ([D-102](06-api-contracts.md#d-102-alle-offenen-monate-bis-zum-aktuellen-monat-signieren)):
  `{year?, provider, status?, note?, ea_document_id?}`. Default-Jahr ist
  `currentOrLast()`; der Monatsbereich reicht von 1 bis `min(12, aktueller
  Monat)`, bei einem vergangenen Jahr bis 12. Für jeden Monat ohne vorhandene
  Signatur gilt dieselbe Vollständigkeitsprüfung wie bei `POST /signatures`.
  Antwort `{created: [{year, month}], skipped: [{year, month, reason,
  missing_receipts?, count?}], count}` — `count` und `missing_receipts` stehen
  nur bei `reason: missing_receipts`. Die UI mappt die englischen Reason-Codes
  (`missing_receipts`, `pending_afa`, `already_signed`) auf deutsche Sätze; nur
  ein unbekannter Code wird mit seinem Code als Fallback gezeigt.
  Unvollständige Monate werden mit
  `reason: missing_receipts` übersprungen, nicht als Fehler; bereits vorhandene
  Signaturen bleiben unangetastet. Pro neu erstellter Signatur entsteht ein
  `signed`-Audit-Eintrag. Der Aufruf ist idempotent (zweiter Aufruf: `count: 0`)
  und wird vom Monats-Guard nicht blockiert — die Signatur ist der Nachweis.
- `GET /ea/signatures/sign-all?year=` — **Vorschau ohne Schreibzugriff**
  ([Issue #251](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/251)).
  Dieselbe Auswahlfunktion wie die Sammelaktion, Antwort `{year, months:
  [{month, action: "create"|"skip", reason, missing_receipts?, count?}],
  count}`. `count` ist die Zahl der Monate, die der Lauf signieren würde. Der
  Bestätigungsdialog nennt damit die betroffenen Monate und ihren Status vor
  dem Klick; es entstehen weder Signaturzeilen noch Audit-Einträge.
- `GET /ea/documents/{id}/preview` — inline-Vorschau eines Beleg-PDFs bzw.
  Belegbildes (Issue #104). Wie der Download brand-scoped; fremde IDs → 404.
  Die UI zeigt die Vorschau in der Read-Only-Detailansicht des Belegs der Nutzungseinlage und
  in der Belegzeile, ohne die Datei zu speichern.
- `POST /ea/documents/corrections` — unsigniertes PDF mit Inhaltsmarker
  (`{kind, year, month?}`). `kind` ∈
  `monthly|interne_ausgabe|assets|annual|berichtigung`; `month` ist Pflicht für
  `monthly`/`interne_ausgabe`/`berichtigung` und entfällt für `assets` und `annual`.
  Die Dateinamen sind `Monatsbericht-<Jahr>-<MM>.pdf` (`monthly`),
  `Jahresbericht-<Jahr>.pdf` (`annual`), `Anlagenverzeichnis-<Jahr>.pdf`
  (`assets`), `Eigenbeleg-<Jahr>-<MM>.pdf` (`interne_ausgabe`; historischer Dateiname) und
  `Berichtigung-<Jahr>-<MM>.pdf` (`berichtigung`). `annual`
  (Jahresbericht, #205) speichert das Dokument mit `month = null`, auch wenn
  ein Monat mitgeschickt wird. Der Inhalt ist das ganze Jahr, aggregiert aus
  denselben zwölf Monats-Statements wie der Monatsbericht (Summen,
  Monatsübersicht, Buchungszeilen, E1- und USt-Kennzahlen) — keine zweite
  Rechenquelle. Für `annual` gibt es **kein** Vollständigkeits-Gate: der
  Jahresbericht ist kein Monatsabschluss, D-105/D-124 bleiben unberührt; das
  `monthly`-Gate bleibt unverändert. Der `%EURDOC:`-Marker trägt Brand, `kind`,
  Jahr, Monat (`null` bei `annual`) und den SHA-256 der Bytes vor dem Marker;
  die dreistufige Upload-Prüfung ist unverändert (auch für `berichtigung`). Die
  extern signierte Fassung wird über `GET /ea/documents/{id}/signed/download`
  ausgeliefert.

  **Superseded für `kind = "monthly"` (#311):** die UI prüfte vor diesem POST
  die bereits geladene Jahresliste (`GET /ea/documents?year=`) auf ein
  unsigniertes Dokument mit demselben monatsbezogenen Dateinamen und
  verwendete es wieder; der Upload lief über `POST /ea/documents/{id}/signed`
  mit Byte-Präfix und `%EURDOC:`-Marker. Für den Monatsbericht ist dieser Weg
  ersetzt durch `POST /ea/documents/monthly-signed` (siehe unten): der Download
  kommt aus dem nebenwirkungsfreien `GET /ea/pdf/month`, es gibt keinen Marker
  und keine Wiederverwendung. Für alle anderen `kind`-Werte bleibt der
  beschriebene Marker-/Upload-Weg unverändert. Der UI-Einstieg für den
  Monatsbericht ist seit #316 ausschließlich der Knopf **„Monat signieren"**
  in der Monatsübersicht; der Download ist dessen erste Dialogaktion, nicht
  mehr ein gesonderter Top-Button „PDF herunterladen".

  `berichtigung` (#268) erzeugt ein PDF ausschließlich aus den brand-scoped
  Audit-Zeilen mit `subject_type = ea_entry`, `action ∈ {created, updated,
  deleted}`, Payload `year`/`month` des Zielmonats und `created_at` nach
  `signed_at` der signierten Monatsbericht-PDF. Der Vergleich bleibt strikt;
  beide Zeiten werden mit Mikrosekunden gespeichert, damit auch eine Buchung in
  derselben Sekunde nach der Signatur erfasst wird. Jede Zeile nennt Zeitpunkt,
  deutsche Aktion, `payload.receipt_no`, Richtung, Betrag (ganze Cent →
  deutscher Euro-Text), Betriebsanteil und — falls vorhanden — Beschreibung;
  eine Einleitung nennt das Datum der signierten Fassung, ein Schlusshinweis
  die Änderungen nach der Signatur. Zwei 422-Bedingungen: ohne signierte
  Monatsbericht-PDF (nennt Signatur und Bericht) und ohne Änderungen seit der
  Signatur („Seit der Signatur … keine Änderungen"). Ein vorhandenes
  Berichtigungs-PDF entsteht nie leer. Die Signierung der Berichtigung nutzt
  denselben Marker-/Upload-Weg, ändert aber `signature.signed_pdf` und die
  Sperre des Monats nicht — nur die Monatsbericht-PDF ist der Nachweis (D-124).
- `POST /ea/month/close` ist idempotent und auditiert einen Abschluss nur einmal;
  bei unvollständiger Beleglage liefert er **vor** dem Statuswechsel 422 mit
  `{message, error, missing_receipts, count}`
  ([D-105](06-api-contracts.md#d-105-monatsabschluss-mit-unvollständiger-beleglage-blockieren)).
  Zusätzlich blockiert **jeder** fehlgeschlagene Check (`ok === false`) den
  Abschluss
  ([D-118](06-api-contracts.md#d-118-fehlgeschlagene-checks-blockieren-den-monatsabschluss)),
  und ohne die signierte Fassung des Monats antwortet der Endpunkt mit 422;
  der echte Schreibschutz tritt erst mit dieser Vorbedingung ein
  ([D-124](06-api-contracts.md#d-124-echter-monatsabschluss-nach-dem-signierten-pdf)).
  Die Felder der 422-Antworten stehen in der Beschreibung der Monatsansicht
  (`blocked: "signed_pdf"` bzw. `blocked: "checks"`, `failed_checks`,
  `signature.signed_pdf`, `close: {allowed, blockers}`).
  Ein explizites `POST /ea/month/reopen` gibt es nicht mehr; eine steuerlich
  relevante Änderung macht den Monat automatisch dirty und auditiert
  `month_dirtied` mit Ursache und betroffenen (Jahr, Monat)-Paaren
  ([D-136](04-data-model.md#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis)).
  Der Schreib-Guard löst die Monate weiterhin zentral auf, lehnt aber nicht
  mehr ab, sondern markiert nach erfolgreichem Schreibvorgang. Ausscheiden und
  Rücknahme lösen den Stichtagsmonat auf (Body-`disposed_on` bzw. der vor dem
  Request gespeicherte Stammwert); ein Replay ohne Änderung markiert nichts.
  Die Rücknahme ist nur in einem offenen Stichtagsmonat möglich, dort gibt es
  keinen Abschluss zu verwerfen. `GET /ea/month`
  liefert zusätzlich `report.dirty` und `signature.required`
  (`initial` ohne gespeicherte signierte Fassung, `correction` bei dirty Monat
  mit historischer Fassung). Ein veralteter Nachweis blockiert den Abschluss;
  der Upload der signierten Berichtigung schließt den Monat atomar und setzt
  eine neue Nachweisgrenze.
- Legacy-Monatsanlage (`POST /ea/months`, `POST /ea/months/year` und die
  älteren Aliasse `POST /ea/month/create`, `POST /ea/month/create-year`) —
  legt eine Monatszeile bzw. alle zwölf Monate eines Jahrs idempotent an
  (`EaMonthController::store()`/`createYear()`). Diese Routen sind
  **undokumentiert by design**: kein eigener Vertrag in diesem Dokument,
  die EA-UI nutzt sie nicht (die MCP-Toolregistry referenziert die beiden
  Aliasse); der Abschluss läuft über `POST /ea/month/close` und den
  signierten Nachweis.
- **E2E-Test-Endpunkte, nur `local`/`testing`** (nie in Produktion
  registriert; dieselbe Grenze wie `/test/ea/sign-document`):
  `POST /api/test/ea/reset-month` mit `{year, month}` und
  `POST /api/test/ea/reset-year` mit `{year}` löschen für die **aktuelle
  Marke** die Buchungen (auch soft-deleted), Belege inklusive gespeicherter
  Dateien/OCR-Analysen, die Monatszeile(n), die Signatur des Zeitraums sowie
  die Abschluss-Eingaben Wareneingänge, Reisen, Stunden und
  Rechnungsvorbereitungen (die Vorbereitung ist monatsgenau, wenn `month`
  gesetzt ist, sonst jahresweit) — idempotent (zweiter Aufruf: 200 mit
  Null-Zählern); die DB-Zeilen werden transaktional gelöscht, die
  gespeicherten Dateien danach (bei einem Storage-Fehler können verwaiste
  Dateien zurückbleiben, deren Zeilen schon weg sind). Jede
  Anlagen-Jahreszeile, deren gebuchte Buchung dabei gelöscht wird, bleibt
  bestehen und wird entkoppelt und auf den ungebuchten Ausgangszustand
  zurückgesetzt (`ea_entry_id = null`, `status = planned`, `booked_at = null`),
  damit die Jahresansicht das Jahr nicht weiter als gebucht sieht.
  Nachbarmonate und andere Marken bleiben unberührt. Die Antwort ist deutsch
  (`message`,
  `deleted.{entries,documents,monthly_reports,signatures,warehouse_entries,travel_trips,hours,invoice_preparations}`).
  Zweck: E2E-Wiederholbarkeit ohne `migrate:fresh`
  (`frontend/tests/e2e/helpers/EaMonthResetHelper.ts`).
- `POST /ea/closing-preparation` (#384) — expliziter, idempotenter
  Schreibschritt **vor** jedem Monats-, Jahres- und Anlagen-PDF sowie im
  Signaturdialog beim Download und vor der Signaturerfassung; die
  GET-PDF-Endpunkte bleiben ohne Schreibzugriff. Request
  `{year: int (Pflicht, Buchungsjahr), month?: int 1–12}`. Ohne `month`
  laufen alle Serien jahresweit (`ang` inkl. Nachholung von Kaufjahren vor
  dem Vorbereitungsjahr, `ne`, `ne_group`, `nea`, `r`, `ia` und `wechsel`
  für das ganze Jahr sowie die betriebliche AfA-Buchung am 31.12.); mit
  `month` werden `ia`/`wechsel` auf diesen Monat begrenzt — sie laufen in
  **jedem** Modus —, die übrigen Serien bleiben jahresweit, und die AfA
  läuft nur ohne `month` oder mit `month = 12`. Antwort
  `200 {prepared: {ang, ne, ne_group, ia, wechsel, nea, r, afa, ne_sammel,
  afa_sammel}, year, month}` — jeder Zähler ist die Anzahl der **in diesem
  Lauf neu vergebenen** Nummern (zweiter Aufruf: überall 0); Ausnahmen:
  `afa` zählt die neu erzeugten AfA-Buchungen, keine Nummern; `ne_sammel`/
  `afa_sammel` (#466) zählen die in diesem Lauf erstmals erzeugten
  Sammelbelege (`NES-…`/`AFS-…`, je 0 oder 1) — sie entstehen nur ohne
  `month` oder mit `month = 12`, nach der `ne`-Vergabe und der AfA-Buchung,
  nur bei qualifizierenden Zeilen/Buchungen. Solange der Dezember offen ist,
  aktualisiert ein späterer Lauf einen veralteten Sammelbeleg in-place unter
  gleicher Nummer (keine neue Nummer, Zähler 0, Regenerierung auditiert);
  nach der Dezember-Sperre ist er unveränderlich (Vertrag:
  `08-belegnummern-im-abschluss.md` §8). Nur leere
  Nummernfelder werden gefüllt; vorhandene Nummern bleiben byte-identisch
  und verbrauchen keinen Zähler (`peek()`/`raiseTo()` bleiben
  Floor/Vorschau). Fehler: 422 bei fehlendem/nicht buchbarem Jahr oder
  ungültigem Monat; **409** mit deutscher `{error}`-Meldung, wenn der
  Zielmonat abgeschlossen/signiert ist **und** ein Allokator des
  Aufrufumfangs noch Arbeit hätte — ohne anstehende Arbeit antwortet
  derselbe gesperrte Monat mit 200 und Null-Zählern, damit
  Jahres-/Anlagen-PDFs nach der Signatur ladbar bleiben. Ist der Dezember
  gesperrt, der Zielmonat aber offen (`month ≠ 12`), werden die
  dezembernahen Serien (`ne`, `ne_group`, `nea`) übersprungen statt in
  Dezember-Zeilen zu schreiben; `nea` vergibt dann nur die Vorbereitung der
  Berichtigungs-PDF (`EaClosingPreparationService::prepareForCorrection()`,
  serverseitig aus `POST /ea/documents/corrections`). In keinem Modus
  schreibt die Vorbereitung in einen gesperrten Monat: `ia`/`wechsel`-
  Kandidaten gesperrter Monate werden übersprungen, und die
  `receipt_no`-Backfills der `ang`/`r`-Serien auf Buchungen gesperrter
  Monate bleiben aus (revisitable, sobald der Monat offen ist); die
  Nummern an den Stammzeilen (`invoice_no`/`invoice_number`) werden
  trotzdem vergeben. Ausnahme: der Nachzug auf asset-gebundene Belege des
  Vorbereitungsjahrs füllt nur deren `receipt_no` und schreibt keine
  Buchung in einen gesperrten Monat.
- `GET /ea/pdf/month?year=&month=` — Monatsbericht als PDF, ausgeliefert als
  `attachment`. `#91`: dieselbe
  jahr-/monatsbezogene Beleg-Vollständigkeitsprüfung wie bei der Signatur;
  unvollständige Monate → 422 mit `missing_receipts` (alle Nummern) und
  `count`. `interne_ausgabe`, `assets` und `ausfuellhilfe` sind
  nicht betroffen und bleiben `inline`. Dieselbe Prüfung gilt für `POST /ea/documents/corrections`
  mit `kind = "monthly"`: ein unvollständiger Monat erzeugt kein (und damit
  kein später signierbares) Monats-PDF. **Validierungsfehler antworten immer
  mit `422 application/json`** (`{message, errors}`), unabhängig vom
  `Accept`-Header — nie mit einem 302 zum SPA ([Issue #272](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/272)).
  Der Client lehnt außerdem eine 2xx-Antwort ab, die kein PDF ist.
  Die Sammel-Exporte mit den Scopes `signed` und `all` stehen unter
  [Exportpakete](#exportpakete-317) (#317); sie ersetzen diesen Download
  nicht.
  UI-Einstieg (#316): die erste Aktion **„Aktuellen Monatsbericht
  herunterladen"** im Dialog „Monat signieren"; einen gesonderten Top-Button
  „PDF herunterladen" gibt es nicht mehr.
  Das PDF trägt je Buchungszeile die Belegnummer und ein Verzeichnis
  `Belegnummer | Dateiname` aller Monatsbelege mit Belegnummer (ohne deren
  Einzeldateien einzubetten), ergänzt um den Aufbewahrungshinweis (§ 11 Abs. 2
  UStG / § 132 BAO) ([Issue #269](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/269)).
  Für Buchungsjahre ohne eigene gepinnte Regelbasis (2027 und später) nennt
  das PDF sichtbar `Regelbasis: <Jahr>`; ein leeres PDF sagt zusätzlich
  `Keine Buchungen im Zeitraum.` ([Issue #273](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/273)).
- `GET /ea/pdf/assets?year=&scope=business|nutzungseinlage` — zwei getrennte
  Verzeichnisse als `inline`-PDF, je genau ein Tab-Link im Cockpit ([Issue #301](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/301)).
  `scope` ist **Pflicht**; ein fehlender oder unbekannter Wert antwortet mit
  deutscher 422 `application/json`, unabhängig vom `Accept`-Header (UI und
  Backend werden gemeinsam deployt, es gibt keinen stillen Default). Jedes Gut
  erscheint genau in dem Verzeichnis, das `EaAsset::resolvedScope()` ergibt:
  bei genau 50 % entscheidet der gespeicherte Scope (D-131), Altzeilen ohne
  Scope werden aus dem effektiven Anteil abgeleitet; die Marke bleibt über
  `forCurrentBrand()` isoliert und Gruppen sind nicht Teil des Verzeichnisses.
  Das betriebliche PDF behält Spalten und Summen unverändert
  (`Anlagenverzeichnis-<Jahr>.pdf`). Das Nutzungseinlagen-PDF
  (`Nutzungseinlagen-<Jahr>.pdf`) zeigt Anlagegut, Rechnungsnummer,
  Anschaffung, Kosten, Theoretische AfA, Nutzungsanteil, Belegnummer der
  Nutzungseinlage, Beleg-Betrag und Restbuchwert sowie Summen über Kosten,
  Theoretische AfA, Beleg-Betrag und Restbuchwert — ohne betriebliche AfA und
  ohne Privatanteil. Alle Beträge bleiben ganze Cent und werden erst im PDF in
  deutscher Euro-Schreibweise ausgegeben.
- `GET /ea/pdf/annual?year=` — Jahresübersicht als PDF (`attachment`), erzeugt
  aus demselben `EaYearStatementService` wie das Berichtigungs-PDF. Es entsteht
  **keine** Dokumentzeile und keine Signatur; der Download ist der reguläre,
  von der Berichtigung getrennte Weg ([Issue #270](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/270)).
- `GET /ea/pdf/nutzungseinlage_beleg?year=&month=&description=&amount_cents=`
  — PDF des Belegs der Nutzungseinlage (D-131, Art A) als `inline`-Vorschau.
  Seit der Namensbereinigung hat jede Belegart ihren eigenen Pfad: Art B bleibt
  unter `GET /ea/pdf/interne-ausgabe?...` (monatliche Interne Ausgabe)
  erreichbar. Beide rendern denselben Beleg; der Download-Name ist historisch
  `Eigenbeleg-<Jahr>-<MM>.pdf` (Bestandsschutz, kein Modifier). `year` ist ein
  Buchungsjahr ab 2026, `month` 1–12, `description` ein Text bis 255 Zeichen und
  `amount_cents` eine ganze Zahl ≥ 0; ungültige Werte antworten mit 422
  `application/json`, unabhängig vom `Accept`-Header (Issue #272).
- `POST /ea/documents/{id}/signed` — die signierte Fassung ist unveränderlich.
  Ist bereits eine Fassung vorhanden (`signed_at`, `signed_storage_path` oder
  `signed_sha256` gesetzt), antwortet der Endpunkt mit `409` und den deutschen
  Feldern `{error, action}`; die vorhandenen Bytes und die Prüfsumme bleiben
  unverändert. Eine zweite Signatur entsteht ausschließlich über
  `POST /ea/documents/corrections` mit eigener PDF und eigenem Signaturzustand
  ([D-124](06-api-contracts.md#d-124-echter-monatsabschluss-nach-dem-signierten-pdf), [Issue #280](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/280)).
  Jede Ablehnung trägt zusätzlich ein maschinenlesbares `reason`:
  `already_signed`, `invalid_file`, `marker_missing`, `marker_modified`,
  `marker_foreign`, `content_modified` oder `invalid_signature`; `error` und
  `action` sind je Fall konkrete deutsche Texte. Der Präfix-Vergleich
  klassifiziert den Markerfall aus den hochgeladenen Bytes, sodass „fehlt",
  „verändert" und „fremd" im Normalpfad unterscheidbar sind
  ([Issue #277](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/277)).
  Welche Bytes die Signatur deckt, bestimmt ausschließlich der von Signet
  gelesene `/ByteRange` der Signatur (`coversWholeDocument`, `byteRangeSound`,
  `coverageEnd`), kein Texttreffer in der Datei
  ([Issue #278](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/278)).

- `POST /ea/documents/monthly-signed` (#311) — eigenständiger Upload des extern
  signierten **Standard-Monatsberichts**. Multipart-Felder: `year` (buchbares
  Jahr), `month` (1–12), `file` (PDF, maximal 10 MiB). Der Client lädt die
  PDF vorher über `GET /ea/pdf/month?year=&month=`; es gibt keinen Marker und
  keinen vorher angelegten Dokumenteintrag. UI-Einstieg (#316): der Knopf
  **„Monat signieren"** in der Monatsübersicht; Dateiauswahl und Drop auf dem
  Dialog laufen durch denselben Pfad, und eine 422 mit `missing_receipts`
  nennt dort alle Belegnummern. Prüfreihenfolge: bereits signierter
  Monat → `409` mit `reason: already_signed`; unvollständige Beleglage →
  dieselbe deutsche 422 wie der PDF-Endpunkt mit `reason: missing_receipts`;
  ungültige Datei → `reason: invalid_file`; unlesbares PDF oder Textabweichung
  → `reason: stale_content` mit deutscher Meldung und dem Hinweis, den
  Monatsbericht neu zu erzeugen und zu signieren; ungültige CMS-Signatur →
  `reason: invalid_signature`. `error` und `action` sind je Fall deutsch.
  Für den verbindlichen Inhaltsvergleich müssen **beide** PDFs eine erfolgreiche,
  nichtleere `pdftotext -layout`-Extraktion liefern (poppler im Deployment-,
  CI- und E2E-Image vorhanden); ungültiges UTF-8, NUL und Unicode-Ersatzzeichen
  führen zur Ablehnung. Der reine-PHP-Fallback dient nur unverbindlichen
  Texthinweisen (Zeitraumerkennung), nie dem Monatsabschluss. Verglichen wird
  die normalisierte **Volltextgleichheit** mit
  dem jetzt aus `EaMonthlyReportService::statement()` gerenderten Bericht:
  jede Buchungszeile, jeder Betrag, jede Belegnummer und jede Kennzahl ist
  enthalten, ohne eine eigene Werteliste. Zwei Renderings desselben
  Statements mit demselben Renderer liefern identischen Text; CreationDate/ModDate
  bleiben außen vor. Ein Engine-Wechsel kann bei ansonsten unverändertem
  Inhalt die Textextraktionsreihenfolge, Worttrennung oder Glyphen verändern.
  Noch nicht hochgeladene alte Monats-PDFs, deren Text nicht mehr übereinstimmt,
  müssen dann aus der aktuellen Fassung neu erzeugt und neu signiert werden;
  bereits gespeicherte signierte Dokumente bleiben unverändert. Bei fehlendem
  poppler muss der Betreiber das Binary wiederherstellen, nicht den Vergleich
  auf unvollständigen Text umstellen.
  Eine Änderung an einer im Bericht dargestellten Buchung oder an einem
  dargestellten Beleg nach dem Download führt zur Ablehnung, auch wenn die
  CMS-Signatur gültig ist. Nicht im Bericht dargestellte Buchungsfelder
  (z. B. `note`, `payment_method`, `ea_project_id`, `external_id`) verändern
  den verglichenen Text nicht. Die Signatur wird
  über den `/ByteRange` der hochgeladenen Datei selbst geprüft, ohne gespeicherte
  Ursprungsbytes; es gibt keine Trust-, Ketten- oder Revocation-Prüfung und
  keine QES-Behauptung. Bei Erfolg entsteht genau eine brand-scoped
  `EaDocument`-Zeile mit `original_name = Monatsbericht-<Jahr>-<MM>.pdf`,
  `sha256`, `status = signed` und gefüllten `signed_*`-Feldern; die signierten
  Bytes liegen nur einmal im verschlüsselten Pfad, den auch
  `GET /ea/documents/{id}/signed/download` mit derselben Dokument-ID liest.
  Audit: `signed_uploaded`. Die Endpunkte `POST /ea/documents/{id}/signed`
  (andere Dokumentarten) und `GET /ea/documents/{id}/signed/download` bleiben
  unverändert.

### Exportpakete (#317)

`GET /api/management/ea/export/month?year=<J>&month=<M>&scope=signed|all`
und `GET /api/management/ea/export/year?year=<J>&scope=signed|all` liefern
authentifizierte, brand-scoped Downloads. Die benannten Routen
`api.management.ea.export.month` und `api.management.ea.export.year` liegen
in `backend/routes/api.php` in derselben Gruppe wie die übrige
Buchhaltungsverwaltung (`auth:api`, `management`, `ea_month_writable`). Der
Monats-Guard `EnsureEaMonthWritable` greift nur auf schreibende Methoden
(`POST`, `PUT`, `PATCH`, `DELETE`) zu: ein abgeschlossener oder signierter
Monat sperrt den Export nicht. `year` ist ein Buchungsjahr ab 2026
(`EaYear::assertBookable()`), `month` 1–12, `scope` Pflicht mit genau
`signed` oder `all`. Ohne gültige Anmeldung antwortet der Endpunkt 401;
fehlt oder ungültig ist einer der Parameter, liefert
`EaExportController::validated()` unabhängig vom `Accept`-Header eine
deutsche 422 `application/json` mit `{message, errors}` und einem
deutschen Feldfehler je Parameter (`scope` nennt `signed` und `all`).

`scope=signed` ist die entschlüsselte, gespeicherte signierte Fassung
**derselben Dokumentzeile** als `application/pdf` mit
`Content-Disposition: attachment` und dem Berichtsdateinamen
(`Monatsbericht-<J>-<MM>.pdf` bzw. `Jahresbericht-<J>.pdf`); die Bytes sind
identisch zu `GET /ea/documents/{id}/signed/download`. Für den Monat gilt
dieselbe Erkennung wie für die Monatssperre
(`EaMonthLockService::signedMonthlyPdf()`), für das Jahr die brand-scoped
`Jahresbericht-<J>.pdf`-Zeile ohne Monat (`month = null`, jüngste zuerst).
Allein `signed_storage_path` zählt: eine erfasste `ea_signatures`-Zeile,
ein unsigniertes Bericht-PDF oder eine signierte Fassung einer anderen
Dokumentart oder Marke ist keine Fassung. Es gibt **keinen Fallback auf
unsignierte Bytes** und keine Neuberechnung. Ohne gespeicherte signierte
Fassung antwortet der Endpunkt mit 409 und deutschem
`{message, error, reason: "missing_signed_pdf"}` — etwa „Für 11/2026 liegt
noch keine signierte PDF vor. Bitte zuerst den Monatsbericht signieren und
hochladen." Das ist der fachlich erwartete Zustand, bis der Bericht
signiert und hochgeladen ist.

`scope=all` liefert ein `application/zip` als attachment
(`EA-Monat-<J>-<MM>.zip` bzw. `EA-Jahr-<J>.zip`) mit dem Bericht und allen
brand-scoped Belegen des Zeitraums. Der Bericht ist die gespeicherte
signierte Fassung, wenn sie vorhanden ist, sonst frisch berechnet
(`EaPdfService::monthly()` mit `EaMonthlyReportService::statement()` bzw.
`EaPdfService::annual()` mit `EaYearStatementService::build()` — dieselben
Quellen wie `GET /ea/pdf/month` und `GET /ea/pdf/annual`). Bei unvollständiger Beleglage gilt unverändert
dieselbe deutsche 422 mit `missing_receipts` und `count` wie beim
Monats-PDF; es entsteht kein ZIP. Die Belege des Brands liegen — gefiltert
auf `year` und im Monatsfall auf `month` — unter
`Belege/<Belegnummer>-<Originalname>` (ohne Belegnummer:
`ohne-belegnummer`), mit bereinigten Pfadsegmenten, und, sofern vorhanden,
zusätzlich als signierte Variante `<Name>-signiert.pdf`. Belege aus einem
anderen Monat, Jahr oder Brand erscheinen nicht. Kollidierende Namen
erhalten ein fortlaufendes Suffix (`-2`, `-3`, …), damit kein Eintrag den
anderen überschreibt; gelesen wird über `BoundFileEncryption` mit der
Dokument-ID, ein Kontextbruch lässt die Datei aus dem Paket weg. Der Export
gibt die gespeicherten signierten Bytes wieder, ohne eine qualifizierte
elektronische Signatur (QES) oder eine geprüfte Trust-Chain zu behaupten.

### Dokumenten-Intake und Rechnungsübernahme (D-132)

Beide Endpunkte sind authentifiziert, brand-scoped und nehmen
`multipart/form-data` mit dem Pflichtfeld `file` entgegen (`pdf|png|jpeg`,
max. 10 MB); sie sind in `ProtectApiMutations` als Multipart-Pfade allowlisted
(`api/management/ea/documents/intake/*`). Ein anderer Dateityp ist eine
deutsche 422. Die Einstufung trifft ausschließlich der Server anhand der
Markerart, nie der Client.

`POST /api/management/ea/documents/intake/classify` ist strikt
**nebenwirkungsfrei**: kein Beleg, keine Buchung, keine OCR-Zeile, kein Zähler
und kein Audit-Eintrag; die OCR-Vorschläge werden nur im Speicher berechnet und
nicht persistiert. Antwort 200 mit `kind` ∈ `manual_invoice | signed_document |
signed_monthly | preview`:

- `manual_invoice` —
  `{kind, invoice_number, date, amount_cents, brand}` aus einem gültigen
  `%EAINVOICE:`-Marker (`EaInvoiceMarkerService`); `date` ist kanonisches
  `Y-m-d`, `amount_cents` eine ganze Cent-Zahl. Liegt `date` in der Zukunft,
  blockiert der Intake-Client die Übernahme vorab mit deutschem Hinweis,
  statt sie erst am Server scheitern zu lassen (#456); der
  Takeover-Endpunkt bleibt die Autorität und weist Zukunftsdaten weiterhin
  mit 422 ab.
- `signed_document` — `{kind, reason, fingerprint}` mit
  `{kind, year, month, sha256, pre_marker_sha256}` aus einem `%EURDOC:`-Marker;
  die Datei gehört in den Signaturpfad und wird nie gebucht.
- `signed_monthly` (#398) — `{kind, year, month, document_name,
  similar_documents}` für die signierte **Standard**-Monats-PDF ohne Marker:
  genau ein buchbarer `Zeitraum:`-Textzeitraum
  (`EaPdfTextService::monthlyReportPeriod()`), ein kanonischer Dateiname
  `Monatsbericht-<Jahr>-<MM>` muss – falls vorhanden – denselben Zeitraum
  nennen, die CMS-Signatur besteht `EaPdfSignatureService::verifyStandalone()`
  und der normalisierte Volltext gleicht dem aktuellen Monatsbericht der
  laufenden Marke. Der Client lädt die Datei dann ohne Vorschau über
  `POST /documents/monthly-signed` hoch (Dokument nur, nie eine Buchung;
  der Endpunkt prüft alles erneut). `similar_documents` trägt dieselbe
  brand-scoped #403-Berechnung wie die Vorschau (SHA-256, Dateiname/Größe,
  OCR-Betrag/Nummer/Datum und Texttoken aus der nur-lesenden Einsicht);
  verlangt ein Treffer eine Auswahl (`requires_choice: true`),
  interponiert der Client die Gegenüberstellung statt des Auto-Uploads —
  im Monatsmodus nur lesend, mit genau den Aktionen „Neue Datei trotzdem
  hochladen" und „Abbrechen" (kein Anlagegut-, Buchungs- oder Reise-Weg);
  schwache Treffer (`requires_choice: false`) blockieren den Auto-Upload
  nicht und werden als Hinweis in der Erfolgsmeldung genannt.
  Asset-gebundene Uploads lehnen `signed_monthly` mit 422
  (`reason_code: signed_monthly`) ab.
- `preview` — `{kind, filename, mime, size, booking_source: null}` und optional
  `suggestions`, `reason` und `reason_code`. `suggestions` trägt
  `is_suggestion: true` und ist ausschließlich ein Vorschlag, nie Buchungsquelle.
  Felder: `amount_cents`, `date`, `external_receipt_no` (die gedruckte
  Nummer — nie unsere `receipt_no`) und `supplier` (#391: konservativer
  Lieferanten-Hinweis aus dem Belegtext, `null`, wenn nichts Eindeutiges
  gelesen wurde; ausschließlich editierbare Vorlage für den Anlage-Dialog).
  Zusätzlich trägt jede Vorschau `similar_documents` (Issue #403, brand-scoped,
  nur lesend): vorhandene Belege derselben Marke mit den Signalen als Codes —
  `exact` (gleicher SHA-256), `very_likely` (gleiche Belegnummer + Betrag ±0 +
  Datum ±3 Tage), `similar` (normalisierte OCR-Token mit Jaccard-Anteil ≥ 0,9
  oder gleicher Dateiname + Größe) und `weak` (gleicher Betrag im Nachbarmonat,
  nur Hinweis, `requires_choice: false`). Je Treffer:
  `{id, original_name, year, month, receipt_no, size_bytes, sha256_match,
  text_score, amount_cents, similarity, reasons, requires_choice, month_locked,
  linked_entry_ids, linked_entries: [{id, year, month, amount_cents,
  receipt_no, category}]}`; Beträge bleiben ganze Cent, die Verknüpfung folgt
  der Belegnummer. Die Auswahl („bestehende verwenden" / „neue Datei behalten")
  trifft allein der Nutzer in der Vorschau — der Server führt nie still
  zusammen und verwirft nie still (D-123).

Ist ein `%EAINVOICE:`-Marker vorhanden, aber nicht übernehmbar, trägt die
Vorschau einen konkreten deutschen `reason` und ein `reason_code` aus
`EaInvoiceMarkerService::diagnose()`: `marker_missing` („Signatur fehlt …"),
`marker_modified` („Signatur verändert …"), `marker_foreign` („fremder Beleg …
— Angebot oder andere Marke") oder `payload_invalid` (ungültige Rechnungsdaten
im Marker; `A-`/`L-`-Nummern sind ausdrücklich keine Rechnungsnummern). Im
Vorschaufall ist `booking_source` immer `null`.

`POST /api/management/ea/documents/intake/manual-invoice` führt dieselbe
Klassifikation **serverseitig erneut** aus und vertraut keinem
Client-Ergebnis. Bei `kind !== manual_invoice`, ungültigem oder fremdem Marker,
`A-`/`L-`-Nummern oder ungültigen Rechnungsdaten antwortet der Endpunkt mit 422
und deutschem `error`. Ein abgeschlossener oder signierter Zielmonat ist
**kein** Ablehnungsgrund (D-136): eine neue Buchung wird angelegt und der
Monat danach automatisch dirty markiert; ein Replay schreibt weder einen
neuen Beleg noch eine Markierung. Erfolgsantwort 200:
`{status: "booked" | "replay", entry_id, document_id, invoice_number,
amount_cents, year, month, day}`. `status` ist `replay`, wenn die Buchung über
`(brand, external_id = invoice:<Nummer>)` bereits existiert; ein abweichender
Payload wird als `invoice_takeover_conflict` auditiert und mit deutscher 422
abgewiesen, ohne die bestehende Buchung zu überschreiben. Die Buchung entsteht
über `EaInvoiceTakeoverService` mit Quelle `SOURCE_MANUAL_INVOICE` und
`receipt_no = <Rechnungsnummer>`; Beträge bleiben ganze Cent. Siehe
[`08-invoice-takeover.md`](08-invoice-takeover.md#manuell-erzeugte-rechnungs-pdfs-mit-marker-d-132).

## Auswertungen und Steuer

`GET /ea/analytics?year=2026`

```json
{
  "by_customer": [{"name": "…", "revenue_cents": 0, "cost_cents": 0,
                   "margin_cents": 0}],
  "by_project": [{"name": "…", "revenue_cents": 0, "cost_cents": 0,
                  "margin_cents": 0}],
  "by_month": [{"month": 1, "income_cents": 0, "expense_cents": 0,
                "profit_cents": 0}]
}
```

`GET /ea/analytics/by-project?year=2026` (EUE-121) adds the project × month
cross-tab: one row per project with twelve month cells (`income_cents`,
`expense_cents`, `hours_minutes`, `result_cents`, `result_per_hour_cents`),
project and annual totals, `month_totals`, `undistributed_hours_minutes`,
`sv_excluded_cents` and `checks`/`match`. All money is whole cents, all time
whole minutes; `result_per_hour_cents` is integer cents **per minute** of
logged time (null without hours). Booked 9225 expenses are removed from
project expenses outside the UV-only mode and reported as `sv_excluded_cents`.
`prior_year_afa_cents` is deliberately a single top-level figure: assets have
no project relation in the portal (D-85), so it is never distributed across
projects. Hours without a project appear in the "Ohne Projekt" row and are
also reported as `undistributed_hours_minutes` so no time is dropped.

`GET /ea/analytics/by-income-type?year=2026` (EUE-119) liefert die
Einnahmen-Art × Monat-Matrix (`kind: "income"`) inkl. Summen und
`✓✓`-Abgleich gegen die gebuchten Betriebseinnahmen;
`GET /ea/analytics/by-expense-type?year=2026` (EUE-120) entsprechend die
Ausgaben-Art × Monat-Matrix (`kind: "expense"`) mit A/AV/WEB/FR-Herkunft und
eigener Reisezeile (BA-ART) aus den Reisedaten. Alle Beträge sind ganze Cent
aus dem betrieblichen Betrag.

`GET /ea/payment-reconciliation?year=2026` (EUE-122/#139/#141/#190) rechnet
je Zahlart × Monat: Startsaldo ± Brutto-Zuflüsse/-Abflüsse (+ optionale
Korrektur) = Endsaldo, mit zwei monatlichen SOLL-Werten (E/A) statt eines
kumulativen Werts; die Auswertung nutzt bewusst den Bruttobetrag (Geldfluss),
nicht den Betriebsanteil. `PUT /ea/settings/payment-opening-balances`
(`super_admin`, Gate `manage-catalog`) speichert die brand-scoped Startsaldi
je Zahlart als JSON-Map `{balances: {Zahlart: Cent|null}}`; `null` löscht
den Wert wirksam (in der Auswertung als 0 gelesen), eine unbekannte Zahlart
antwortet mit deutscher 422.

### Ausfüllhilfe-Werte für FinanzOnline (Portal #62/#63, D-91)

`GET /ea/ausfuellhilfe?year=2026` und `GET /ea/pdf/ausfuellhilfe?year=2026`
liefern die Werte der gepinnten ODS-Ausfüllhilfe in **ODS-Reihenfolge**, mit
deutschen Labels, ganzen Cent und `null` für „leer" (nie `0`). Die Abschnitte
sind `E1A`, `E1B`, `UST`, `UEBERSICHT`, `ABGLEICH`; jedes Feld trägt
`order`, `sheet`, `cell`, `kz`, `label_de`, `value_cents`, `value_text`,
`unit`, `source` und `deviations[]`. `E1A!C6` zeigt die gespeicherte
Branchenkennzahl (11–990, sonst `null`); `E1A!C40/D40` nutzen das gepinnte
25-€-Minimum (unter 25 €: `C40 = null`, `D40 = "Falscher Betrag"`). Der
ABGLEICH-Vergleich nutzt alle vier Quellen (A/AV/WEB/FR) als `sourceTotal`;
bei Konsistenz ist die Abweichung `value_cents = null` mit
`value_text = "Keine Abweichung"`. Das PDF ist eine interne Arbeitsunterlage
(`Ausfuellhilfe-<year>.pdf`), kein amtliches Formular.

Die E1A-Werte aggregiert `E1Statement::annual()` aus brand-scope Journalen mit
Quellenzuordnung: `9100` enthält WEB, `9130/9134/9135` das Anlagenverzeichnis,
`9160` die Reisen; `9040` und `9230` sind Restgrößen, E1B-Beiträge werden
ausgeschlossen. Im Abschnitt `E1B` trägt `C18` die Kennzahl `9414` (Wert
`9414.0`) und `E18` das Vermietungsergebnis mit derselben Kennzahl. Die
Zeilenbezeichnungen folgen den Belegzellen des Artefakts (`E7`
Mieteinnahmen, `E10` Gebäude-AfA, `E15` Sonstige Kosten, `E18`
Vermietungsergebnis); `E10`/`E11` weisen die Quelle `A+AV` aus, das Artefakt
nennt nur AV — die veröffentlichten Beträge bleiben unverändert. Die
UST-Kopfzeilen `C2`/`AB2` werden in der im Artefakt festgelegten
Großschreibung ausgeliefert. Die UST-Werte stammen aus
`VatReturnService::forYear()`, die SV aus `EaOverviewService::svMonthly()`. Es
werden **keine** neuen Regeln oder Artefakte eingeführt; abweichende
Konventionen erscheinen als Marker
(D-79 110,22 €, D-85 private Eigenbelege, D-86 Reise-Struktur, D-87 KZ 066
unentschieden, D-88 U23-Interpretation, D-89/D-90 Gruppen/Positionen).

Im Abschnitt `UST` folgen die Zelladressen dem Artefakt: KZ 000/016/057 →
`E5/E6/E7`, KZ 070/072/073/008/125 → `E10/E11/E12/E13/E14`, die Zahllast →
`E20`. Die Quartalsspalten `H/M/S/X` nutzen dieselben Zeilen. Der Endpunkt
`POST /ea/vat/calc` liefert im ersten Erklärungsblock weiterhin die übergebenen
Monatswerte; `year_totals` und der zweite Block kommen aus den gebuchten
Zeilen des Jahres via `VatReturnService::forYear()`. Die Cent-Rundung erfolgt
pro Monat und Steuerterm vor der Summation, nicht aus der Jahresbasis.

E39 (`ergonomisches_mobiliar_cents`), E40 (`arbeitsplatzpauschale_cents`) und
`9275` (`arbeitszimmer_cents`) sind optionale **Request**-Parameter
(`?e39_cents=…&e40_cents=…&arbeitszimmer_cents=…`), validiert und klassifiziert
mit den gepinnten EUE-101/102-Parametern, aber **nicht persistiert**. Ohne
Parameter bleibt der Wert `null` mit `source`-Hinweis „Eingabefeld, noch nicht
gespeichert". Die manuelle Eintragung in FinanzOnline bleibt ausdrücklich beim
Eigentümer; es gibt keinen elektronischen Übermittlungsweg.

### Anlagen (#34)

`GET /ea/assets?scope=nutzungseinlage` liefert nur Nutzungseinlagen. `GET /ea/assets/compare`
akzeptiert zusätzlich `business_share` (50–100 in 5-%-Schritten), `name` und
`degressive_rate` (Basispunkte, 100–3000 = 1–30 %; die UI führt den Satz als
Prozentfeld und sendet `prozent × 100`) und liefert
`first_year: {linear_cents, degressive_cents, linear_business_cents,
degressive_business_cents}` sowie `suggested_category` aus dem gepinnten
Katalog (keine hartcodierte Kategorie). Neue Anlagegüter übernehmen den
Kategorievorschlag, sofern nichts anderes angegeben wird.
`GET /ea/assets/{id}/plan` liefert `{asset}` mit den Jahreszeilen und den
Belegverknüpfungen des Stamms (brand-scoped; fremde ID → 404).
`POST /ea/assets/{id}/documents` mit `{document_id}` verknüpft ausschließlich
einen bereits hochgeladenen Beleg einmal am Stamm (201 bei neuer Pivot, 200 mit
`already_linked: true` bei Wiederholung; Audit `document_attached` nur
neu). Für ein ausgeschiedenes Gut (`disposed_on` gesetzt oder
`status = disposed`) antwortet auch das Anhängen mit 422 und
„Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen." (#442);
`DELETE /ea/assets/{id}/documents/{documentId}` löst die Verknüpfung
wieder (Audit `document_detached` nur bei tatsächlich gelöschter Pivot) und
bleibt für ausgeschiedene Güter erlaubt.
Für „Datei + neues Anlagegut" ist der kanonische Pfad der Dokument-Upload mit
`asset_id`; ein separater Upload gefolgt von `document_id`-Attach ist dafür
nicht erforderlich.

**Belegnummer und Lieferantennummer (#211, #384/V104).** `invoice_no` ist
**nullable**: ein neues Anlagegut entsteht ohne Nummer (`asset.invoice_no ===
null`); eine beim `POST /ea/assets` mitgelieferte Nummer wird verworfen.
Die interne, schreibgeschützte Belegnummer `ANG-<Kaufjahr>-<NNNN>` (vier
Stellen, Werte über 9999 wachsen über die Polsterbreite hinaus) vergibt erst
die Abschlussvorbereitung aus dem eigenen Kreis `ang` der Tabelle
`ea_number_sequences` — getrennt von `eb`, `r` und den `E`/`A`-Kreisen, je
Marke und Kaufjahr race-sicher, ohne Reservierung; sie nummeriert auch Güter
mit Kaufjahr vor dem Vorbereitungsjahr nach (Serie = Kaufjahr, Floor je
Kaufjahr). `supplier_invoice_no` (nullable, Freitext, maximal 64 Zeichen)
trägt die optionale Rechnungsnummer des Lieferanten und wird unverändert
zurückgegeben. Bereits vorhandene Nummern (Altbestand, auch vom Client
früher mitgelieferte) bleiben byte-identisch (kein Backfill, keine
Umschreibung); der Floor der Vorbereitung hebt den Zähler auf den höchsten
Bestand `ANG-<Jahr>-<Ziffern>` desselben Brands und Jahrs. `PUT /ea/assets/{id}` ignoriert ein mitgesendetes
`invoice_no` vollständig — ein Client kann die vergebene Nummer nicht ändern —
und akzeptiert `supplier_invoice_no` als optionales Feld. Der Beleg-Split
(`POST /ea/documents/{id}/positions`) legt die Teile über
`EaAssetCreationService::create()` ebenfalls ohne Nummer an; ihre `ANG-`
verleiht erst die Abschlussvorbereitung. Die Nummer des Quellbelegs wird als
`supplier_invoice_no` übernommen, sofern sie nicht selbst `ANG-` trägt.
`ANG-` ist für manuell getippte Belegnummern reserviert: `POST /ea/entries`
(Buchungsweg und CSV-Import, Feld `receipt_no`, ebenso `own_receipt_no`) und
`POST /ea/travel` (`receipt_no`, `night_receipt_no`) antworten mit **422** und
einem deutschen Hinweis auf das reservierte Präfix, wenn der Wert
(case-insensitive) damit beginnt. Die Präfixprüfung ergänzt die bisherige
EUE-077-Prüfung gegen doppelte Belegnummern; bestehende Buchungen mit `ANG-`
aus Altbeständen werden nicht umgeschrieben.

Bei `0 < business_share < 100` legt das Portal zusätzlich die **Entnahme** nach
EUE-055 automatisch an: eine Einnahme mit `kind_type = "Entnahme"`, `e1a_code =
"9040"` (die gepinnte Ausfüllhilfe beschreibt 9060 als Erlös eines *abgegangenen*
Anlageguts, hier liegt kein Abgang vor), `receipt_no = invoice_no` des
Anlageguts — bei neuen Gütern `null`, bis die Abschlussvorbereitung die
`ANG-`-Nummer nachzieht — und `amount_cents = cost_cents × (100 − business_share)` in ganzen
Cent. Sie ist über den stabilen, brand-scoped `external_id`
(`entnahme:<assetId>:<positionKey|->:<Kaufjahr>`, #384) idempotent; Altzeilen
ohne `external_id` werden weiter über `receipt_no = invoice_no` gefunden.
Die Entnahme entsteht nur in
einem buchbaren Jahr (`EaYear::accepts`, ab 2026): ein freies Kaufdatum davor
(privates Verzeichnis, #85) erzeugt keine Einnahme in einem Regeljahr. Das
Anlagegut liefert `entnahme: {done, entry_id, amount_cents}`; fehlende
Entnahmen erzeugen eine nicht blockierende Warnung `EUE-055`. Ein
Betriebsanteil von 0 % (reines Privatgut im eigenen Verzeichnis) hat nichts zu
entnehmen: dort entsteht keine Entnahme und deshalb auch keine
`EUE-055`-Warnung.

`POST /ea/assets` und `PUT /ea/assets/{id}` akzeptieren `scope`
(`nullable|in:business,nutzungseinlage`) nur bei genau 50 % effektivem
Betriebsanteil (D-131/#289). Bei jedem anderen Anteil leitet der Server den
Verzeichniswert aus dem Anteil ab (`< 50` → `nutzungseinlage`, `> 50` →
`business`) und lehnt einen widersprüchlichen clientseitigen Wert mit einer
deutschen 422 ab; eine Anlagegruppe hat keinen eigenen Scope und bleibt bei 50 %
eine Nutzungseinlage. Ohne `scope` bleibt 50 % eine Nutzungseinlage. Beim
Anlegen (`POST /ea/assets`, #443) gilt dieselbe Strenge: Ein explizit
mitgesendeter, vom abgeleiteten Wert abweichender `scope` wird mit
derselben deutschen 422 abgelehnt (z. B. Anteil 30 mit
`scope: business`); ein übereinstimmender Wert und das Fehlen von `scope`
bleiben akzeptiert, bei genau 50 % bleibt der mitgesendete Wert maßgeblich.
Der Bearbeiten-Pfad sendet bei 50 % den gespeicherten Scope, damit das Gut in seinem
Verzeichnis bleibt. Eine Anteilsänderung, die das Verzeichnis des gespeicherten
Guts wechseln würde, wird mit einer deutschen 422 abgewiesen, die den
Verzeichniswechsel-Beleg und die Begründung nennt. Altzeilen ohne Scope werden
einmal aus dem Anteil normalisiert (`EaAsset::resolvedScope()`); der
gespeicherte Scope entscheidet bei genau 50 % über Planart und Buchung: nur
`nutzungseinlage` folgt dem D-130-Verbrauchsplan, `business` dem betrieblichen
Festplan mit 1-ct-Erinnerungswert.

`PUT /ea/assets/{id}` korrigiert ein Anlagegut
(`EaCreateAssetPayload`; `business_share` in 5-%-Schritten). Bei gebuchten
Jahren sind nur zwei reine Änderungen zulässig: die reine
Anteilsänderung (D-136) und die reine Namensänderung (#438). Der Endpunkt
schreibt den offenen AfA-Plan neu und ersetzt die automatische Entnahme, statt
eine zweite anzulegen. Die Entnahme bleibt über ihren stabilen `external_id`
(#384, s. o.) idempotent und damit über Korrekturen stabil. Fehlerfälle: fremde
ID → 404; ein gebuchtes AfA-Jahr → 422 (außer bei einer reinen
Anteilsänderung (D-136) oder einer reinen Namensänderung (#438));
Rückwechsel von linear auf degressiv nach
vollzogenem Wechsel → 422; eine gesperrte Gruppe → 422 (außer bei einer
reinen Namensänderung, s. u.). Die reine
Namensänderung (#438) ändert nur `name` — Anteil, Gruppe, Scope, Kosten,
Nutzungsdauer, Kaufdatum, Art, Gebäudesatz, Methode, degressiver Satz und
alle übrigen Stammdaten bleiben gleich —, schreibt nur den Stamm (keine
Plan-Neuschreibung, keine Buchungserzeugung) und ist auch bei gebuchten
Jahren, bei ausgeschiedenen Gütern und bei Mitgliedern einer gebuchten
Gruppe zulässig, solange die Gruppenmitgliedschaft unverändert bleibt;
ein Austritt aus einer gebuchten Gruppe (Wechsel auf `null` oder in eine
andere Gruppe) ist dagegen auch allein — ohne weitere Änderung — mit 422
und der Gruppenmeldung abgelehnt, und der Wechsel in eine gebuchte
Zielgruppe bleibt über dieselbe Sperre abgelehnt. Jede Kombination mit
einer weiteren Änderung bleibt abgelehnt — beim
Mitglied einer gebuchten Gruppe mit der Gruppenmeldung (422), sonst mit
der Gebucht-Jahr-Meldung. Einen 422-Pfad über
einen abgeschlossenen oder signierten Entnahme-, Gruppen- oder
Kaufmonat gibt es nicht: die Änderung wird ausgeführt, und die betroffenen
Monate — vorhandene Entnahme, alte und neue Gruppenbuchung sowie der Monat
des übermittelten Kaufdatums — werden danach automatisch dirty markiert
(D-136; `PUT` ist vom zentralen Guard ausgenommen und markiert seine
fachlichen Monate selbst). Dasselbe gilt bereits für `POST /ea/assets`. Eine Änderung an einem Gruppenmitglied schreibt
die Gruppenentnahme neu und rechnet die **Belege der Nutzungseinlage** neu, wenn
Mitgliedschaft, Kosten, Anteil, Nutzungsdauer oder Kaufdatum des Mitglieds
geändert wurde; die Jahresbeträge hängen an Nutzungsdauer und Kaufdatum.
Die #379-Anteilssperre ist durch die Owner-Entscheidung vom 2026-12-11
superseded: Bei einem ausgeschiedenen, ungruppierten Anlagegut ist eine reine
Anteilsänderung bis einschließlich Ausscheidungsjahr erlaubt; ein gleichzeitiger
Namens- oder sonstiger Stammdatenwechsel bleibt mit 422 abgelehnt. Eine
reine Namensänderung ohne Anteilsänderung ist beim ausgeschiedenen Gut
dagegen zulässig (#438, s. o.) und berührt Plan und Buchungen nicht.
Dabei werden
nur bestehende ungebuchte Jahreszeilen bis zum Ausscheidungsjahr in-place
aufgeteilt. AfA-Gesamtbeträge, Ausscheidungsbuchungen und Folgejahreszeilen
bleiben unverändert; Folgejahreszeilen ohne ausgestellten NE-Beleg werden bei
der Ausscheidung entfernt.

`POST /ea/assets/share-simulation` ist die **read-only Vorschau** einer
Anteilsänderung je Anlagegut (Issue #113). Body:
`{year: int, changes: [{id: int, business_share: int}]}` (1–50 Einträge,
distinct IDs). `year` folgt derselben Buchungsjahr-Prüfung wie die Übersicht;
jedes Gut ist brand-scoped, ein fremdes oder unbekanntes Gut wird mit 422
abgelehnt, ohne Werte zu offenbaren. `business_share` gilt in 5-%-Schritten
und nur innerhalb des Verzeichnisses des Guts (privat 0–50 %, betrieblich
50–100 %; D-131/#289); ein Wechsel zwischen den Verzeichnissen bleibt dem
eigenen Wechselpfad `POST /ea/assets/{id}/switch-directory` vorbehalten. Die
Vorschau eines ausgeschiedenen Anlageguts ist bis einschließlich
Ausscheidungsjahr möglich und liest die vorhandene (gegebenenfalls gekürzte)
Jahreszeile; Folgejahre werden mit „Ein ausgeschiedenes Anlagegut kann nicht
geändert werden." abgelehnt. Gebuchte AfA-Jahre werden ebenfalls abgelehnt —
bei einer aktiven, ungruppierten Nutzungseinlage ist jedoch genau die
31.12.-Buchung des laufenden Buchungsjahrs aus #377 kein Ablehnungsgrund,
sonst wäre nach der ersten automatischen Buchung keine weitere Änderung
vorschaubar —,
Gruppenmitglieder (der Gruppenanteil gilt). Ein abgeschlossener oder
signierter Monat — Anschaffungsmonat (auch im privaten Verzeichnis und bei
Anteil 100 %), Monat einer automatischen Entnahme, Monat einer gebuchten
AfA-Zeile — ist seit D-136 **kein** Ablehnungsgrund: die Vorschau bleibt
lesend, und das Übernehmen markiert den betroffenen Monat automatisch
dirty statt ihn zu sperren. Jede Ablehnung nennt den Grund, den auch das
Speichern anwenden würde, statt eine Vorschau zu zeigen, die beim
Übernehmen nichts bewirkt oder fehlschlägt.
Fehlt die Jahreszeile des Guts im gewählten Jahr (z. B. weil die Nutzungsdauer
kürzer ist), lehnt der Endpunkt nicht ab: Er rechnet mit derselben Grundlage
wie `writePlan()` für den neuen Anteil — Opening aus den gespeicherten
Belegen früherer Jahre und Kappung der Schlusszeile (#378) — und markiert
die Zeile mit `missing_year: true` (#376); ergibt der Plan für das Jahr
keine Zeile, ist der Vorschauwert 0. Eine bereits gebuchte Nutzungseinlage
wird dabei nicht in die AfA-Vorschau einbezogen.
Für ungebuchte Jahre projiziert der Endpunkt den betrieblichen Betrag mit
derselben Rechnung wie `EaAssetCreationService::writePlan()`
(`depreciation_cents − Share::apply(depreciation_cents, 100 − business_share)`,
gerundet wird der Privatanteil) und die automatische Entnahme EUE-055
(`Share::apply(cost_cents, 100 − business_share)` im Kaufjahr, nur für ein
betriebliches Einzelgut mit Anteil unter 100 %; das private Verzeichnis bucht
keine Entnahme). Er liefert `current_afa_cents`, `simulated_afa_cents`,
`current_profit_cents`, `simulated_profit_cents`, `profit_delta_cents`,
`entnahme_delta_cents` sowie je Anlagegut `{id, current_business_share,
simulated_business_share, current_business_use_cents,
simulated_business_use_cents, afa_delta_cents, current_entnahme_cents,
simulated_entnahme_cents, entnahme_year, missing_year, nutzungseinlage_cents,
nutzungseinlage_previous_cents, nutzungseinlage_delta_cents, booking_month,
nutzungseinlage_beleg_no}`. Die Nutzungseinlage-Felder sind #372: der simulierte
Betrag der automatischen Nutzungseinlage (`nutzungseinlage_cents`, bei
betrieblichen Gütern 0), der bisherige Betrag (gespeicherter Belegbetrag
zuzüglich der vorzeichenbehafteten Deltas bereits ausgestellter
Änderungsbelege), die Vorzeichen-Differenz in Cent,
der Buchungsmonat (12) und eine vorhandene Belegnummer oder `null`. Sie stehen
**zusätzlich** zu den AfA-Werten und werden nicht in die AfA-Summe einbezogen.
`simulated_profit_cents` enthält den
Anteil der Entnahme, der im gewählten Jahr wirkt. Die Gewinnregel ist
`EaOverviewService::profitTotals()` — dieselbe wie `GET /ea/summary`, keine
zweite Formel. Der Endpunkt schreibt nichts: keine `ea_entries`, kein
Audit-Log, keine Änderung am Anlagegut. Gespeichert wird erst über
`PUT /ea/assets/{id}`.

`DELETE /ea/assets/{id}` entfernt Stamm, Jahreszeilen, Beleg-Pivots und die
automatisch erzeugte Entnahme; bei einem Gruppenmitglied wird die Gruppe neu
berechnet (die Gruppenentnahme sinkt oder verschwindet, wenn die Gruppe leer
wird). Ein gebuchtes AfA-Jahr oder eine gebuchte Jahreszeile (`ea_entry_id`)
→ 422. Einen 422-Pfad über den Entnahme-Monat gibt es nicht; die Entnahme
wird mitgelöscht, und der zentrale Guard markiert die betroffenen Monate
nach erfolgreichem Löschen dirty (D-136).

Der zentrale Monats-Guard (`EnsureEaMonthWritable`, [D-97](06-api-contracts.md#d-97-monat-abschließen-ist-ein-echter-schreibschutz))
löst auch für die Gruppen-Endpunkte (`POST /ea/asset-groups`,
Zuordnung/Mitgliedschaft, Gruppenanteil) die betroffenen Monate auf —
einschließlich der `GR-`-Entnahme und der Mitgliedsmonate — und markiert
sie nach einem erfolgreichen Schreibvorgang automatisch dirty (D-136),
statt eine Änderung in einem abgeschlossenen oder signierten Monat mit 422
und `{error, locked, year, month}` abzuweisen; einen solchen Antwortkörper
des Guards gibt es nicht. Die anderen Schreibpfade (Buchungen, interne
Ausgaben, Belege/Positionen, Stunden, Wareneingang, Reisen, Anlagen,
Rechnungsvorbereitung) laufen über denselben Guard; Rechnungskorrekturen
sind vom Guard ausgenommen und markieren ihren Zielmonat selbst (s. o.). Bewusst frei bleiben Monatsverwaltung,
Signatur-Erfassung inklusive Sammelaktion, Berichtigungs-PDFs, reine
Berechnungen und Einstellungen. Der CSV-Import ist vom Guard ausgenommen und
markiert die Monate der tatsächlich erstellten Zeilen selbst (#392-F5);
`POST /assets/carry-over` markiert den Dezember des Zieljahrs und die
Gruppenmonate (#392-F7). Nicht vollständig abgedeckt sind `POST /assets`
(Zielmonat in `purchase_date`) und Pfade ohne Monatsbezug; hier greifen die
jeweils bestehenden fachlichen Prüfungen.

Bei `scope = nutzungseinlage` erzeugt das Portal den Beleg der Nutzungseinlage **automatisch** mit dem
AfA-Plan (beim Anlegen und beim Jahreswechsel, `EaNutzungseinlageBelegService`);
die Jahreszeile trägt `nutzungseinlage_beleg_no` (V089), `theoretical_depreciation_cents`,
`usage_percent` (`100 - private_use_percent`), `nutzungseinlage_beleg_cents` und
`nutzungseinlage_beleg_created_at`. Der Beleg bleibt laut
[D-133](04-data-model.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)
zusätzlich bestehen; `POST /assets/{id}/book-depreciation` bucht seither auch
für Nutzungseinlagen genau eine `EaEntry` (`direction = expense`, `kind_type =
AfA`, `category = AfA`, `e1a_code = 9130`, `month = 12`, `day = 31`,
`business_share = 100`, `amount_cents = business_amount_cents =
nutzungseinlage_beleg_cents`, `receipt_no` = die Nummer des Belegs der
Nutzungseinlage (`nutzungseinlage_beleg_no`) — **vor** der
Abschlussvorbereitung `null`: die Buchung entsteht dann ohne Nummer, und
die Vorbereitung zieht die vergebene Nummer nach. Deutsche `note`). Die Antwort enthält `entry`, `already_booked`,
`nutzungseinlage_beleg` und `already_created`; ein vorhandener Beleg wird nicht
neu geschrieben, eine vorhandene Buchung nicht verdoppelt. Bei 0 Cent
betriebslichem Betrag antwortet der Endpunkt mit der deutschen 422 „Für dieses
Jahr ist keine betriebliche Abschreibung vorhanden." — ohne 0-€-Buchung.

**#377 — automatische Buchung bei Anteilsänderung.** Die UI ruft
`book-depreciation` für Nutzungseinlagen nicht mehr auf. `PUT /ea/assets/{id}`
löst im selben Write-Transaktionsschritt genau einmal
`EaNutzungseinlageBookingService::syncAfterShareChange($asset, $year)` aus,
wenn sich der effektive Anteil eines aktiven, ungruppierten Nutzungseinlage-Guts
geändert hat; ein Fehler beim Sync rollt die Anteilsänderung zurück. `markDirty()`
läuft erst nach dem Commit. Bevor der offene Plan neu geschrieben wird,
bewahrt der Controller Nummer, Erstellungszeitpunkt und dokumentierten
Ausgangsbetrag eines bereits ausgestellten Belegs auf den neu angelegten
Jahreszeilen auf — sonst würde die erste Anteilsänderung die Nummer
ersetzen und nach Abschluss den vollen Betrag statt eines Deltas buchen.
Der Service ist idempotent und liefert `{mode, beleg,
amendment_no, entry_delta_cents}` mit `mode = created|updated|amended|unchanged`.
Solange `EaMonthLockService::lockReason($year, 12)` leer ist, aktualisieren
sich Belegnummer und 31.12.-Buchung in-place (gleiche Nummer, gleiche
`ea_entry_id`). Nach Abschluss/Signatur des Dezembers bleibt der Ursprung
byte-identisch; jede weitere Anteilsänderung erzeugt aus dem eigenen,
race-sicheren Nummernkreis `nea` einen Änderungsbeleg `NEÄ-<Jahr>-<NNN>` und
eine Delta-Buchung (`expense` bei Erhöhung, `income` bei Verringerung,
`amount_cents = abs(delta)`). Der Replay-Schutz liegt im vorhandenen
`ea_entries.external_id`
(`nutzungseinlage-aenderung:<asset>:<year>:<from>:<to>:<count>`, wobei `<count>`
die Zahl der bereits ausgestellten Änderungsbelege des Gutjahres ist — ohne
diesen Zähler würde eine umgekehrte und erneut wiederholte Anteilsänderung
denselben Schlüssel treffen) und benötigt keine Migration. Der Änderungsbeleg liest Anteil, Ursprungsbetrag
und vorhandene Deltas nach `lockForUpdate()` aus der Datenbank neu, damit zwei
parallele, unterschiedliche Anteilsänderungen keinen veralteten Ausgangswert
verrechnen. Beträge bleiben ganze Cent, Meldungen deutsch.
Der Button in der UI entfällt; die Read-Only-Belegansicht bleibt erreichbar.

**#383 — genau 0 % erzeugt keinen Eigenbeleg.** Maßgeblich ist der effektive
Betriebsanteil des Guts bzw. der Gruppe, exakt 0 — kein Schwellenwert und kein
gerundeter Cent-Betrag. `EaNutzungseinlageBelegService::createForYear()` und
`EaNutzungseinlageBookingService::syncAfterShareChange()` liefern dann „nichts
zu tun": keine Nummer aus Kreis `ne`, kein
`nutzungseinlage_beleg_created_at`, keine `EaEntry`, kein `NEÄ` und kein Audit.
Der Wechsel von >0 % auf 0 % lässt historische Buchungen und bereits
ausgestellte Nummern unverändert; eine spätere Anhebung (etwa 0 % → 40 %)
erzeugt beim ersten Bedarf Beleg und Buchung — die Nummer vergibt erst die
Abschlussvorbereitung, bis dahin bleibt `receipt_no` der Buchung `null`. Auch eine private
Gruppe mit 0 % vergibt keine NE-Nummer; ihre Gruppenjahreszeile bleibt als
Planzeile erhalten. Offene Zeilen werden bei einer Anteilsänderung neu
geschrieben; eine Altnummer ohne `nutzungseinlage_beleg_created_at` wird dabei
nicht zurückgespielt. Das Entfernen der verbliebenen 0-%-Altnummern ist eine
gesonderte, bewusste Produktionsmaßnahme. Der UI-Speicherzustand wird aus
`ea_entry_id`/`booked_at` der Jahreszeile abgeleitet; die zugehörige
Affordanz ist in [05-ui.md](05-ui.md#status-beleg-und-anteil-speichern-383-385-owner-2026-12-10)
beschrieben.

`GET /ea/summary` ergänzt #372 ein gesondertes `nutzungseinlage_cents`: die
Summe der 31.12.-Buchungen mit einer Belegnummer aus `ea_asset_years` oder
`ea_asset_group_years` zuzüglich der vorzeichenbehafteten Deltas aller
Änderungsbelege (stabiler `external_id`-Präfix `nutzungseinlage-aenderung:`).
Eine Ursprungsbuchung **ohne** Nummer (vor der Abschlussvorbereitung) geht
in diese Summe nicht ein, weil sie über keine `nutzungseinlage_beleg_no`
gefunden wird; die Änderungsbeleg-Deltas zählen unabhängig von einer
Ursprungsnummer mit. Der Wert ist ganze Cent, keine AfA und keine zweite
Gewinnminderung; alle bestehenden Summen bleiben unverändert.

Ein **Gruppenmitglied** bucht über denselben Endpunkt die eine Buchung seiner
Gruppe und Jahr (`EaNutzungseinlageBookingService::bookGroup()`), verankert in
`ea_asset_group_years.ea_entry_id`/`booked_at` (V091); fehlt die Gruppenjahreszeile,
gibt es dieselbe 422. Ein gebuchtes Gruppenjahr macht die Gruppe unveränderlich
(`EaAssetGroupService::hasBookedYear()`).

Zusätzlich bucht der tägliche Befehl `ea:book-nutzungseinlagen` automatisch am
**31.12.** (`month = 12`, `day = 31`) für alle Marken: ohne `--year` das
abgelaufene Jahr und am 31.12. zusätzlich das laufende, mit `--year` genau das
angegebene Nachholjahr, mit `--dry-run` nur eine Kandidatenliste. Ein
abgeschlossener oder signierter Dezember (`EaMonthLockService::lockReason($year,
12)`) wird mit Grund übersprungen. Der Scheduler läuft täglich um 00:20 Uhr,
damit ein verpasster Silvester-Lauf am Folgetag nachgeholt wird; Buchungen sind
über die Jahreszeilen idempotent.

Die lineare Fortführung im privaten Verzeichnis ist nicht an die
`useful_life_years` gebunden: die Jahresrate bleibt
`Anschaffungswert / Nutzungsdauer` (im Anschaffungsjahr ab Juli halbiert), der
Beleg der Nutzungseinlage ist diese Rate mal Betriebsanteil, und die Zeilen laufen, bis die
kumulierten Belege der Nutzungseinlage den Anschaffungswert erreicht haben — dynamisch
`Nutzungsdauer / Betriebsanteil` Jahre (D-130; bei 50 % verdoppelt sich die
Nutzungsdauer). Die letzte Zeile kappt den Beleg auf den offenen Rest und
trägt die dazugehörige theoretische AfA; der Buchwert endet bei 0 Cent statt
beim EUE-050-Mindestwert von 1 Cent. Anlegen, Nutzungsdauer-Korrektur,
Jahreswechsel (`EaAssetCarryOver`, mit der Summe der vorhandenen Belege der Nutzungseinlage
als Opening) und Konvertierung nutzen denselben Plan; bereits vorhandene und
gebuchte Zeilen bleiben unverändert. Betriebliche Güter, Gebäude und Grund und
Boden behalten ihre festen Pläne. `EaAssetsPanel.tsx` zeigt die privaten Güter
in der eigenen Ansicht `Nutzungseinlagen`.

Für private Gruppen ist die theoretische AfA eines Jahres die Summe der
Mitgliederbeiträge `Kosten / Nutzungsdauer` (halbiert im jeweiligen
Anschaffungsjahr); der Beleg der Nutzungseinlage ist diese Summe mal Gruppenanteil, und der
Plan endet bei kumulierten Belegen der Nutzungseinlage gleich der Summe der Mitgliederkosten
mit Buchwert 0 Cent, sofern alle Mitglieder bewegliche Güter sind. Gebäude
laufen nach ihrem festen Satzplan und tragen nur in diesen Jahren bei; eine
Gruppe mit Gebäuden kann daher vor der Belegsumme enden und behält einen
positiven Buchwert. Vorhandene Gruppenjahreszeilen werden wegen der Kappung
nicht gelöscht. Die alte Fassung (Buchwert 1 Cent, Zeile nach Obergrenze
entfällt) ist durch D-130 ersetzt.

### Anlagegruppen (Portal #57, D-89)

`GET/POST /ea/asset-groups`, `PUT /ea/asset-groups/{id}`,
`POST /ea/asset-groups/{id}/assets` (`{asset_id}`),
`DELETE /ea/asset-groups/{id}/assets/{assetId}` und
`DELETE /ea/asset-groups/{id}` verwalten Abrechnungsgruppen. Eine Gruppe hat
`id`, `name`, `business_share`, `scope`, `asset_ids`, `assets` und `years`.
Der Gruppenanteil überschreibt den Anteil der Mitglieder; ein gruppiertes Gut
trägt `ea_asset_group_id` und wird nicht mehr einzeln abgerechnet. Belege
bleiben an den einzelnen Gütern. Eine Zuordnung mit gebuchtem Jahr wird mit
422 abgewiesen. Der Guard folgt `hasBookedYear()` (gebuchtes Mitgliedsjahr oder
gebuchtes Gruppenjahr mit `ea_entry_id`/`status`): Löschen, Entfernen und
Zuordnen werden bei einer gebuchten Gruppe mit derselben Meldung abgewiesen,
die reine Anteilsänderung bleibt zulässig (D-136). Die Zuordnung nimmt auch
bereits gruppierte Güter auf — die bisherige Gruppe wird aufgelöst und beide
Gruppen synchronisiert, sofern Quell- und Zielgruppe ungebucht sind
(Direktwechsel Gruppe zu Gruppe, #445); ein Gut mit gebuchtem Jahr oder eine
gebuchte Quell-/Zielgruppe wird mit 422 abgewiesen. Betriebliche Gruppen buchen **eine** Entnahme unter
`GR-<group id>`; private Gruppen erzeugen **einen** Beleg der Nutzungseinlage je Jahr
(`EBG-<group id>-<year>` historisch, `NE-<year>-<nnn>` für neue Zeilen). Alle Beträge sind ganze Cent.

### Beleg-Positionen (Portal #59/D-90, #397)

`GET/POST /ea/documents/{id}/positions`,
`DELETE /ea/documents/positions/{positionId}`,
`PUT /ea/documents/{id}/group` (`{group_id: number|null}`) und
`PUT /ea/documents/group` (s. u.) bilden die beiden Richtungen derselben
Verknüpfung. Eine Position ist eine angereicherte Zeile
der bestehenden Pivot `ea_asset_documents` mit `id`, `asset_id`,
`asset_name`, `asset_group_id`, `label`, `amount_cents` und `ordinal`. Der
Dokumenteintrag liefert zusätzlich `total_cents` (nullable),
`allocated_cents`, `remaining_cents` (nullable), `asset_ids` (alle
verknüpften Güter — dieselbe Datei an mehreren Gütern bleibt sichtbar,
D-123), `group_ids` und `suggested_group_name` (editierbarer Vorschlag aus
gedruckter Rechnungsnummer/Dateiname plus Zeitraum). Alle Beträge sind die
vom Beleg ausgewiesenen **Bruttobeträge** in ganzen Cent (Brutto-Grundregel
für die gesamte Eingaben-/Ausgabenrechnung, #397); ein Netto-Splitting gibt
es nicht.

Das Splitten legt je Position ohne `asset_id` ein eigenes Anlagegut mit
eigener AfA und eigener Entnahme/Beleg der Nutzungseinlage an, solange es nicht
gruppiert ist. Mit `asset_id` (bestehendes Gut desselben Brands) ist die
Position ein **Teilbetrag** auf den Stamm (D-85): Name, Anteil, Nutzungsdauer
und Methode entfallen, der manuell bestätigte Anschaffungswert und Plan des
Guts bleiben unverändert. Dasselbe Gut zweimal in einem Split → deutsche 422;
ein fremdes Gut → 404, ein unbekanntes → 422. Optional erzeugen
`group_name` + `group_business_share` (beide oder keines, sonst deutsche 422)
im **selben Schritt und derselben Transaktion** eine neue Gruppe für alle
Positionsgüter (atomar: schlägt die Gruppenbildung fehl — z. B. gebuchtes
Jahr —, hinterlässt der Split weder Güter noch Gruppe noch Pivot-Zeilen);
der Gruppenanteil gilt danach für alle Mitglieder (D-89), der Scope folgt
der 50-%-Grenze. Ein gesetzter Belegbetrag darf nicht überschritten werden
(sonst 422), ein Restbetrag bleibt erlaubt und wird als `remaining_cents`
ausgeliefert. Ein zweiter Split desselben Belegs
wird mit 422 abgewiesen. Zusätzlich verweigert `POST /ea/documents/{id}/positions`
mit 422 und deutscher Meldung, sobald eine Buchung desselben Brands über die
(gekürzte) Belegnummer des Belegs auf diesen verweist — dieselbe brand-scoped
Referenz, aus der `GET /ea/documents` `linked_entry_ids` ableitet; Belege ohne
Belegnummer bleiben teilbar ([Issue #261](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/261)).
Eine signierte Monatsbericht-PDF (`Monatsbericht-<Jahr>-<MM>` bzw. Altname
`Berichtigung-monthly-<Jahr>-<MM>` mit gespeicherter signierter Fassung)
wird mit deutscher 422 abgewiesen und nie zum Anlagegut (#397/#398).
Das Löschen einer Position entfernt nur die
Verknüpfung, nicht das Gut und seine Buchung. Die Gruppenzuordnung fasst alle
mit dem Beleg verknüpften Güter in einer bestehenden Gruppe zusammen (eine
Abrechnungseinheit je D-89) und stellt beim Lösen die Einzelabrechnung wieder
her. `PUT /ea/documents/group` mit `{document_ids: int[1..50] distinct,
group_id?: int|null}` **oder** `{group_name, group_business_share}` fasst
alle Güter aller Belege atomar in einer bestehenden bzw. neu angelegten
Gruppe zusammen (`group_id: null` löst); ohne verknüpftes Gut oder mit einer
signierten Monats-PDF antwortet er mit deutscher 422 und ohne Teilzustand,
eine fremde Beleg-/Gruppen-ID mit 404. Antwort
`{group: <Gruppe>|null, documents: [<Positions-Sicht je Beleg>]}`; der
Monats-Guard markiert die Monate aller gewählten Belege dirty (D-136).
`GET /ea/documents` liefert dieselben Zusatzfelder je Beleg;
`GET /ea/asset-groups` ergänzt `document_ids` und `documents`, abgeleitet aus
den verknüpften Gütern. Alle Abfragen sind brand-scoped (fremder Brand → 404),
alle Beträge ganze Cent.

Die Antwort enthält je Anlage `warnings: [{code, text}]`. Neben EUE-053/058
meldet `AssetPlausibility` die nicht blockierenden Hinweise EUE-056
(Vorjahres-AfA weicht vom gepinnten Plan um mehr als 1 Cent ab) und EUE-057
(überzählige Vorjahres-AfA im Anschaffungsjahr, fehlender oder abweichender
Restbuchwert). Der Restbuchwert-Vergleich rundet wie die ODS auf ganze Euro;
die angezeigte Differenz wird als deutsch formatierter Euro-Betrag ausgegeben
(`PersistedMoney::formatEuroCents`), während alle Felder und Zahlwerte ganze
Cent bleiben. Nach einem vollzogenen Methodenwechsel
(DEG-009/014) ist der gespeicherte Plan maßgeblich; für solche Anlagen werden
keine EUE-056/057-Hinweise erzeugt, weil `switched_to_linear_at` den
Entscheidungszeitpunkt und nicht das Wechseljahr des Plans speichert.

`POST /ea/assets/{id}/switch-to-linear` setzt zusätzlich
`switched_to_linear_at` und `switch_reason`. Ein Rückwechsel auf degressiv
gibt es nicht: es existiert kein Schreibpfad, der `method` danach wieder auf
`degressiv` setzt; ein zweiter Wechsel liefert 422 (EUE/DEG-013/014). Zulässig
ist nur ein Wechseljahr, dessen relatives Jahr (Wechseljahr − Kaufjahr + 1)
zwischen 2 und `useful_life_years` liegt und strikt nach dem letzten gebuchten
Jahr folgt; außerhalb antwortet die API mit „Das Wechseljahr liegt außerhalb
der Nutzungsdauer." bzw. „Das Wechseljahr liegt in einem bereits gebuchten
Jahr. Gebuchte AfA-Jahre bleiben unverändert." Die Begründung ist
`min:5|max:1000`. Auch ein bereits vorhandenes lineares Jahr (ohne
`switched_to_linear_at`) gilt als vollzogener Wechsel (422). Die UI sperrt die
Aktion in diesen Zuständen vorher mit demselben deutschen Grund (#446); die
API bleibt Autorität.

`POST /ea/assets/{id}/switch-directory` (D-131/#289) nimmt ausschließlich
`{reason: string, min:10, max:2000}` mit deutschen Validierungsmeldungen. Der
Endpunkt ist nur für ein Einzelgut mit genau 50 % effektivem Anteil zulässig;
ein Gruppenmitglied und ein anderer Anteil werden mit 422 abgewiesen. Einen
422-Pfad über einen abgeschlossenen oder signierten Monat der betroffenen
Entnahme oder des Kaufdatums gibt es nicht: der zentrale Guard markiert
die betroffenen Monate nach erfolgreichem Wechsel dirty (D-136). Gebuchte
Jahre sperren den Wechsel nicht. Der Stamm wird in der Transaktion
gesperrt und neu gelesen; eine zwischenzeitliche Änderung des Verzeichnisses
durch eine parallele Anfrage bricht mit 409 ab. Seit #384/V104 schreibt der
Endpunkt nur den strukturellen Datensatz (`ea_asset_directory_switches`
inklusive Namens-Snapshot `name`) und antwortet mit
`{asset, document: null, switch}`; `switch` trägt `name`, altes/neues
Verzeichnis, Anteil, Begründung, `switched_at`, `ea_document_id: null` und
`receipt_no: null`. Nummer `WECHSEL-<Jahr>-<NNN>` (eigener Kreis `wechsel`),
verschlüsseltes `EaDocument` (`original_name =
Verzeichniswechsel-Beleg-<Jahr>-<MM>.pdf`, verknüpft über
`ea_asset_documents`) und der zugehörige Audit entstehen erst in der
Abschlussvorbereitung des Wechseljahrs. Der Audit-Eintrag
`verzeichniswechsel_beleg_created` enthält altes und neues Verzeichnis,
Betriebsanteil, Begründung und `switch_id` (noch keine Dokument-ID und
keine Nummer). Der Beleg bucht selbst nichts: es
entsteht keine `ea_entries`-Zeile unter seiner Belegnummer. Gebuchte
`ea_asset_years` und offene Zeilen mit vergebener Nummer des Belegs der Nutzungseinlage bleiben
byte-identisch; nur die übrigen offenen Zeilen werden für das Zielverzeichnis
neu geplant, und die Entnahme folgt dem Zielverzeichnis (EUE-055). Vorhandene
Belege und vergebene Nummern werden nicht umgenummert.

`POST /ea/assets/{id}/book-depreciation` mit `{year}` ist seit #396
(Owner-Entscheidung 2026-12-10) nur noch der dokumentierte, idempotente
Buchungsweg für Nutzungseinlagen (Absatz oben zu D-133; z. B. für den
täglichen Befehl). Für betriebliche Güter antwortet der Endpunkt mit der
deutschen 422 „Die betriebliche AfA wird ausschließlich in der
Abschlussvorbereitung gebucht. Ein manueller Buchungsweg besteht nicht."
und erzeugt keine Buchung — auch nicht als Replay auf ein bereits gebuchtes
Jahr. Die betriebliche 31.12.-Buchung entsteht ausschließlich in der
Abschlussvorbereitung des Jahrs aus dem im AfA-Plan enthaltenen
`business_use_cents` (08 §4; idempotent über `ea_asset_years.ea_entry_id`,
der `afa`-Zähler zählt nur neu erzeugte Buchungen, ein zweiter Lauf ändert
nichts). Die UI bietet auf keiner Anlagegut-Karte eine manuelle
Buchungsaktion mehr (#396, konsistent zu #377/#385); der gespeicherte
Buchungszustand („Buchung gespeichert" samt Nummer) bleibt sichtbar.

**#348 — Ausscheidung mit Stichtag (Owner 2026-12-07).** Gewählt wurden zwei
POST-Endpunkte statt eines PUT-Teils, weil beide einen fachlichen Vorgang mit
Nebenwirkungen auslösen (Jahreszeilen und Buchungen entstehen bzw. werden
zurückgenommen) und nicht nur Stammfelder ersetzen:

- `POST /ea/assets/{id}/dispose` mit `{disposed_on: ISO-Datum,
  disposal_proceeds_cents?: int ≥ 0, reason?: string ≤ 2000}`. Ein Datum nach
  dem heutigen Tag wird mit 422 abgelehnt (ein Stichtag ist eine vollzogene
  Tatsache; künftige Buchungen gehören nicht in einen abgeschlossenen Monat),
  ebenso ein Datum vor dem Anschaffungsdatum und ein Jahr vor
  `EaYear::BOOKING_FROM`. Der Ausscheidungsdialog spiegelt diese Grenzen
  (`min` = Anschaffungsdatum, `max` = heute, nur Jahre ab 2026, mit deutschem
  Hinweis), bleibt aber reine Vorprüfung (#444). Antwort 201 mit `asset` (inklusive `status`,
  `disposed_on`, `disposal_proceeds_cents`, `disposal_can_undo`), `bookings`,
  `already_booked`, `final_year`, `final_depreciation_cents`,
  `residual_book_value_cents` und `removed_years`. Ein Replay liefert 200,
  denselben Zustand und keine zweite Buchung. Bei `resolvedScope() ===
  'business'` entstehen — je nach Betrag — bis zu zwei Buchungen: Erlös als
  Einnahme auf `e1a_code = 9060` („Verkauf Anlagegüter") und Restbuchwert als
  Ausgabe auf `9210` („Restbuchwert verkaufter Anlagegüter"), Monat und Tag aus
  dem Stichtag. Bei Restbuchwert 0 ct entsteht kein 9210-Abgang. Eine
  Nutzungseinlage antwortet mit `bookings: []` und ohne `ea_entries`-Zeile;
  `disposal_proceeds_cents` ist für eine Nutzungseinlage immer 0 (#441) —
  ein mitgesendeter Wert wird serverseitig auf 0 gesetzt, das Feld wird für
  Nutzungseinlagen wiederverwendet.
  Idempotenz über `external_id = ea_disposal:<id>:<jahr>:proceeds|residual`
  (Unique-Index pro Brand) und einem gesperrten Neulesen des Stammes.
- `POST /ea/assets/{id}/dispose/undo` ohne Body. Nur solange der Stichtagsmonat
  nicht abgeschlossen oder signiert ist (`EaMonthLockService`) und keine
  Jahreszeile ab dem Ausscheidungsjahr gebucht ist. Andernfalls **409** mit
  deutscher Meldung: „Die Ausscheidung dieses Anlageguts ist nach dem
  Jahresabschluss nicht mehr zurücknehmbar. Korrekturen erfolgen über einen
  Korrekturbeleg." Kein Datum ohne Ausscheidung → 422. Die Rücknahme setzt den
  Stamm auf `active`, entfernt die beiden Buchungen und schreibt den offenen
  AfA-Plan neu; gebuchte Zeilen bleiben unberührt. Das endgültige Löschen
  bleibt `DELETE /ea/assets/{id}` und ist eine separate, bestätigte Aktion.

`disposal_can_undo` ist serverseitig aus Monatssperre und gebuchten Jahren
abgeleitet; die UI zeigt die Rücknahme nur bei `true`. Eine fremde Marke
erhält auf beiden Endpunkten 404 ohne Daten-Orakel.

`POST /ea/est/calc` akzeptiert zusätzlich `mode`
(`total|business|rental|forecast|gross_wage|other_profits`; EUE-105/106 —
die letzten beiden kommen nur in den Formeln vor, das ODS bietet keinen
Selector dafür) und liefert `e1a`, `e1b`, `deductions_cents` sowie `stages`.
Der Client rechnet nichts nach. Weitere optionale Eingaben sind
`employment_income_cents`, `wage_tax_cents`, `prepayment_cents`,
`ergonomisches_mobiliar_cents`, `arbeitsplatzpauschale_cents`,
`arbeitszimmer_cents`, `prognose` und `business_forecast_cents`; die
Antwort ergänzt `steuerbilanz.pauschalen.e40_warning`/`e39_warning` mit den
gepinnten Texten, `kz.U8`/`kz.U13` (EUE-104) sowie
`est_allocation.prepayment_cents`/`wage_tax_cents`.

Der Endpunkt bleibt ein **Rechner über übergebene Werte**: ohne `entries`
und `months` ist die Prognose-Hochrechnung 0, solange kein expliziter
Prognosewert übergeben wird. Die echten Jahressummen aus der Datenbank
liefert `GET /ea/ausfuellhilfe` (D-91); die Steueransicht ist keine
amtliche Erklärung.

Die Antwort enthält zwei additive Blöcke (EUE-095/103/126):

- `est_allocation`: `total_income_cents` (U14), `tax_cents` (U23/`ue_est`),
  `employment_tax_cents` (U27), `rental_tax_cents` (U25),
  `business_tax_cents` (U24, im Bruttolohn-Modus `null`) und `due_cents` (U29).
  `kz.U12` ist das E1B-Ergebnis.
- `monthlyResults`: `year`, `mode`, `annual` und `months` (zwölf Einträge).
  Optionaler Request-Block `months: [{month: 1..12, gross_profit_cents,
  hours_minutes?}]` liefert die Monatsgewinn-/Stundenbasis. Ohne Monatsdaten
  ist `annual: null` und jeder Monatswert `null`. Je Monat werden
  `est_sv_cents` (J12), `net_profit_cents` (K12), `net_per_hour_cents` (N5,
  ganzzahlige Cent pro Stunde) sowie `basis_cents` (I16),
  `loss_basis_cents` (I14) und `minimum_sv_cents` (I12) ausgeliefert.
  `hours_minutes` sind ganze Minuten; bei 0 Minuten bleibt
  `net_per_hour_cents` leer. Alle Geldbeträge sind ganze Cent.

  Mit `ue_prgn_gw` (`kz.U8` aus EUE-104) greift der Prognosezweig (EUE-126,
  Ü!I15/J12/K12): der Betrag wird in ganzen Cent auf die buchungsfreien Monate
  verteilt, der Rest bleibt im ersten leeren Monat. Diese Monate behalten
  `gross_profit_cents: null`, tragen aber `forecast_gross_profit_cents` (I15),
  `est_sv_cents` und `net_profit_cents` (K12 = I15 − J12) sowie die
  I12/I14/I16-Werte; `net_per_hour_cents` bleibt ohne Stunden leer. `annual`
  ergänzt `forecast_gross_profit_cents` und `months_with_forecast`. Die Summe
  der zwölf `est_sv_cents` bleibt exakt `annual.burden_cents`. Ohne `months`
  bleibt der Prognosezweig aus: es gibt keinen Monatsraster für die Verteilung.

## Querschnitt

- Jeder Schreibzugriff schreibt `ea_audit_logs` ohne Dateiinhalte.
- Zeilenhinweise haben `code`, `ok`, `message` (deutsch, mit ⚠ bei Problemen)
  und `hint` (deutscher Lösungsweg mit 💡).
- Keine Antwort enthält `.xlsx`/`.ods`-Inhalte oder Rohdumps aus der Quelle.

## Owner Decisions

### D-71: The pinned OpenAPI contract is reference information, not a portal API contract

The OpenAPI document pinned in the clean-room handoff is information delivered with the handoff, never used in portal tests and not to be used productively: the portal's own contract is [`ea/06-api-contracts.md`](06-api-contracts.md), and tenant/permission scopes, `Idempotency-Key`, `409`/`429` idempotency and rate-limit contracts and `POST /integrations/invoices` are not portal requirements and are not claimed as implemented. Issue [#26](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/26).

### D-97: „Monat abschließen" ist ein echter Schreibschutz (teilweise superseded by D-136)

Ein abgeschlossener oder signierter Monat ist serverseitig gegen weitere Buchungen, Belege, Stunden, Wareneingänge, Anlagen und Gruppenänderungen gesperrt, der Abschluss verlangt eine Bestätigung, das Wiederöffnen ist ein eigener auditierter Endpunkt, und die bestehenden Sperrprüfungen laufen über denselben zentralen Guard; nach D-124 tritt der echte Abschluss erst nach dem Upload des signierten PDFs ein. Issue [#94](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/94).

Die Schreibsperre und der eigene Wiederöffnungs-Endpunkt sind durch [D-136](04-data-model.md#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) superseded: steuerlich relevante Änderungen öffnen den Monat automatisch auditiert, und eine signierte Berichtigung schließt ihn wieder. Der zentrale Guard bleibt bestehen, wird aber vom Ablehnen auf das Markieren umgestellt.

### D-100: Wareneingang unterliegt der Belegpflicht

Wareneingänge zählen für die Signatur- und PDF-Vollständigkeit wie Journalbuchungen: ein Wareneingang ohne passenden Beleg im selben Monat blockiert Signatur und Monatsbericht, und die Fehlermeldung nennt die betroffenen Belegnummern; die Ausnahme für Systembuchungen (AfA `AV-…`, Gruppe `GR-…`) bleibt. Issue [#98](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/98).

### D-102: Alle offenen Monate bis zum aktuellen Monat signieren

Eine Sammelaktion erfasst alle noch nicht signierten Monate bis einschließlich des aktuellen Monats, lässt vorhandene Signaturen unberührt und überspringt Monate ohne vollständige Beleglage mit Grund in der Antwort; die externe Signatur bleibt eine bewusste Handlung des Buchhalters, das Portal dokumentiert nur, was bereits signiert wurde. Issue [#114](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/114).

### D-104: Interaktive Validierung statt nachträglicher Warnungen

Fachliche Prüfungen gehören in das Eingabeformular und müssen dort das Speichern unvollständiger Daten verhindern — in der Form (beim Tippen/Verlassen des Feldes und beim Absenden) **und** in der API (422) für alle EA-Eingaben; ein Hinweis in einer Übersicht nach dem Speichern ist kein Ersatz, Altdaten bleiben korrigierbar, unbezahlte vorbereitete Rechnungen (`paid_at === null`) sind die einzige Ausnahme, reine Informationen (SV nur in Q2, GWG im Erwerbsjahr, Entnahme-/Eigenbeleg-Status) bleiben nicht blockierend, und die ausdrücklichen Ausnahmen (der `WEB`-Hinweis zu KZ 9100, EUE-055/056/057, Systembuchungen `AfA`/`GR-…`, die `ok:true`-Info-Checks `CODE`/`RENTAL`/`VAT`, die SV-Erinnerung) gelten fort. Issue [#116](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/116).

### D-105: Monatsabschluss mit unvollständiger Beleglage blockieren

`POST /ea/month/close` weist einen Monat mit fehlenden Belegen mit 422 und `missing_receipts`/`count` zurück, **bevor** der Status auf `closed` wechselt; bereits geschlossene Monate bleiben idempotent abschließbar, und das ist gegenüber dem ODS bewusst strenger — D-118 erweitert die Sperre von fehlenden Belegen auf jeden fehlgeschlagenen Check. Issue [#125](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/125).

[D-136](04-data-model.md#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) superseded den Wiederöffnungsweg aus D-97: Nach einer Änderung wird der Monat automatisch dirty und die Belegprüfung gilt erneut beim Upload der signierten Berichtigung.

### D-106: Kein Beleg-Upload ohne Monat und Belegnummer

Ein hochgeladener Beleg muss `month` und `receipt_no` tragen — interaktiv vor dem Absenden geprüft, in der API mit 422 —, damit jeder Beleg die Belegnummer einer Buchung im selben Monat erfüllen kann; einen zuordnungsfreien „Inbox"-Beleg gibt es nicht, und OCR läuft erst nach dem Upload. Issue [#130](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/130).

**Ausnahme (Owner-Entscheidung 2026-12-10):** Ein Beleg, der mit seinem Gut erstellt und über `asset_id` an das Gut gebunden wird, wird ohne Systemnummer hochgeladen (`receipt_no` ist optional und wird als `null` gespeichert; eine mitgeschickte Nummer bleibt unverändert). `month` bleibt Pflicht, und der Beleg wird über die Pivot `ea_asset_documents` direkt am Gut verknüpft — ein unbekanntes oder fremdes `asset_id` ist eine deutsche 422 ohne Belegzeile. Die Nummer erhält der Beleg erst in der Abschlussvorbereitung des Buchungsjahrs, als `ANG`-Nummer seines Guts (siehe [08](08-belegnummern-im-abschluss.md#2-lebenszyklus)); für ungebundene Belege bleibt diese Entscheidung unverändert Pflichtprogramm.

### D-107: Kategorie ist der Name der Einnahmen-/Ausgabenart

Eine **Kategorie** ist der menschenlesbare Name der gewählten Einnahmen- oder Ausgabenart aus dem gepflegten Katalog (Zeile „Bezeichnung → E1A/E1B-Kennzahl → Standard-Betriebsanteil", EUE-007/008/009) und damit **kein Freitext und keine Belegart**: sie darf nie leer sein, wird beim Wählen der Art gesetzt, bleibt als Namens-Snapshot gespeichert, und die Kennzahl wird ausschließlich aus derselben Katalogzeile abgeleitet, niemals aus `category` allein; Systembuchungen (`AfA`, `Entnahme`, `Eigenbeleg`, `Rechnung`, `Rechnungskorrektur`) sind eine geschlossene zweite Namensklasse, alte Freitexte werden nicht still umgeschrieben, sondern mit „aus der Art übernehmen" angeboten, und D-119 korrigiert die Formulierung „ein einziges Pflichtfeld" — das Art-Select `kind_type` bleibt. Issue [#128](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/128).

### D-108: KZ 9100 ohne Wareneingang speicherbar, aber bestätigt (superseded by D-117)

Am 2026-11-29 durch D-117 abgelöst: ohne WEB-Eintrag bleibt die Buchung ein vorbereiteter Entwurf, der den Monatsabschluss blockiert; der bisherige Vertrag ließ sie nach einer einmaligen, expliziten Bestätigung speichern, zeigte danach einen sichtbaren verlinkten offenen Posten und prüfte datengetrieben (`ok: true` bei passender WEB-Belegnummer), mit dem Monatsabschluss nach D-105 als harter Grenze. Issue [#124](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/124).

### D-109: Wareneingangsart nur bei eigener Ausgabe Pflicht (superseded by D-121)

Am 2026-11-29 durch D-121 abgelöst: jede Wareneingangszeile verlangt `expense_kind`; der bisherige Vertrag erlaubte eine Zeile ohne Ausgaben-Art nur, wenn sie ausschließlich die WEB-Dokumentation einer vorhandenen A-Buchung war, verlangte die Art bei eigenem Betrag (`WE…`) oder fehlender A-Buchung (422), ließ die Art Betriebsanteil und Klassifikation bestimmen (WEB ging unabhängig davon immer in 9100, EUE-099) und hielt den schnellen Erfassungsflow über Vorbelegungen. Issue [#131](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/131).

### D-114: Gepinnte Zuordnung der Einlage-Arten

`Sacheinlagen` und `Nutzungseinlagen` sind Ausgaben mit der AfA-Kennzahl **9130** („Anlagegüter" im Kennzahlenkatalog), `Leistungstausch` existiert immer als Einnahme **und** Ausgabe und trägt in beiden Richtungen **9040**, und für alle drei Ausgaben-Arten ist der Betriebsanteil ausdrücklich **60 %** gepinnt; die am selben Tag zuerst festgelegte `9040`-Zuordnung der beiden Einlage-Arten ist überholt (bewegliche private Güter brauchen die AfA-Kennzahl), die Zuordnung gehört in die serverseitige Default-Liste statt in eine UI-Korrektur, eine gespeicherte Brand-Liste bleibt autoritativ (D-111), und bestehende Buchungen behalten ihre gewählte Kategorie und ihren Anteil. Issue [#152](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/152), [EAR API contract](06-api-contracts.md).

### D-117: KZ 9100 ohne Wareneingang bleibt ein blockierender Entwurf

Ohne WEB-Eintrag bleibt eine KZ-9100-Buchung ein **vorbereiteter Entwurf**, der sichtbar ist und den Monatsabschluss blockiert; der WEB-Eintrag mit derselben Belegnummer macht sie implizit wirksam, ohne eine zweite Zeile zu erzeugen, und eine erst im Folgezeitraum eintreffende Lieferung oder Zahlung verschiebt die Buchung in den nächsten Monat statt sie rückzudatieren. Issue [#124](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/124).

### D-118: Fehlgeschlagene Checks blockieren den Monatsabschluss

Der Monatsabschluss ist blockiert, solange ein Journal-Check `ok === false` meldet (422 mit den fehlgeschlagenen Codes, kein Statuswechsel) — die Bestätigungsvariante ist verworfen —, was D-105 von fehlenden Belegen auf alle fehlgeschlagenen Checks erweitert, während `ok:true`-Info-Checks nicht blockieren. Issue [#125](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/125).

### D-119: Kategorie ist Pflicht-Katalogauswahl, `kind_type` bleibt bindend

`category` ist **Pflicht**, aber eine Katalogauswahl und kein Freitext; `kind_type` bleibt die bindende Art und das sichtbare Select, `category` wird daraus vorbelegt, ein fehlender oder abweichender Wert wird mit 422 abgewiesen, und der Hinweistext in `JournalRules` wird korrigiert — das präzisiert D-107. Issue [#128](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/128).

### D-120: Beleg-Upload verlangt Monat und Belegnummer

`month` und `receipt_no` sind bei jedem ungebundenen Upload beide Pflicht (422 bei Fehlen); im gebündelten Upload läuft OCR nach denselben Pflichtfeldern, und zuordnungsfreie Inbox-Uploads gibt es nicht — das bestätigt D-106 unverändert. Issue [#130](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/130).

**Ausnahme (Owner-Entscheidung 2026-12-10, präzisiert D-106):** Beim Upload mit `asset_id` (Beleg wird mit seinem Gut erstellt) ist nur `month` Pflicht; `receipt_no` darf fehlen und wird nummerlos als `null` gespeichert. Die Belegnummer wird in der Abschlussvorbereitung des Buchungsjahrs gesetzt und folgt der `ANG`-Nummer des Guts — nie einer Lieferanten- oder Dateinummer. Ohne `asset_id` bleibt es bei beiden Pflichtfeldern.

### D-121: Jede Wareneingangszeile braucht eine Ausgaben-Art

Jede Wareneingangszeile braucht `expense_kind`, unabhängig vom Belegnummern-Präfix (422 mit deutschem Feldfehler), der Betriebsanteil kommt weiterhin aus der Katalogzeile, WEB geht unabhängig von der Art in KZ 9100 (EUE-099), und der schnelle Flow „nur Betrag und Belegnummer" entfällt — das ersetzt D-109. Issue [#131](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/131).

### D-122: Belegnummern-Vorschlag mit den Rechnungskreisen E und A

Der Belegnummern-Vorschlag nutzt die Rechnungskreise **E** (Einnahmen) und **A** (Ausgaben) im Format `E-<YYYY>-<Nummer>` bzw. `A-<YYYY>-<Nummer>` ohne zusätzliches Kreis-Segment, bleibt überschreibbar, ändert keine importierte Nummer und keine Suche still, und gilt ab 2027 als Default, während für **2026** die Ausnahme des Owners gilt und der Vorschlag dort nicht verbindlich ist. Issue [#174](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/174).

### D-124: Echter Monatsabschluss nach dem signierten PDF

Der **echte** Abschluss tritt nach dem Upload des signierten PDFs ein: die Schreibpfade des Monats sind serverseitig gesperrt, das Schließen verlangt eine Bestätigung, und das Wiederöffnen ist ein definierter, auditierter Weg — das präzisiert D-97. Nachweis ist die signierte Monatsbericht-PDF (`Monatsbericht-<Jahr>-<MM>.pdf`) oder der Altname `Berichtigung-monthly-<Jahr>-<MM>.pdf`; die gesonderte Berichtigung (`Berichtigung-<Jahr>-<MM>.pdf`) dokumentiert Änderungen nach der Signatur, wird nicht umgeschrieben/backgefillt und ist selbst kein Abschlussnachweis. Issue [#94](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/94), [#268](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/268).

[D-136](04-data-model.md#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) präzisiert D-124: Der Wiederöffnungsweg entfällt, und die signierte gesonderte Berichtigung ist für einen zuvor dirty gewordenen Monat der neue Abschlussnachweis; die Klausel „selbst kein Abschlussnachweis" ist insoweit superseded.

### D-127: Wareneingang zählt für die Belegpflicht, weitere Quellen geprüft

Wareneingang zählt für die Belegpflicht — fehlende Belege blockieren Signatur und PDF (D-100 bestätigt) —, und die zusätzlich verlangte systematische Prüfung aller monatsrelevanten Quellen mit Belegnummer ergab keine weitere offene Quelle. Issue [#98](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/98).
