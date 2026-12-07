# B2B – Rahmenvertrag + Einzelauftrag (Skelett)

**Stand:** 2026-12-07  
**Status:** Einzelauftrag ist der Standard (Portal: `basis-b2b`); der Rahmenvertrag ist als Entwurf vorbereitet, aber nicht aktiv.  
**Zweck:** Einzelaufträge pro Shooting; ein Rahmenvertrag wird nur angeboten, wenn ein Kunde wiederkehrt und die Bedingungen stehen.  
**Module:** `B2B-FRAMEWORK`, `B2B-ORDER`, `CORE-*`, `B2B-EXCLUSIVE`, `B2B-CONFIDENTIAL`, `B2B-BUYOUT`.

---

## Teil A – Rahmenvertrag (`B2B-FRAMEWORK`)

### § 1 Parteien

- Fotograf: Florian Reisinger, Robert-Stolz-Straße 8, 4020 Linz, Österreich.
- Kunde: `{{firma}}`, `{{anschrift}}`, `{{uid}}`, vertreten durch `{{vertretung}}`.

### § 2 Vertragsgegenstand

1. Der Fotograf erbringt Foto-Dienstleistungen (Portrait, Personal Branding, Event, Werbung, Sport) nach diesem Rahmenvertrag.
2. Einzelne Shootings werden als **Einzelauftrag** (`B2B-ORDER`) vereinbart. Der Einzelauftrag hat Vorrang, soweit er von diesem Rahmenvertrag abweicht.
3. Der Rahmenvertrag begründet keine Abnahmepflicht; jeder Einzelauftrag ist separat zu beauftragen.

### § 3 Ablauf und Mitwirkung

1. Der Kunde nennt Ziel, Motive, Location, Zeitfenster und gewünschte Nutzung.
2. Der Fotograf bestätigt den Auftrag schriftlich (E-Mail genügt).
3. Der Kunde sorgt für Location-Freigaben und die Zustimmung abgebildeter Personen (Mitarbeiter, Gäste).
4. Der Fotograf gestaltet Licht, Komposition und Bearbeitungsstil nach künstlerischer Freiheit; geschmackliche Abweichungen sind kein Mangel.

### § 4 Honorar und Zahlung

1. Das Honorar steht im Einzelauftrag.
2. Anzahlung: `{{anzahlung_prozent}}` % bei Auftragsbestätigung; der Termin ist erst mit Eingang der Anzahlung fix.
3. Resthonorar: fällig nach Lieferung, `{{zahlungsziel_tage}}` Tage netto.
4. Reisekosten, Studio, Requisiten und externe Dienstleister werden nur nach vorheriger schriftlicher Zustimmung verrechnet.
5. Alle Beträge in Euro, exklusive USt., sofern nicht anders angegeben.

### § 5 Nutzungsrechte des Kunden

**Standard (`USE-B2B-STANDARD`):**

1. Der Kunde erhält ein **einfaches, nicht ausschließliches, nicht übertragbares** Nutzungsrecht für seinen eigenen Geschäftsbetrieb.
2. Umfasst: eigene Website, eigene Social-Media-Kanäle, eigene Drucksorten, interne Präsentationen.
3. Nicht umfasst: Werbung für Dritte, Weitergabe an Agenturen, Sublizenzierung, Verkauf, Bildagenturen.
4. Dauer: `{{dauer}}` (Default: unbefristet). Territorium: `{{territorium}}` (Default: weltweit).
5. Die Rechte gehen erst nach vollständiger Bezahlung über.

**Optionen (nur wenn im Einzelauftrag angekreuzt):**

- `B2B-EXCLUSIVE`: Exklusivität für `{{medium}}`, `{{territorium}}`, `{{dauer}}`; Aufpreis `{{preis}}`.
- `B2B-CONFIDENTIAL`: keine Eigenwerbung des Fotografen; Aufpreis `{{preis}}`.
- `B2B-BUYOUT`: weitergehende Rechteübertragung; Urheberrecht bleibt beim Fotografen; Aufpreis `{{preis}}`.

### § 6 Eigenwerbung des Fotografen (`CORE-PORTFOLIO`)

1. Der Fotograf darf die freigegebenen Bilder für **Eigenwerbung und künstlerische Präsentation** nutzen: Portfolio, Website, Social Media, Wettbewerbe, Ausstellungen.
2. Nicht umfasst: Verkauf, Bildagenturen, Werbung für Dritte.
3. Die Nutzung ist **nicht exklusiv**; die Rechte des Kunden bleiben unberührt.
4. Ausnahme: `B2B-CONFIDENTIAL` schaltet die Eigenwerbung gegen Aufpreis ab.
5. Bei Kampagnen kann der Fotograf die Veröffentlichung bis `{{embargo_datum}}` zurückhalten (`MEDIA-EMBARGO`).

