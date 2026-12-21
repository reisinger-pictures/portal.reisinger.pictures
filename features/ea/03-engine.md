# EAR-Rechenkern: Verträge je Fachbereich

**Status:** gültig für Wirtschaftsjahr 2026

## Zweck und Grenze

Die fachlichen Rechenwege liegen in `backend/app/Ea/` und sind framework-frei
prüfbar. Die Anforderungen stammen ausschließlich aus den gepinnten
Anforderungsdokumenten unter
[`cleanroom/artifacts/verification/requirements/`](../eur/cleanroom/artifacts/verification/requirements/)
sowie dem Regelkatalog. Fachliche Bezüge laufen über `EUE-*`- bzw. `DEG-*`-IDs;
Regeltexte und Zellbezüge stehen nicht im Code.

Für alle Bereiche gilt:

- Geld ist ganzzahlige Cent (`*_cents`), Zeit ganzzahlige Minuten
  (`*_minutes`), Anteile sind ganze Prozent in 5-%-Schritten.
- Keine Float-Geldwerte im Rechenpfad. Faktoren und Raten laufen über BCMath;
  die Umrechnung von Artefakt-Dezimalwerten passiert genau einmal an der
  Lesegrenze ([`ReferenceTables`](../../backend/app/Ea/Reference/ReferenceTables.php)).
- Nur 2026 ist gepinnt. Ein anderes Jahr wird abgewiesen, nie still auf einen
  Default abgebildet.
- Raten werden als Basispunkte (1/10000) geführt, nicht als Prozent-Float.

## Referenzdaten (EUE-004 … EUE-022)

[`ReferenceTables`](../../backend/app/Ea/Reference/ReferenceTables.php) ist die
einzige Lesegrenze für
[`analysis/tables.json`](../eur/cleanroom/artifacts/analysis/tables.json): 34
Ausgabenarten, 9 Einnahmenarten, 7 USt-Arten, 13 Fahrzeugtypen, 2 Zahlarten,
3 Projekte, 174 Reiseziele, 13 Feiertage, SV-Werte, ESt-Tarif und
Grundfreibetrag. Fehlt eine Tabelle, bricht das Laden ab.

- [`Holidays`](../../backend/app/Ea/Reference/Holidays.php): Osterformel nach
  Meeus/Jones/Butcher; bewegliche Feiertage werden daraus abgeleitet.
- [`SocialInsurance`](../../backend/app/Ea/Reference/SocialInsurance.php):
  Monats-/Jahreswerte, Mindestbeiträge je Modus, Sätze in Basispunkten.
- [`IncomeTaxTariff`](../../backend/app/Ea/Reference/IncomeTaxTariff.php):
  fünf Stufen, steuerfreie Schwelle, Grundfreibetrag.
- [`TravelAllowances`](../../backend/app/Ea/Reference/TravelAllowances.php):
  Tag-/Nächtigungssatz je Land, Lookup case-insensitiv.

## Einkommensteuer (EUE-089 … EUE-106)

- Stufenweise Progression (EUE-094): jede Stufe besteuert nur den Anteil
  zwischen ihrer unteren und oberen Grenze. Ein Einkommen genau auf einer
  Grenze gehört zur unteren Stufe. Gerundet wird einmal am Ende kaufmännisch.
- Grundfreibetrag (EUE-096 … EUE-098):
  `min(15 % × Gewinn, 15 % × 33.000 €)`, mindestens 0; Abzug vom Gewinn, nicht
  von der Steuer.
- Die Stufen und der Grundfreibetrag kommen aus dem Referenzartefakt, nicht aus
  Code-Konstanten.
- E1A/E1B-Aggregation, Aufteilung und Rechenmodi (EUE-095, EUE-099 … EUE-106)
  sind als Anforderung dokumentiert; die Zuordnung der Kennzahlen stammt aus
  dem Katalog.
