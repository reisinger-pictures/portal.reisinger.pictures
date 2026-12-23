# Modul-Landkarte – Vertragsbaukasten

**Stand:** 2026-12-07  
**Status:** Umgesetzt. Die Bausteine liegen im Portal; diese Landkarte beschreibt IDs, Zweck und Kombination.  
**Zweck:** Einheitliche IDs und Zuständigkeiten für Portal-Textbausteine und den geplanten MCP.

---

## Grundregeln

1. **Jedes Modul hat eine ID** (`CORE-PORTFOLIO`, `TFP-REVOKE`, …). Der Shortcut im Portal ist lesbar und deutsch: `kern-portfolio`, `kern-urheberrecht`, `basis-b2c`, `basis-b2b`, `tfp`.
2. **Module sind reine Bausteine.** Sie enthalten keine kundenspezifischen Daten; die kommen als Platzhalter (`{{...}}`) oder werden im Vertrag ergänzt.
3. **Keine frei formulierten Rechtsklauseln durch Agenten.** Der MCP darf nur freigegebene Module kombinieren.
4. **Jede Version wird gespeichert.** Der Vertrag dokumentiert, welche Modulversionen verwendet wurden.
5. **B2C und B2B teilen den Kern, aber nicht die Nutzungsrechte.** Die Nutzungsmodule sind getrennt.

---

## 1. Kernmodule (in jedem Vertrag)