### § 7 Vertraulichkeit

1. Beide Seiten behandeln nicht öffentliche Informationen vertraulich.
2. Der Fotograf darf Kundeninterna, die er beim Shooting erfährt, nicht veröffentlichen.
3. Die Bildnutzung nach § 6 bleibt davon unberührt, sofern keine Vertraulichkeit vereinbart ist.

### § 8 Lieferung

1. Lieferumfang und Frist stehen im Einzelauftrag.
2. Lieferung als JPG in einer Online-Galerie; kein Anspruch auf RAW-Dateien.
3. Der Kunde prüft die Bilder unverzüglich; Mängel binnen `{{frist}}` schriftlich.
4. Nach Übergabe ist der Kunde für sein Backup verantwortlich.

### § 9 Storno und Ausfall

1. Stornofristen und Ausfallhonorar stehen im Einzelauftrag.
2. Bei höherer Gewalt bemühen sich beide um einen Ersatztermin.
3. Der Fotograf kann den Termin absagen, wenn er keinen Ersatz stellen kann; bereits geleistete Zahlungen werden erstattet.

### § 10 Haftung

1. Der Fotograf haftet für Vorsatz und grobe Fahrlässigkeit; bei leichter Fahrlässigkeit nur für Personenschäden.
2. Datenverlust durch technische Defekte: Haftung begrenzt auf den Materialwert.
3. Der Fotograf bewahrt Rohdaten `{{monate}}` Monate auf; keine Rechtspflicht zur dauerhaften Archivierung.

### § 11 Datenschutz

1. Der Fotograf verarbeitet personenbezogene Daten nach DSGVO und der Datenschutzerklärung.
2. Bildveröffentlichung nur auf Grundlage der vereinbarten Nutzungsrechte und der Einwilligungen der abgebildeten Personen.
3. Der Kunde stellt sicher, dass abgebildete Personen mit der Aufnahme und der vereinbarten Nutzung einverstanden sind.

### § 12 Laufzeit und Kündigung

1. Der Rahmenvertrag läuft `{{laufzeit}}` und verlängert sich um `{{verlaengerung}}`, wenn nicht gekündigt.
2. Kündigung mit `{{frist}}` zum Laufzeitende; laufende Einzelaufträge werden noch abgewickelt.
3. Das Recht zur Kündigung aus wichtigem Grund bleibt.

### § 13 Schlussbestimmungen

1. Es gilt österreichisches Recht.
2. Gerichtsstand: `{{gerichtsstand}}`; bei Verbrauchern gilt der gesetzliche Gerichtsstand.
3. Sollte eine Bestimmung unwirksam sein, bleibt der Rest gültig.
4. Änderungen bedürfen der Schriftform; E-Mail genügt, wenn beide Seiten zustimmen.

---

## Teil B – Einzelauftrag (`B2B-ORDER`)

| Feld | Inhalt |
|---|---|
| Kunde | `{{firma}}` |
| Auftragsnummer | `{{nummer}}` |
| Shooting | `{{art}}` |
| Datum / Zeit | `{{datum}}`, `{{zeit}}` |
| Ort | `{{location}}` |
| Dauer | `{{dauer}}` |
| Bildanzahl | `{{bilder}}` bearbeitete JPGs |
| Lieferfrist | `{{tage}}` Tage nach Auswahl |
| Galerie online | `{{galerie_tage}}` Tage |
| Honorar | `{{preis}}` € netto |
| Anzahlung | `{{anzahlung}}` % |
| Nutzung | `USE-B2B-STANDARD` / `B2B-EXCLUSIVE` / `B2B-BUYOUT` |
| Territorium | `{{territorium}}` |
| Dauer | `{{dauer}}` |
| Medien | `{{medien}}` |
| Eigenwerbung Fotograf | `CORE-PORTFOLIO` ja/nein |
| Embargo | `{{datum}}` |
| Vertraulichkeit | `B2B-CONFIDENTIAL` ja/nein |
| Besondere Vereinbarungen | `{{freitext}}` |

**Mit dem Einzelauftrag bestätigt der Kunde:** Er hat den Rahmenvertrag gelesen und akzeptiert; die angekreuzten Nutzungsrechte und Optionen sind vereinbart; die abgebildeten Personen sind mit der Nutzung einverstanden.