- [`IncomeTaxService`](../../backend/app/Ea/Domain/IncomeTaxService.php) bildet
  die Kennzahlen U14 (Gesamteinkommen je Modus), U23/U27/U25/U24 (Aufteilung
  mit dem gepinnten Tarif) und U29 (Abzug von Vorauszahlung und Lohnsteuer).
  `ue_est` ist im gepinnten Dump ein definierter Name ohne Formel; das Portal
  liest ihn als U23, die Endsteuer auf das Gesamteinkommen (D-88). Diese
  Auslegung ist dokumentierte Interpretation, keine neue Regelquelle. Die
  vom Eigentümer freigegebene Integrationsnotiz lieferte die Cent-Vektoren;
  alle Werte wurden gegen die gepinnten Tarifgrenzen nachgerechnet.
- Die monatliche Belastung (EUE-125/126) verteilt die Jahressteuer samt SV
  gewichtet auf die Monate: I12 ist der Mindest-SV-Sockel aus der gepinnten
  SV-Engine bei leerer Bemessungsgrundlage, I14 = `ABS(MIN(Monatsgewinn))`,
  I16 die Summe aus Monatsgewinn und I14. J12 = anteilige EST+SV,
  K12 = Bruttoergebnis − J12, N12 = K12 × 60 / Minuten (Monatswert).
  Ü!N5 im Ausfüllhilfe-Übersichtsblatt ist dagegen K5 / M5: Jahressumme
  Reingewinn durch Jahressumme **aller** gebuchten Stunden (M5 = SUM(M7:M10)
  über das Stundenbuch, unabhängig von Buchungsmonaten) — nicht der
  Jännerwert N12. Monate ohne Daten und Monate ohne Stunden liefern `null`;
  gerechnet wird nur mit ganzen Cent.

## Umsatzsteuer (EUE-082 … EUE-088)

[`VatCalculator`](../../backend/app/Ea/Domain/VatCalculator.php) bildet die
acht Kennzahlen und die Zahllast:

- KZ 016 und KZ 000 tragen den Kleinunternehmer-Umsatz (EUE-083).
- KZ 057 trägt Reverse Charge; er fließt nicht in KZ 000 (EUE-084).
- KZ 072/073/008/125 tragen die IG-Erwerbe zu 20/10/13/4,9 %; KZ 070 ist ihre
  Summe (EUE-085).
- Zahllast = Reverse Charge + Satz × Bemessungsgrundlage je Steuersatz
  (EUE-086). Steuerbeträge werden an der Cent-Grenze gegen null abgerundet.
- Leere Monatswerte bleiben leer; sie werden nicht als 0 ausgegeben. Das gilt
  auch für Quartals- und Jahresgruppen (EUE-087).
- Beide Erklärungsblöcke (EUE-088) nutzen dieselbe Kennzahlenstruktur; der
  zweite Block trägt die Jahressummen aus `VatReturnService::forYear()`, nicht
  den Monatswert des ersten Blocks.
- **Rundungsreihenfolge:** Es gilt `Summe(pro Monat abgerundete Steuerterme)`,
  nicht `abgerundete Steuer aus der Jahresbasis`. Das ist die Reihenfolge der
  ODS-Formeln (EUE-085 rundet je Monat, EUE-087 summiert die Monatswerte).
  Beispiel: 1 ct und 20 ct zu 4,9 % ergeben 21 ct Basis in KZ 125, aber
  0 ct Zahllast; aus 21 ct Jahresbasis neu gerechnet wären es 1 ct.

## Reisen (EUE-062 … EUE-081)

[`TravelCalculator`](../../backend/app/Ea/Domain/TravelCalculator.php):

- Kilometergeld, Mitfahrerzuschlag, Höchstzahl Mitfahrer und Kontingente kommen
  aus dem Regelkatalog (EUE-062 … EUE-066). PKW 50 ct/km, Motorrad und Fahrrad
  25 ct/km im Jahr 2026; Mitfahrerzuschlag 15 ct/km, PKW höchstens 6,
  Motorrad höchstens 1.
- Entfernung entweder aus Anfangs-/Endkilometerstand oder als Distanz, nie
  beides (EUE-067).
- Mahlzeitenabzug (EUE-068): Inland halbiert eine Mahlzeit das Tagesgeld und
  streicht bei zwei Mahlzeiten; Ausland streicht eine Mahlzeit und lässt bei
  zwei Mahlzeiten ein Drittel.