| ID | Titel | Zweck | Pflicht |
|---|---|---|---|
| `CORE-PARTIES` | Parteien | Namen, Anschrift, Volljährigkeit, Vertretung | ja |
| `CORE-SCOPE` | Leistung | Shooting, Ort, Dauer, Termin, künstlerische Freiheit, Motivablehnung aus sachlichen Gründen | ja |
| `CORE-PRICE` | Preis & Zahlung | Honorar, Anzahlung, Fälligkeit, Reisekosten, Extras | nur bezahlt (bezahlte Abschlüsse tragen die Rechnung als eigene Seite im Vertrags-PDF, #350) |
| `CORE-CANCEL` | Storno & Ausfall | Fristen, Ersatztermin, höhere Gewalt | ja |
| `CORE-DELIVERY` | Lieferung | Bildanzahl, Auswahl, Frist, Galerie, kein RAW | ja |
| `CORE-COPYRIGHT` | Urheberrecht | Urheber bleibt Fotograf; Nutzungsrechte; Weitergabe; Bearbeitung | ja |
| `CORE-PORTFOLIO` | Eigenwerbung Fotograf | Portfolio, Website, Social, Wettbewerbe, Ausstellungen; nur mit gesonderter Freigabe, keine Gebühr für fehlende Freigabe | ja |
| `CORE-PRIVACY` | Datenschutz | DSGVO, Kontaktbogen, Aufbewahrung, Löschung | ja |
| `CORE-LIABILITY` | Haftung | Haftungsumfang, Datenverlust, Backup | ja |
| `CORE-LAW` | Schlussbestimmungen | Recht, Gerichtsstand, Salvatorisch, Schriftform | ja |
| `CORE-MINOR` | Minderjährige | Zustimmung aller Obsorgeberechtigten, Bildfreigabe der Eltern, eigene Erklärung, einfache Sprache | nur bei Minderjährigen |

---

## 2. B2C – Privatkunden

| ID | Titel | Zweck |
|---|---|---|
| `B2C-PRIVATE` | Private Nutzung | Privat, eigene Social Media, keine kommerzielle Nutzung |
| `B2C-BOUDOIR` | Boudoir/Akt | Besondere Vertraulichkeit, Veto, kein Zwang zu Freizügigkeit |
| `B2C-COUPLE` | Paarshooting | Nutzung durch beide Personen, Freigabe beider |
| `B2C-MINOR` | Minderjährige | Nur mit Elternzustimmung; separater Bild-Release (optional) |

**Default-Nutzung:** `USE-PRIVATE` + `CORE-PORTFOLIO`.

---

## 3. B2B – Unternehmen

| ID | Titel | Zweck |
|---|---|---|
| `B2B-FRAMEWORK` | Rahmenvertrag | Vorbereitet, noch nicht aktiv: Parteien, Ablauf, Zahlung, Standard-Nutzung, Portfolio, Haftung |
| `B2B-ORDER` | Einzelauftrag | Pro Shooting: Datum, Location, Bilder, Preis, Nutzungsparameter |
| `B2B-EXCLUSIVE` | Exklusivität | Zeitlich/örtlich/medial begrenzte Exklusivität; Aufpreis |
| `B2B-CONFIDENTIAL` | Vertraulichkeit | Keine Eigenwerbung; Aufpreis |
| `B2B-BUYOUT` | Buyout | Vollabtretung der Nutzungsrechte; Urheberrecht bleibt; Aufpreis |
| `B2B-INDEMNITY` | Freistellung | Kunde stellt frei bei Rechten Dritter (nur mit Anwalt) |

**Default-Nutzung:** `USE-B2B-STANDARD` + `CORE-PORTFOLIO`.

### Nutzungsmatrix B2B

| Recht | Standard | Exklusiv | Buyout |
|---|---|---|---|
| Eigene Website | ja | ja | ja |
| Eigene Social Media | ja | ja | ja |
| Eigene Drucksorten | ja | ja | ja |
| Drittwertung (Werbung für Dritte) | nein | nein | nein |
| Weitergabe an Agentur | nein | nein | nein |
| Sublizenzierung | nein | nein | nein |
| Dauer | unbefristet | befristet | unbefristet |
| Territorium | weltweit | definiert | weltweit |
| Fotograf Portfolio | ja | ja (ggf. Embargo) | ja (ggf. Embargo) |
| Aufpreis | – | ja | ja |

**Wichtig:** „Exklusiv“ und „Buyout“ dürfen `CORE-PORTFOLIO` nicht automatisch abschalten. Wenn der Kunde Vertraulichkeit will, braucht er zusätzlich `B2B-CONFIDENTIAL`.

---

## 4. TFP / Model

| ID | Titel | Zweck |
|---|---|---|
| `TFP-CORE` | TFP-Grundlagen | Unentgeltlich, gemeinsames Projekt, Veröffentlichung als Bedingung |
| `TFP-PREVIEW` | Auswahl & Vorauswahl | Auswahl durch Fotograf, gemeinsame Auswahl optional, 14-Tage-Rückmeldung, 12 Bilder |
| `TFP-STORAGE` | Speicherung | Alle Aufnahmen speichern/sichern/verarbeiten; Veröffentlichung nur mit Einwilligung |
| `TFP-COST` | Unkostenbeitrag | Regelfall unter € 50; bei aufwendigem Shooting tatsächliche Sachkosten, vorab beziffert |
| `TFP-CANCEL` | Absage/Storno | 7 Tage / 48 h, € 100 Ausfallpauschale, Ersatztermin |
| `TFP-REVOKE` | Widerruf | Pauschale, wichtiger Grund, Archiv, keine Werbewirkung |

**Default:** `TFP-CORE` + `TFP-PREVIEW` + `TFP-STORAGE` + `TFP-COST` + `TFP-CANCEL` + `TFP-REVOKE` + `CORE-PRIVACY`.

---

## 5. Vereine / Verbände

| ID | Titel | Zweck |
|---|---|---|
| `ORG-CLUB` | Verein/Verband | Shooting für Verein, Mannschaft, Event; Nutzung für Vereinskommunikation |
| `ORG-SPONSOR` | Sponsoren | Nutzung durch Sponsor nur mit separater Freigabe; Abgrenzung |
| `ORG-MINOR` | Minderjährige im Verein | Elternzustimmung, Teamfreigabe, DSGVO |

**Default:** `USE-ORG` (Vereinskommunikation, keine Drittwertung) + `CORE-PORTFOLIO`.

---

## 6. Medien / Agenturen

**Entscheidung: kein Modul.** Medien- und Agenturverträge werden **individuell** verhandelt. Es gibt nur eine Checkliste (kein Vertragsbaustein):

- Medium, Territorium, Dauer
- Exklusivität, Sublizenzierung
- Credit-Pflicht
- Embargo/Sperrfrist
- Bearbeitung, KI-Training
- Freistellung (Indemnity) – nur mit Anwalt
- **Portfolio-Nutzung des Fotografen** ausdrücklich ansprechen

---

## 7. Kombinationsregeln (manuell)

Beim Zusammenstellen prüfen:

1. `B2B-EXCLUSIVE` + `CORE-PORTFOLIO` = **kein automatischer Konflikt**, aber Embargo/Dauer prüfen.
2. `B2B-CONFIDENTIAL` + `CORE-PORTFOLIO` = **Konflikt**; `CORE-PORTFOLIO` muss auf `false` oder `embargo`.
3. `B2C-MINOR` ohne Eltern-Freigabe = **blockieren**.
4. `TFP-REVOKE` ohne `TFP-CORE` = **blockieren** (TFP-Logik unvollständig).
5. `B2B-BUYOUT` ohne Preis = **blockieren**.
6. Jedes Modul muss eine freigegebene Version haben; Draft-Module = **blockieren**.

---

## 8. Portal-Konvention

- Titel: `Kern – Preis und Zahlung`, `Basisvertrag – Privatkunde (B2C)`, `TFP Shooting`. Keine ID-Präfixe im Titel; die Modul-ID steht in dieser Landkarte.
- Shortcut: lesbar und deutsch – `kern-preis`, `kern-urheberrecht`, `basis-b2c`, `basis-b2b`, `tfp`.
- Inhalt: HTML mit `h2`/`h3`/`p`, keine kundenspezifischen Daten. Statt Platzhaltern konkrete Formulierungen („laut Angebot“), damit im Vertrag nie `{{...}}` stehen bleibt.
- Altbestand: `b2c`, `b2b` und `agb` tragen den Zusatz „(bisher)“ und werden für neue Verträge nicht mehr verwendet.

### Angelegte Portal-Bausteine (2026-12-07)

| Shortcut | Titel | Zweck |
|---|---|---|
| `basis-b2c` | Basisvertrag – Privatkunde (B2C) | Vollständiger Vertrag für Privatkunden |
| `basis-b2b` | Basisvertrag – Unternehmen (B2B) | Vollständiger Vertrag für Unternehmen |
| `kern-parteien` | Kern – Parteien | Parteien, Vertretung, Volljährigkeit |
| `kern-leistung` | Kern – Leistung | Umfang, künstlerische Freiheit, Motivablehnung |
| `kern-preis` | Kern – Preis und Zahlung | Honorar, Fälligkeit, Extras |
| `kern-storno` | Kern – Termin und Absage | 14/3-Regel, Ersatztermin |
| `kern-lieferung` | Kern – Lieferung | Bildanzahl, Auswahl, Frist, Abnahme |
| `kern-urheberrecht` | Kern – Urheberrecht und Nutzung | Nutzungsrechte, Weitergabe, Bearbeitung, Credit |
| `kern-portfolio` | Kern – Eigenwerbung | Eigenwerbung nur mit gesonderter Freigabe; Rabatt-/Flex-Regel; keine Gebühr für fehlende Freigabe |
| `kern-datenschutz` | Kern – Datenschutz | DSGVO, Aufbewahrung, Rechte |
| `kern-haftung` | Kern – Haftung | Haftungsumfang, Datenverlust, höhere Gewalt |
| `kern-schluss` | Kern – Schlussbestimmungen | Recht, Gerichtsstand, Salvatorisch, Textform |
| `kern-minderjaehrige` | Kern – Minderjährige | Elternzustimmung, Ausweiskontrolle |
| `tfp` | TFP Shooting | Finaler TFP-Vertrag |
