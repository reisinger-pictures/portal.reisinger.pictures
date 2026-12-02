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
  K12 = Bruttoergebnis − J12, N5 = K12 × 60 / Minuten. Monate ohne Daten und
  Monate ohne Stunden liefern `null`; gerechnet wird nur mit ganzen Cent.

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
- 5-/15-Tage-Regel (EUE-070): ab Tag 5 entfällt das Tagesgeld, ab Tag 15 die
  Nächtigung.
- Betriebsanteil aus der Reisezeit (EUE-072): unter 10 % → 0 %, ab 90 % → 100 %.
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
  Erinnerungswert 0,01 € (EUE-050); GWG-Hinweis unter 1.000 €, genau 1.000 €
  löst keinen Hinweis aus (EUE-051). Nach D-93 erscheint der Hinweis nur im
  Erwerbsjahr, und Privatanlagen (`scope === 'nutzungseinlage'` bzw. Flag
  `is_nutzungseinlage`) werden immer linear über die Nutzungsjahre
  abgeschrieben — nie als GWG-Sofortausgabe, nie degressiv. D-93 betrifft
  ausschließlich die Abschreibungsmethode; Scope/Betriebsanteil, Entnahme,
  Eigenbeleg und `EaAssetCarryOver` bleiben unverändert. **#226 ergänzt dies nur für die Planlänge der Nutzungseinlage** (siehe nächster Punkt).
- **#226 (Option A, nur Nutzungseinlagen):** der AfA-Plan einer
  Nutzungseinlage (`scope === 'nutzungseinlage'`, `is_nutzungseinlage` oder
  effektiver Betriebsanteil < 50 %) läuft **bis zum Kostenverbrauch**, nicht
  bis `useful_life_years`. Die Jahres-AfA bleibt `Kosten / Nutzungsdauer`
  (Halbjahresregel im ersten Jahr); der Plan endet, sobald der Restbuchwert
  ≤ 1 ct ist, statt den Rest im letzten geplanten Jahr zu konzentrieren.
  `DepreciationCalculator::linearPlanUntilConsumed()` kennt deshalb keine
  feste Zeilenzahl. AV und Gebäude behalten ihre feste Nutzungsdauer bzw.
  ihren festen Gebäudesatz mit Rest im letzten Jahr. Degressiv ist für eine
  Nutzungseinlage nicht erreichbar (D-93: privat immer linear, API verlangt
  ≥ 50 % Betriebsanteil), es gibt keinen degressiven Kostenverbrauch-Plan.
  Bereits gebuchte Jahre und Eigenbelege werden nie umgeschrieben; eine
  Nutzungsdauer-Korrektur schreibt nur die offenen Folgejahre mit der neuen
  Jahres-AfA neu, bis 1 ct Rest stehen. Der Jahreswechsel indexiert den
  Kostenverbrauch-Plan nach Jahr und endet bei 1 ct.
- Nutzungsdauer 0 oder 2–99, AfA-Kennzahl und Mindestbetriebsanteil 50 %
  (EUE-052 … EUE-054).
- Degressive AfA (DEG-001 … DEG-015): Satz 1–30 %, konstant, halbe Jahres-AfA
  im Anschaffungsjahr, einmaliger begründeter Wechsel zur linearen Methode ab
  dem zweiten Jahr, Vergleich beider Methoden. Die DEG-Regeln sind eine
  Produkterweiterung außerhalb des 131er-Floors
  ([D-67](../owner-decisions.md#d-67-degressive-afa-is-an-in-scope-product-extension-outside-the-131-rule-floor)).
- Der Betriebsanteil von Anlagegütern liegt in 5-%-Schritten zwischen 50 % und
  100 % (P5.4). Die Jahresabschlussbuchung bucht ausschließlich die bereits im
  AfA-Plan enthaltenen `business_use_cents` und ist über
  `ea_asset_years.ea_entry_id` idempotent (P5.5).

## Vorbehalt

Die externe steuerliche Prüfung von Tarif, Pauschalen, AfA/Nutzungsdauer/GWG
und Privatnutzung wird laut D-94 nicht durchgeführt und ist keine
Abnahmebedingung mehr. Das Portal erhebt weiterhin keine Aussage über
steuerliche Richtigkeit; die manuelle Eintragung in FinanzOnline bleibt die
Verantwortung des Eigentümers (D-91).
