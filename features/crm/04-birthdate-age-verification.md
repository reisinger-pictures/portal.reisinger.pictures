# Birthdate & Age Verification (CRM)

## Problem
Bei Akt-/Bikini-Shootings ist eine Altersverifikation rechtlich erforderlich. Das Geburtsdatum soll im CRM (Customer) hinterlegt werden können, und das Alter soll in Verträgen/Angeboten automatisch berechnet und angezeigt werden.

## Data Model

### Customer (CRM)
| Column | Type | Constraints |
|--------|------|-------------|
| `birthdate` | `date` | nullable |

- `birthdate` ist ein reines CRM-Feld auf dem Customer-Model
- Keine Speicherung auf User/Contract/ContractSigner
- Alter wird **stets zur Laufzeit berechnet** (birthdate vs. Referenzdatum), nie gespeichert

### Age Calculation
```php
// Alter in Jahren zum Referenzdatum
$age = $birthdate->diffInYears($referenceDate);
```

- Referenzdatum: `Vertragsdatum` (contract.created_at / closes_at) oder `Leistungsdatum`
- Bei online-signierten Verträgen: `signed_at` des Signers

## API

### Customer Resource (CustomerResource)
Erweiterung um:
```json
{
  "id": "...",
  "name": "...",
  "birthdate": "2000-03-15",
  ...
}
```

### Customer Controller
- `birthdate` in `store`/`update` Validation: `nullable|date|before:today|before:-10years`
- Mindestalter 10 Jahre (Plausibilitätsprüfung)

## Frontend

### CustomerModal
- Neues Feld "Geburtsdatum" (`<input type="date">`)
- Optional, kein `required`
- Zod-Schema: `z.string().optional()`

## Verträge / Angebote

### Contract PDF (`pdf/contract_signatures.blade.php`)
- Wenn `billing_details.birthdate` gesetzt ist: berechnetes Alter anzeigen
- Position: neben Name/Adresse des Vertragspartners
- Format: "Alter: 25 Jahre (geb. 15.03.2000)"

### Online Sign View (`ContractSignView.tsx`)
- Wenn `contract.billing_details.birthdate` gesetzt ist: Alter berechnen und anzeigen
- Position: im billing-details Abschnitt
- Referenzdatum: aktuelles Datum (zum Signierzeitpunkt)

## Migration
- V026: `ALTER TABLE customers ADD birthdate DATE NULL`

## Security / Compliance
- Keine Speicherung des Alters — nur live berechnet
- birthdate unterliegt DSGVO (Löschfristen wie andere CRM-Daten)

## OCR-Altersnachweis im Vertrag (#344)

* Die Altersprüfung aus einem hochgeladenen Ausweis ist eine **Heuristik und keine rechtsbindliche Altersprüfung**. `ContractIdentityVerificationService` nutzt ausschließlich die lokalen Dienste `EaReceiptOcrService::inspectImage()/inspectPdf()` (Tesseract `deu`, Poppler) und speichert kein Geburtsdatum, keinen OCR-Rohtext und keine Bilddaten in der Datenbank. Das Dokument ist von einer berechtigten Person manuell zu prüfen; die UI zeigt diesen Hinweis wörtlich an.
* Geburtsdatumskandidaten: `TT.MM.JJJJ`, `TT-MM-JJJJ`, `TT.MM.JJ` und MRZ-Felder `YYMMDD` (Prüfziffer wird geprüft, wenn vorhanden). Ein erkanntes Ablaufdatum (MRZ oder beschriftet) schließt Kandidaten ab diesem Zeitpunkt aus. Gewählt wird der früheste Kandidat, der zum Upload-Zeitpunkt ein Alter zwischen 18 und 120 Jahren ergibt. Fehlt ein plausibles Datum, gilt `birthdate_invalid`; liegen nur Daten unter 18 vor, gilt `underage`.
* Ein Nachweis gilt für die Signatur nur, wenn er zum Signer gehört, `verified` ist und `checked_at` höchstens `ContractIdentityVerificationService::VALID_FOR_HOURS = 24` Stunden zurückliegt. Nach Ablauf ist erneut hochzuladen; der Server prüft das im Sign-Transaktionsblock, der Frontend-Button ist nur UX. Die 24 Stunden sind eine technische Aktualitätsgrenze des Nachweises, keine Änderung der CRM-Regel, dass das Alter zur Laufzeit berechnet wird.
* Ein Altersnachweis aus `ModelProfile.answers` wird nicht übernommen: zwischen Signer und Modellprofil fehlt der belastbare Identitätslink; Raten über E-Mail, Rolle oder Künstlername ist verboten. Offene Entscheidung: Issue #351 (`decision-needed`).