- Nächtigung ohne Beleg nutzt die Pauschale, sonst den Ländersatz (EUE-069).
- 5-/15-Tage-Regel (EUE-070): ab dem 5. **Geschäftstag** entfällt das Tagesgeld;
  die 15 Nächte zählen je Kalendermonat und Brand und nur in Geschäftsnächten
  (Issue #285). `month = null` gehört zu keinem Monatsbudget.
- **SUPERSEDED durch Issue #285** — Betriebsanteil aus der Reisezeit (EUE-072):
  unter 10 % → 0 %, ab 90 % → 100 %. `TravelCalculator::businessSharePercent()`
  bleibt als historische, getestete Methode erhalten, wird aber vom Reisepfad
  nicht mehr aufgerufen. Der Anteil ist jetzt ein abgeleitetes
  Kompatibilitätsfeld: `business_share = runde(business_cents / total_cents ×
  100)`, 0 bei Gesamtbetrag 0.
- Tages-/Nachtaufteilung (Issue #285): `TravelCalculator::travelSplitCents()`
  erzeugt eine Zeile je Tag und Nacht mit Nutzung, Cent und deutschem Grund.
  Tagesgeld gilt nur für Geschäftstage (5-Tage-Kappe, Mahlzeitenkürzung wie
  bisher), Nächtigung nur für Geschäftsnächte (15-Nächte-Kappe abzüglich der
  bereits gespeicherten Geschäftsnächte desselben Monats). Ist-Cent je Nacht
  ersetzen die Pauschale nur in dieser Nacht; der Rundungsrest wird einmal am
  Ende auf die letzte bezahlte Zeile allokiert, damit die Zeilen summiert den
  Gesamtbetrag ergeben. Der Betrag wird aus den Geschäftseinheiten
  (`Fahrt + business_day_cents + business_night_cents`) gebucht, nie über einen
  Prozentanteil.
- Hin-/Rückfahrt (EUE-071): Zeitgrenze 3 Stunden, Mindestentfernung 50 km
  (Einzelzeile) bzw. 25 km (verkettet), kein Tagesgeld.
- Eine Engine-Methode für EUE-075 … EUE-079 gibt es nicht: die frühere
  `TravelCalculator::validateTrip()` hatte keinen Aufrufer und wurde mit #132
  entfernt. Geprüft wird im Schreibpfad — `EaTravelController::store()` und
  `missingStoreField()` antworten mit 422 und deutschem Text auf fehlendes
  `month`/`purpose` sowie auf `year`/`month`/`purpose` außerhalb der Regeln;
  `receipt_no` ist optional: fehlt sie, vergibt der Server beim Speichern eine
  eindeutige Nummer im A-Kreis (D-122); übermittelte Werte bleiben je Brand
  eindeutig (EUE-077). `country` und `vehicle` müssen im Katalog stehen (EUE-078). Die Monats-Belegpflicht führt
  Reisen über `EaMonthCompletenessService::missingReceipts()` mit. Start-/
  Enddatum und die Veranlassungsspalte je Hin-/Rückfahrt (EUE-076/EUE-079)
  haben keinen API-Vertrag und bleiben zurückgestellt (#132).

## Anlagen und AfA (EUE-049 … EUE-061, DEG-001 … DEG-015)

[`DepreciationCalculator`](../../backend/app/Ea/Domain/DepreciationCalculator.php):

- Lineare AfA mit Halbjahresfaktor 1 bzw. 0,5 (EUE-049); Restbuchwert mit
  Erinnerungswert 0,01 € (EUE-050) für Betriebsgüter und Gebäude. #464
  (Owner 2026-12-12): ist die erste Rate wegen eines Juli–Dezember-Kaufs
  tatsächlich halbiert, läuft die volle Jahresrate in einem eigenen
  Schlussjahr auf den Erinnerungswert; der fehlende Rest wird nicht mehr im
  letzten nominalen Nutzungsjahr gebündelt. Ohne Halbjahresregel bleibt der
  bisherige Plan einschließlich Rundungs-Endzeile unverändert. GWG-Hinweis
  unter 1.000 €, genau 1.000 € löst keinen Hinweis aus (EUE-051). Nach D-93
  erscheint der Hinweis nur im Erwerbsjahr, und Privatanlagen
  (`EaAsset::isNutzungseinlage()`, bei genau 50 % der gespeicherte Scope) werden
  immer linear abgeschrieben — nie als GWG-Sofortausgabe, nie degressiv.
  Degressiv wird bei genau 50 % ausdrücklich abgelehnt (D-130/D-93/D-131).
  Bekannte Cent-Kante (akzeptiert, keine Codeänderung): Das eigene Schlussjahr
  entsteht nur, wenn die halbierte erste Rate tatsächlich kleiner ist als die
  volle Rate (`erste Rate < volle Rate`); bei Beträgen von wenigen Cent über
  die Laufzeit rundet die Halbierung auf die volle Rate zurück oder die Rate
  auf 0 ct — linear 3 ct/3 Jahre/Juli → [1, 1, 0] ct mit Nullzeile im letzten
  nominalen Jahr, 1 ct/5 Jahre/Januar → fünf 0-ct-Zeilen, Gebäude 4 ct zu
  2,5 %/Juli → 39 Nullzeilen und eine 3-ct-Schlusszeile — und auch die
  Ausscheidungs-Halbierung (`finalYearDepreciationCents(1, Monat ≤ 6)`) bleibt
  bei 1 ct. Der Vertrag verlangt das Schlussjahr nur für einen tatsächlich
  halbierten Satz; auf Cent-Ebene ist er nicht halbiert.
- **D-130 (#287/#286, Owner 2026-12-02) — kumulierter Beleg der Nutzungseinlage:** eine
  Nutzungseinlage (`EaAsset::isNutzungseinlage()`: gespeicherter Scope
  `nutzungseinlage`, bei `null` aus dem effektiven Anteil abgeleitet; bei genau
  50 % ist der Scope maßgeblich, D-131) hat keine feste Zeilenzahl. Ein Gut mit
  50 % im betrieblichen Verzeichnis erhält dagegen den betrieblichen Festplan
  mit 1-ct-Erinnerungswert und keine Belege der Nutzungseinlage. Die
  Nutzungsdauer bestimmt **nur die Höhe der Jahresrate**
  `linearAnnualCents(cost, life, month, year === 1)` = `Kosten / Nutzungsdauer`
  (im Anschaffungsjahr ab Juli halbiert). Der Beleg der Nutzungseinlage des Jahres ist
  `Share::apply(Jahresrate, business_share_percent)`. `linearPlanUntilConsumed()`
  läuft, bis die **kumulierten Belege der Nutzungseinlage die Anschaffungskosten erreichen** —
  dynamisch `useful_life_years / business_share_percent` Jahre (50 % verdoppelt
  die Nutzungsdauer, 25 % vervierfacht sie; 100 % wäre ein Betriebsgut mit
  Festplan). Nur wenn die Jahresrate den offenen Rest überschreitet, wird der
  Beleg gekappt und die dazugehörige theoretische AfA über
  `depreciationForNutzungseinlageBelegCents()` bestimmt; eine exakt passende Rate bleibt
  ungekappt. Der Buchwert ist `max(Kosten − kumulierter Beleg der Nutzungseinlage, 0)` und
  endet bei **0 ct**, ohne Erinnerungscent. `residualCents()` wird hier nicht
  verwendet. Bei Anteil ≤ 0 % gibt es keinen Beleg der Nutzungseinlage und der endliche
  Festplan aus `linearPlan()` wird geliefert; die Fail-closed-Obergrenze
  berechnet sich aus dem kaufmännisch gerundeten vollen Jahres-Beleg der Nutzungseinlage
  (`Kosten / gerundeter Beleg je Jahr` plus Reserve), damit auch
  Rundung und Halbjahresregel keinen gültigen Plan abschneiden. Rundet der
  volle Jahres-Beleg der Nutzungseinlage auf 0 ct, wird das Gut beim Anlegen
  und Ändern mit einer deutschen 422 abgewiesen, statt planlos gespeichert zu werden.
  Rundet dagegen nur der (halbierte) Beleg des Anschaffungsjahrs auf 0 ct, wird
  die Anschaffungsjahr-Zeile dennoch mit diesem 0-ct-Beleg ausgegeben
  (theoretische AfA = halbierte Jahresrate, Buchwert unverändert); aus einer
  0-ct-Zeile entsteht keine Buchung (D-133).
  Für offene Pläne werden `firstYear` (1-basiert ab Anschaffung) und die Summe
  der schon dokumentierten Belege der Nutzungseinlage als Opening übergeben. AV und Gebäude
  behalten unverändert ihre feste Laufzeit bzw. ihren Gebäudesatz mit dem
  1-ct-Erinnerungswert. Bereits gebuchte und 1-ct-Zeilen werden nicht
  umgeschrieben, gelöscht oder versteckt — die Regel gilt für neu erzeugte und
  neu berechnete Pläne (Anlegen, Nutzungsdauer-Korrektur, Jahreswechsel,
  Konvertierung). Einzige Ausnahme ist die Eintragejahr-Ausnahme von D-89
  (#465, [04-data-model](04-data-model.md#d-89-asset-groups-are-one-billing-unit-receipts-stay-on-the-items)):
  liegen alle gebuchten Jahre eines Einzelguts im Eintragejahr
  (`created_at`-Jahr) und ist dessen Dezember offen, wird genau diese
  Eintragejahr-Zeile mit dem neuen Plan umgeschrieben (gleiche `EaEntry`).
  **Auto-Ausscheidung bei vollständigem Verbrauch (#464 Finding 6, Einzelgüter):**
  entsteht durch `EaNutzungseinlageBookingService::bookAsset()` eine neue
  31.12.-Buchung — oder vervollständigt ein In-Place-Rewrite im offenen
  Dezember via `syncAfterShareChange` die Summe (#464 redo NEW-1) — nach der
  alle Verbrauchszeilen gebucht sind und die Summe der gebuchten Belege der
  Nutzungseinlage die Anschaffungskosten erreicht (reihenfolgenunabhängig,
  #464 redo MEDIUM B), wird das Einzelgut über den zentralen
  `EaAssetDisposalService::recordDisposal`-Writer mit `status = disposed`,
  `disposed_on` = 31.12. des letzten Verbrauchsjahrs und Erlös 0 ct
  ausgeschieden und ein eigener `disposed`-Audit mit Auto-Verbrauchsgrund
  geschrieben.
  Bereits gebuchte Replays und unveränderte Share-Syncs lösen nicht erneut
  aus; die Rücknahme über den bestehenden Ausscheidungspfad stellt das Gut
  aktiv zurück und behält die Schlussbuchung. 0-%-Güter scheiden nie
  automatisch aus. **Gruppen sind in v1 ausgenommen** — Gruppen-Auto-
  Ausscheidung ist ein Folgeschritt.
  **Überholt durch D-130:** die frühere #226/#284-Fassung („bis ≤ 1 ct Rest",
  „< 50 %") beschreibt nur noch den Bestand alter Zeilen, nicht mehr den
  aktuellen Plan.
- **Gruppen (D-130):** eine private Gruppe hat kein eigenes
  `useful_life_years`; ihre theoretische Jahres-AfA ist die Summe der
  Mitgliederbeiträge `Kosten / Nutzungsdauer` (jeweils halbiert im
  Anschaffungsjahr des Mitglieds); Gebäude folgen dagegen ihrem festen
  `buildingPlan()` mit 1-ct-Rest. Der Gruppen-Beleg der Nutzungseinlage ist diese Summe mal
  Gruppenanteil; der Gruppenplan endet bei beweglichen Mitgliedern, wenn die
  kumulierten Belege der Nutzungseinlage gleich der Summe der Mitgliederkosten sind (nur bei
  Überschuss gekappt, Buchwert 0 ct). Ein Gebäude trägt nur in seinen Planjahren
  bei; eine Gruppe mit Gebäuden kann daher vor der Belegsumme enden und behält
  einen positiven Buchwert. Die individuellen Nutzungsdauern bleiben auf den
  Mitgliedern. Vorhandene Gruppenjahreszeilen werden wegen der Kappung nicht
  gelöscht.
- Nutzungsdauer 0 oder 2–99, AfA-Kennzahl und Mindestbetriebsanteil 50 %
  (EUE-052 … EUE-054).
- Degressive AfA (DEG-001 … DEG-015): Satz 1–30 %, konstant, halbe Jahres-AfA
  im Anschaffungsjahr, einmaliger begründeter Wechsel zur linearen Methode ab
  dem zweiten Jahr, Vergleich beider Methoden. #464 (Owner 2026-12-12,
  Referenz kalkuel.at-AfA-Rechner „Optimiert wechseln“) ersetzt DEG-004:
  ohne Wechsel läuft der Satz vom jeweiligen Restbuchwert weiter, bis 1 ct
  erreicht ist (eine auf 0 ct gerundete Rate wird auf 1 ct gehoben); mit
  Wechsel wird der Rest gleichmäßig über die verbleibenden Kalenderjahre der
  gegebenenfalls um ein Schluss-Halbjahr verlängerten Nutzungsdauer
  verteilt. Die Wechsel-Empfehlung vergleicht denselben linearen Kandidaten
  mit der nächsten degressiven Rate und bleibt eine Empfehlung — ausgeführt
  wird nur der begründete Nutzerwechsel. Akzeptierte Schranke (#464 redo
  MEDIUM2): der reine degressive Endlauf ist fail-closed bei 10.000 Jahren
  gedeckelt und läuft geometrisch bis 1 ct; bei 1 % auf 10.000 € entstehen
  in der Größenordnung 10³ persistierte Zeilen je Gut (Anlage legt den Plan
  vollständig an). Das Projektionspanel rendert linear-getrieben, bleibt
  also DOM-seitig klein; die längere Zeilenmenge ist owner-bekannt
  („mehr Zeilen“) und wird nicht lazy materialisiert. Die DEG-Regeln sind eine
  Produkterweiterung außerhalb des 131er-Floors
  ([D-67](03-engine.md#d-67-degressive-afa-is-an-in-scope-product-extension-outside-the-131-rule-floor)).
- Der Betriebsanteil liegt in 5-%-Schritten zwischen 0 % und 100 %. Die
  Verzeichnisbänder sind `nutzungseinlage` 0–50 % und `business` 50–100 %
  (D-131/#289; die frühere betriebliche Untergrenze 55 % ist überholt).
  Genau 50 % darf in beiden Verzeichnissen liegen; der Server leitet den Scope
  nur bei einem anderen Anteil aus dem Anteil ab. Ein Bearbeitungsversuch, der
  das Verzeichnis wechseln würde, wird mit einer deutschen 422 abgewiesen. Der
  Wechsel läuft ausschließlich über `POST /ea/assets/{id}/switch-directory`
  mit Pflichtbegründung: der Verzeichniswechsel-Beleg dokumentiert nur, und die
  Buchungswirkung folgt aus dem Zielverzeichnis. Gebuchte Jahreszeilen bleiben
  byte-identisch, offene Jahre werden für das Ziel neu geplant. Eine Gruppe
  bleibt bei 50 % eine Nutzungseinlage (D-89); degressiv ist bei genau 50 %
  weiterhin unzulässig (D-93/D-130). Die Jahresabschlussbuchung eines
  Betriebsguts bucht die bereits im AfA-Plan enthaltenen `business_use_cents`
  und ist über `ea_asset_years.ea_entry_id` idempotent (P5.5). Für eine
  Nutzungseinlage bucht sie nach
  [D-133](04-data-model.md#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)
  zusätzlich zum Beleg den gekappten Betriebsanteil
  (`nutzungseinlage_beleg_cents`) am 31.12.; bei 0 Cent bleibt es ohne Buchung.
- **#348 (Owner 2026-12-07) — AfA beim Ausscheiden:** `DepreciationCalculator::finalYearDepreciationCents($planned, $disposalMonth)`
  kürzt die *gespeicherte Jahres-AfA des Stichtagsjahres*: Ausscheiden bis 30.06.
  → 50 %, ab 01.07. → 100 %. Die übergebene Rate enthält bereits die
  Anschaffungs-Halbjahresregel (erstes Jahr), es wird also nicht doppelt gekürzt.
  Danach entsteht keine AfA mehr. Der Restbuchwert ist die Summe der AfA früher
  Jahre vom Anschaffungswert abgezogen, abzüglich der gekürzten Schluss-AfA.
  Gebuchte Jahre bleiben unverändert; nur ungebuchte Folgezeilen entfallen, und
  eine Zeile mit bereits vergebener `nutzungseinlage_beleg_no` bleibt stehen,
  weil ihre Nummer ein ausgestelltes Dokument ist (D-129/D-131) — die Rücknahme
  stellt eine so erhaltene, gekürzte Stichtagszeile aus dem
  Ausscheidungs-Audit byte-identisch wieder her, statt sie über `writePlan()`
  neu zu nummerieren. Erlös und Restbuchwert entstehen am Stichtag; der
  Monats-Guard markiert diesen Monat als dirty (D-136).
  `EaAssetCarryOver` legt für ein ausgeschiedenes Gut nichts an. Ein Restbuchwert
  von 0 ct erzeugt keinen Restbuchwertabgang (keine 9210-Buchung). Das
  GWG-Hinweiszeichen und die Anschaffungslogik bleiben unberührt.

## Interne Belege: Bezeichner und Nummernkreise (D-131/#289)

„Eigenbeleg" ist ein historischer Sammelbegriff. Der Rechenkern und die
Schreibpfade unterscheiden drei Belege. Sie bleiben Dokumente; die
Buchungswirkung entsteht in den Buchungspfaden (bei der Nutzungseinlage nach
D-133 zusätzlich zum Beleg, beim Verzeichniswechsel aus dem Zielverzeichnis):

| Beleg | Technischer Name | UI-Begriff | Kreis / Format |
|---|---|---|---|
| Beleg der Nutzungseinlage | `nutzungseinlage_beleg_*` | Beleg der Nutzungseinlage | `ne` / `NE-<Jahr>-<NNN>` |
| Monatliche Eigenausgabe | `interne_ausgabe` | Interne Ausgabe | `ia` / `IA-<Jahr>-<NNN>` |
| Verzeichniswechsel-Beleg | `verzeichniswechsel_beleg` | Verzeichniswechsel-Beleg | `wechsel` / `WECHSEL-<Jahr>-<NNN>` |

Bereits vergebene Nummern (`EB-…`, `EBG-…`) und die Bestandszeile `eb` in
`ea_number_sequences` bleiben byte-identisch; neue Nummern werden nicht aus
Altnummern abgeleitet und es gibt keine Kompatibilitätsschicht. Abgelegte
PDF-Namen/-Pfade und gepinnte EUE-Texte bleiben unverändert. Die
Spaltenumbenennung selbst ist in
[`04-data-model.md`](04-data-model.md#schema-entscheidung-v089-bezeichner-der-internen-belege-d-131289)
dokumentiert.

## Vorbehalt

Die externe steuerliche Prüfung von Tarif, Pauschalen, AfA/Nutzungsdauer/GWG
und Privatnutzung wird laut D-94 nicht durchgeführt und ist keine
Abnahmebedingung mehr. Das Portal erhebt weiterhin keine Aussage über
steuerliche Richtigkeit; die manuelle Eintragung in FinanzOnline bleibt die
Verantwortung des Eigentümers (D-91).

## Owner Decisions

### D-67: Degressive AfA is an in-scope product extension, outside the 131-rule floor

The degressive AfA (`DEG-001`…`DEG-015`) is an explicit product extension reported outside the clean-room floor of 131 `EUE-*` rules: the rate is selectable from 1 % to 30 % and constant per asset, the half-year rule applies in the acquisition year, the switch to linear is allowed once, only from the second year and only with a reason, booked years are never rewritten (sole exception: the entry-year in-place rewrite of D-89/#465, which never changes the method), and the open questions of scope, useful life, GWG interaction and private use stay a documented caveat — the external review that would settle them is not performed (D-94), which is no implementation blocker. Owner decision #464 (2026-12-12; kalkuel.at AfA calculator, “Optimiert wechseln”) supersedes the former DEG-004 fixed-life remainder write-off: pure degressive plans continue at the selected rate until the book value reaches 1 cent, switched plans spread the residual over the remaining calendar years including any stub year, and the recommendation is never applied automatically. See [`degressive-afa-rules.json`](../eur/cleanroom/artifacts/business-rules/degressive-afa-rules.json).

### D-87: Gross is the VAT base — EUE-039 prose is a typo

The VAT base is the **gross amount**: EUE-039's „Nettobetrag" contradicts its own formula and the pinned ODS passages (`A!L2`, `E!Q2`, `E1A!C8`) and is a source typo, so only the evidence wording and an explicit test change; the separate unresolved Vorsteuerabzug / KZ 066 contradiction is **not** decided and must not be implied by UI or docs. See [EAR engine](03-engine.md).

### D-130: Nutzungseinlagen laufen bis zum kumulierten Eigenbeleg

Für eine Nutzungseinlage / private Anlagegruppe (effektiver Betriebsanteil **≤ 50 %**, bisher < 50 %) — die Einordnungsgrenze wird durch [D-131](04-data-model.md#d-131-50-prozent-in-beiden-verzeichnissen-und-verzeichniswechsel-mit-beleg) präzisiert, die Planregeln bleiben unverändert — bestimmt die Nutzungsdauer nur die Höhe der Jahresrate `Kosten / Nutzungsdauer` (im Anschaffungsjahr ab Juli halbiert); der Eigenbeleg ist `Share::apply(Jahresrate, Anteil)`. Der Plan läuft, bis die kumulierten Eigenbelege die Anschaffungskosten erreicht haben — dynamisch `Nutzungsdauer / Anteil` Jahre (50 % verdoppelt die Nutzungsdauer, 25 % vervierfacht sie; 100 % ist ein Betriebsgut mit Festplan). Die letzte Zeile kappt den Eigenbeleg auf den offenen Rest, der Buchwert endet bei **0 ct** ohne Erinnerungscent. Betriebsgüter, Gebäude und Grund und Boden behalten unverändert ihre festen Pläne und den 1-ct-Rest. Bereits gebuchte und 1-ct-Zeilen werden nicht gelöscht, versteckt oder umgeschrieben; die Regel gilt für neu erzeugte und neu berechnete Pläne (Anlegen, Nutzungsdauer-Korrektur, Jahreswechsel, Konvertierung) — mit der einzigen, eng umgrenzten Ausnahme der Eintragejahr-Ausnahme von D-89 (#465, [04-data-model](04-data-model.md#d-89-asset-groups-are-one-billing-unit-receipts-stay-on-the-items)), unter der die gebuchte Zeile des Eintragejahrs in-place auf den neuen Plan umgeschrieben wird. Eine private **Gruppe** hat kein neues `useful_life_years`: ihre Jahres-AfA ist die Summe der Mitgliederbeiträge `Kosten / Nutzungsdauer` (halbiert im jeweiligen Anschaffungsjahr), der Gruppen-Eigenbeleg ist diese Summe mal Gruppenanteil, und der Plan endet bei kumulierten Eigenbelegen gleich der Summe der Mitgliederkosten und Buchwert 0 Cent, sofern alle Mitglieder bewegliche Güter sind; Gebäude behalten ihren festen Satzplan und können den Gruppenplan vor der Belegsumme beenden. Percentage-UI-Split und Schemaänderungen sind nicht Teil dieser Entscheidung; `minimumBusinessSharePercent()` bleibt 50 und der gepinnte EUE-054-Text unverändert, degressiv wird bei genau 50 % ausdrücklich abgelehnt (D-93). #464 Finding 6 ergänzt für Einzelgüter die Auto-Ausscheidung bei vollständig gebuchtem Verbrauch (reihenfolgenunabhängig, Stichtag 31.12. des letzten Verbrauchsjahrs, Erlös 0, eigener Audit, bestehende Rücknahme behält die Buchungen); Gruppen sind in v1 ausgenommen. Issue [#287](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/287). Präzisiert die Einordnungsgrenze aus [D-85](04-data-model.md#d-85-per-year-asset-directories-with-a-separate-private-directory), die Gruppenformel aus [D-89](04-data-model.md#d-89-asset-groups-are-one-billing-unit-receipts-stay-on-the-items) und die Bezeichner aus [D-129](04-data-model.md#d-129-deutsche-kanonische-bezeichner-der-nutzungseinlage); Details in [EAR Engine](03-engine.md), [Datenmodell](04-data-model.md) und [API-Vertrag](06-api-contracts.md).
