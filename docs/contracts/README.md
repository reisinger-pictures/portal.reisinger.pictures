# Reisinger Verträge

**Stand:** 2026-12-07  
**Status:** Veröffentlicht. Keine Rechtsberatung; die anwaltliche Prüfung steht noch aus.

---

## Dokumente

| Datei | Inhalt |
|---|---|
| `01-Modul-Landkarte.md` | Alle Vertragsbausteine mit IDs, Zweck und Kombinationsregeln |
| `02-TFP-Vertrag.md` | Der TFP-Vertrag, so wie er im Portal steht |
| `03-B2B-Rahmen-und-Auftrag.md` | Einzelauftrag (aktiv) + Rahmenvertrag (vorbereitet, nicht aktiv) |
| `09-TFP-Originalfassung.html` | Die alte TFP-Fassung, gesichert vor der Ablösung |
| `snippets/` | Export der Portal-Bausteine: eine HTML-Datei je Shortcut, dazu `index.json` |

Interne Entscheidungs- und Rechtsprüfungsunterlagen liegen bewusst außerhalb dieses Repos.

---

## Im Portal angelegt

Ablage: https://portal.reisinger.pictures/admin-snippets

| Shortcut | Titel |
|---|---|
| `tfp` | TFP Shooting |
| `basis-b2c` | Basisvertrag – Privatkunde (B2C) |
| `basis-b2b` | Basisvertrag – Unternehmen (B2B) |
| `kern-parteien` | Kern – Parteien |
| `kern-leistung` | Kern – Leistung |
| `kern-preis` | Kern – Preis und Zahlung |
| `kern-storno` | Kern – Termin und Absage |
| `kern-lieferung` | Kern – Lieferung |
| `kern-urheberrecht` | Kern – Urheberrecht und Nutzung |
| `kern-portfolio` | Kern – Eigenwerbung |
| `kern-datenschutz` | Kern – Datenschutz |
| `kern-haftung` | Kern – Haftung |
| `kern-schluss` | Kern – Schlussbestimmungen |
| `kern-minderjaehrige` | Kern – Minderjährige |

Der Altbestand `b2c`, `b2b` und `agb` ist mit „(bisher)“ markiert und für neue Verträge nicht mehr vorgesehen.

---

## Kerngedanken

- **Keine AGB-Seite für neue Verträge.** Jeder Vertrag enthält den Vertragskern; die alte AGB bleibt als Archiv für Altverträge.
- **Eigenwerbung nur mit Freigabe.** Ohne Rabatt keine Veröffentlichung zur Eigenwerbung ohne gesonderte, ausdrückliche Freigabe und keine Gebühr für das Fehlen einer Freigabe. Bei rabattiertem Preis oder im Flex-Tarif ist die Freigabe ausgewählter Bilder Teil des Angebots; konkrete Bilder und Umfang werden vor der Buchung abgestimmt und im Angebot festgehalten. Die Buchung oder die Zustimmung eines Firmenkunden ersetzt keine Freigabe abgebildeter Personen.
- **TFP ist ein Tausch.** Zeit und Bildrechte gegen Bilder; die Einwilligung wird bei Buchung erteilt, die Vorauswahl ist ein Service, kein Genehmigungsvorbehalt.
- **B2C und B2B teilen den Kern, nicht die Nutzungsrechte.**

---

## Pflege

- Geändert wird im Portal; danach den Export in `snippets/` aktualisieren, damit der Stand versioniert bleibt.
- `index.json` nennt Shortcut, Titel und Datei; die HTML-Dateien enthalten genau den Portalinhalt.
