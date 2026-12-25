# Birthdate & Age Verification (CRM)

## Problem
Bei Akt-/Bikini-Shootings ist eine Altersverifikation rechtlich erforderlich. Das Geburtsdatum soll im CRM (Customer) hinterlegt werden können, und das Alter soll in Verträgen/Angeboten automatisch berechnet und angezeigt werden.

## Data Model

### Customer (CRM)
| Column | Type | Constraints |
|--------|------|-------------|
| `birthdate` | `date` | nullable |
| `identity_document_path` | `string(512)` | nullable, verschlüsselt, `$hidden` (#351) |
| `identity_document_sha256` | `string(64)` | nullable (#351) |
| `identity_document_uploaded_at` | `timestamp(6)` | nullable (#351) |

- `birthdate` ist ein reines CRM-Feld auf dem Customer-Model
- Keine Speicherung auf User/Contract/ContractSigner
- Alter wird **stets zur Laufzeit berechnet** (birthdate vs. Referenzdatum), nie gespeichert
- Ein optionales Ausweisdokument liegt verschlüsselt auf der privaten `local`-Disk; der Pfad erscheint in keiner API-Antwort (`CustomerResource` liefert nur `has_identity_document` und `has_model_age_proof`)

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
  "is_model": false,
  "has_identity_document": true,
  "has_model_age_proof": false,
  ...
}
```

### Customer Controller
- `birthdate` in `store`/`update` Validation: `nullable|date|before:today|before:-10years`
- Mindestalter 10 Jahre (Plausibilitätsprüfung)
- `POST /api/management/customers/{id}/identity-document` (Multipart, max. 10 MiB, `jpg|jpeg|png|webp|pdf`) speichert das Dokument verschlüsselt über `ModelFileStore::storeUpload()` und ersetzt eine vorhandene Datei erst nach erfolgreichem Commit; die Route ist marken-isoliert und in `ProtectApiMutations` als Multipart-Pfad registriert (#351).

## Ausweis-Vorschau und -Download (#354)

* **Route:** `GET /api/management/customers/{id}/identity-document` im bestehenden `super_admin`-Block (neben dem Upload), optional `?download=1`. Es gibt **keinen** öffentlichen Endpunkt und keine neue Tenant-Exposition.
* **Autorisierung und Marken-Isolation:** `auth:api` + `super_admin`; der Customer wird mit `BrandRegistry::currentOrDefault()->value` und `whereKey($id)` gesucht. Fehlt der Kunde, das Dokument oder die Datei auf der privaten Disk: 404 als JSON mit festem deutschem Text. Ein Dokument einer anderen Marke ist damit nicht erreichbar.
* **Auslieferung:** `ModelFileStore::streamDecrypted()` schreibt chunkweise in die Response; die Datei wird nie vollständig in den Speicher geladen. `Content-Type` aus der gespeicherten Endung (`image/jpeg|image/png|image/webp|application/pdf`, unbekannte Endung `application/octet-stream`), `Content-Disposition: inline` bzw. `attachment; filename="ausweis.<ext>"` mit festem, sicherem Dateinamen, `Cache-Control: private, no-store` und `X-Content-Type-Options: nosniff`. Ein Lesefehler während des Streams wird generisch geloggt, nie als Pfad in die Antwort geschrieben.
* **Kein Pfad in JSON:** `CustomerResource` liefert weiterhin nur `has_identity_document` / `has_model_age_proof`; auch die Download-Antwort enthält keinen `storage_path`, weder in Headern noch im Body.
* **CSP-Grenze:** `img-src 'self' data: https:` enthält **kein** `blob:`. Bild-Vorschauen sind daher `data:`-URLs (`FileReader` für lokale Dateien, Blob→Data-URL für ausgelieferte Dokumente); PDF-Vorschauen laufen über `<iframe src=blob:…>` (`frame-src` erlaubt `blob:`), Downloads über `blob:`-Anker. Objekt-URLs werden beim Ersetzen, Schließen und Unmount widerrufen. Es gibt keinen `<img src=blob:…>`-Pfad.
* **Frontend:** `downloadCustomerIdentityDocument(id, download)` nutzt `apiDownload` mit `Accept: image/*,application/pdf` und liefert Blob + serverseitigen Dateinamen. Der Admin-Dialog zeigt nach dem Upload und bei `has_identity_document` „Ausweis ansehen" und „Herunterladen"; der öffentliche Sign-Flow zeigt nur die lokale Vorschau der ausgewählten Datei. Die OCR-Heuristik des Sign-Flows bleibt unverändert; die Ausweis-Seite im Vertrags-PDF wird in [#355](#ausweisbild-im-finalen-vertrags-pdf-355) beschrieben.

#### Verifikationsmatrix #354

| Verhalten | Testnachweis |
|---|---|
| Authentifizierung, Marken-Isolation, fehlendes Dokument | `CustomerIdentityDocumentTest::test_delivery_requires_authentication`, `::test_delivery_of_a_foreign_brand_document_is_not_found`, `::test_customer_without_a_document_has_nothing_to_deliver` |
| Inline-Bytes, MIME und sichere Header | `CustomerIdentityDocumentTest::test_super_admin_receives_a_stored_image_inline_with_safe_headers`, `::test_download_flag_returns_an_attachment` |
| Kein Pfad in der Antwort | `CustomerIdentityDocumentTest::test_delivery_never_leaks_the_storage_path` |
| Data-URL/PDF-Klassifikation und sicherer Dateiname | `identityDocumentPreview.test.ts` |
| Admin-Vorschau/Download und lokale Vorschau im Sign-Flow | `CustomerModalIdentityDocument.test.tsx`, `ContractIdentityUpload.preview.test.tsx`, `contracts-identity-document.spec.ts` |

## Frontend

### CustomerModal
- Neues Feld "Geburtsdatum" als deutsches Textfeld `TT.MM.JJJJ`; die Anzeige ist deutsch, der Formular-/API-Wert bleibt ISO `YYYY-MM-DD` (`germanDateInput.ts`). Das native `type="date"` entfällt, weil sein Anzeigeformat der Browser-Locale folgt und im deutschen UI `05/15/1995` zeigte.
- Optional, kein `required`
- Zod-Schema: `z.string().refine(value => value === '' || isValidIsoDate(value), …).optional()`; unmögliche Kalenderdaten (z. B. `31.02.1995`) werden lokal mit deutscher Meldung abgelehnt, gültige deutsche Eingaben vor dem Submit nach ISO konvertiert.

### Kundenliste (`ManagementCustomersView.tsx`)
- Primärzeile der Spalte „Name / Firma": `company`, wenn gesetzt, sonst `name`; ein fehlender Firmenname erzeugt keinen Platzhalter (`-`).
- Zweitzeile (klein): bei gesetzter Firma ausschließlich der `name` (Geburtsdatum/Alter sind Privatperson-Daten und werden bei Firmen nicht angezeigt, auch nicht wenn ein `birthdate` gespeichert ist). Bei einer Privatperson das zur Laufzeit berechnete Alter mit Geburtsdatum in Klammern (`<n> Jahre (TT.MM.JJJJ)`), oder ein einzelner Strich (`-`) als einziger Fallback, wenn kein gültiges `birthdate` hinterlegt ist.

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

* Die Altersprüfung aus einem hochgeladenen Ausweis ist eine **Heuristik und keine rechtsbindliche Altersprüfung**. `ContractIdentityVerificationService` nutzt ausschließlich die lokalen Dienste `EaReceiptOcrService::inspectImage()/inspectPdf()` (Tesseract `deu` mit gepinntem `tessdata_best`-Modell, GD-Vorverarbeitung mit begrenzter Vergrößerung kleiner Raster nach [D-82](../infrastructure/01-deployment.md#d-82-tesseract-deu-is-approved-for-the-deployment-image), Poppler) und speichert kein Geburtsdatum, keinen OCR-Rohtext und keine Bilddaten in der Datenbank. Das Dokument ist von einer berechtigten Person manuell zu prüfen; die UI zeigt diesen Hinweis wörtlich an.
* Geburtsdatumskandidaten: tag-first `TT.MM.JJJJ`, `TT-MM-JJJJ`, `TT/MM/JJJJ`, `TT.MM.JJ` und `TT/MM/YY` (Trennzeichen `.`, `-`, `/` mit optionalen Leerzeichen), ISO-Jahresfirst `JJJJ-MM-DD`, `JJJJ/MM/DD`, `JJJJ.MM.DD` (optional mit Leerzeichen), deutsche/englische Monatsnamen und -abkürzungen (`31. Dezember 1999`, `31 DEZ 1999`, `31 December 1999`, `31 Dec 1999`; optionaler Punkt nach dem Tag) sowie MRZ-Felder `YYMMDD` (Prüfziffer wird geprüft, wenn vorhanden); validiert per `checkdate`. Ein erkanntes Ablaufdatum (MRZ oder beschriftet, ebenfalls mit `/` und optionalen Leerzeichen) schließt Kandidaten ab diesem Zeitpunkt aus. Gewählt wird der früheste Kandidat, der zum Upload-Zeitpunkt ein Alter zwischen 18 und 120 Jahren ergibt. Fehlt ein plausibles Datum, gilt `birthdate_invalid`; liegen nur Daten unter 18 vor, gilt `underage`.
* Ein Nachweis gilt für die Signatur nur, wenn er zum Signer gehört, `verified` ist und `checked_at` höchstens `ContractIdentityVerificationService::VALID_FOR_HOURS = 24` Stunden zurückliegt. Nach Ablauf ist erneut hochzuladen; der Server prüft das im Sign-Transaktionsblock, der Frontend-Button ist nur UX. Die 24 Stunden sind eine technische Aktualitätsgrenze des Nachweises, keine Änderung der CRM-Regel, dass das Alter zur Laufzeit berechnet wird.
* Ein Altersnachweis aus `ModelProfile.answers` wird nicht übernommen: zwischen Signer und Modellprofil fehlt der belastbare Identitätslink; Raten über E-Mail, Rolle oder Künstlername ist verboten. Die ausdrückliche Übernahme eines hinterlegten Dokuments regelt #351 unten — sie ist eine Mitarbeiterentscheidung, kein Raten.

## Übernahme aus Profil-/Kundenausweis (#351)

* **Auswahl ist explizit.** Im Vertragseditor wählt der Ersteller bei gesetztem Ausweis-Häkchen optional einen Kunden oder ein Modell über die bestehende CRM-Suche (`GET /api/management/customers?q=`, Meilisearch). `contracts.identity_document_source_customer_id` ist ein nullable UUID-FK auf `customers` (`nullOnDelete`); die Auswahl wird serverseitig auf die aktive Marke geprüft. Der Signer selbst wird nie über E-Mail, Rolle oder Name geraten.
* **Dokumentquelle.** Bevorzugt wird `model_profiles.age_proof_path` des gewählten Kunden, sonst `customers.identity_document_path`. Beide Dateien liegen verschlüsselt auf der privaten `local`-Disk; `ModelFileStore::getDecrypted()` liest sie nur im Serverprozess.
* **Erneute OCR-Prüfung ist Pflicht.** `ContractIdentityTakeoverService::takeOver()` läuft im Sign-Pfad innerhalb des Sign-Locks und der Signatur-Transaktion, nach allen Ablehnungsprüfungen. Er entschlüsselt das Quell-Dokument, erkennt den MIME-Typ und ruft `ContractIdentityVerificationService::verify()` mit dem **Namen des Unterzeichners** auf. Nur ein frisches `verified`-Ergebnis erzeugt eine normale `contract_identity_documents`-Zeile; die bestehende `hasValidDocument()`-Sperre bleibt die Autorität. Ein Namens-Mismatch, ein unlesbares Dokument oder eine markenfremde Quelle erzeugt **keine** Zeile und keine Datei; der Signer muss selbst hochladen.
* **Transaktionsgrenze.** Die Übernahme läuft unter dem Sign-Lock in derselben Transaktion wie die Unterschrift; ein abgelehnter Sign hinterlässt weder Zeile noch verschlüsselte Datei, und ein paralleler Sign erzeugt kein zweites Dokument. Abgelaufene übernommene Zeilen entsperren ohne neue Übernahme nicht (24 h).
* **Provenienz und Aufbewahrung.** Die übernommene Zeile trägt `source = profile_age_proof|customer_document` und `source_customer_id`; der verschlüsselte Klartext wird unter `contracts/{brand}/{contract}/identity/{documentId}.{ext}` neu gebunden (`BoundFileEncryption`), nicht verlinkt. Ein bereits gültiges Dokument des Signers wird nicht dupliziert. Invalidierung, 24-Stunden-Fenster, PDF-Audit und Löschroutine gelten unverändert.
* **Sign-Payload.** `GET /api/contracts/sign/{personalToken}` liefert `contract.identity_document_on_file` als Boolesches Anzeigefeld, wenn die gewählte Quelle aktuell ein Dokument hat. Es enthält weder Pfad noch Kunden-ID oder Namen; die Sign-UI lässt die Unterschrift damit zu und weist auf die erneute Prüfung hin. Die serverseitige 422-Sperre bleibt unverändert.
* **Schema-/Backfill-/Rollback-Entscheidung V103.** Additiv: `customers.identity_document_path|_sha256|_uploaded_at`, `contracts.identity_document_source_customer_id` und `contract_identity_documents.source|source_customer_id`. Alle Spalten nullable bzw. mit Default `signer_upload`; `Schema::hasTable`/`hasColumn`-Guards, **kein Backfill**, `down()` leer. Bestehende Kunden und Verträge bleiben ohne Quelle und ohne Dokument. Die Frontier steht in [`../tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md) AD-2.

#### Verifikationsmatrix #351

| Verhalten | Testnachweis |
|---|---|
| Verschlüsselter Upload, nur Flags in der Antwort | `CustomerIdentityDocumentTest::test_upload_stores_an_encrypted_document_and_exposes_only_flags` |
| Marken-Isolation und MIME-Grenze | `CustomerIdentityDocumentTest::test_foreign_brand_customer_is_not_found`, `::test_invalid_mime_is_rejected_without_storage` |
| Ersetzen löscht die alte Datei erst nach Commit | `CustomerIdentityDocumentTest::test_replacing_the_document_removes_the_previous_encrypted_file` |
| Profil-Dokument entsperrt nach erneuter OCR | `ContractIdentityTakeoverTest::test_a_verified_profile_document_is_taken_over_and_unlocks_signing` |
| Kunden-Dokument als Fallback | `ContractIdentityTakeoverTest::test_a_customer_level_document_is_used_when_the_profile_has_none` |
| Namens-Mismatch erzeugt nichts | `ContractIdentityTakeoverTest::test_the_takeover_still_requires_a_matching_name` |
| Markenfremde Quelle wird ignoriert | `ContractIdentityTakeoverTest::test_a_source_from_another_brand_is_ignored` |
| Keine Duplizierung eines gültigen Dokuments | `ContractIdentityTakeoverTest::test_an_already_verified_signers_document_is_not_duplicated`, `::test_a_second_sign_attempt_does_not_duplicate_the_taken_over_document` |
| Abgelehnter Sign hinterlässt keine Zeile/Datei | `ContractIdentityTakeoverTest::test_a_rejected_sign_leaves_no_takeover_row_or_file` |
| Abgelaufene Zeile ohne neue Übernahme sperrt | `ContractIdentityTakeoverTest::test_an_expired_taken_over_document_does_not_satisfy_the_gate` |
| Sign-Payload nur Boolesches, kein Pfad/Name | `ContractIdentityTakeoverTest::test_the_sign_payload_reports_a_document_on_file_without_exposing_it` |
| UI-Auswahl, Entfernen, Payload | `ManagementContractViewIdentityDocument.test.tsx`, `CustomerModalIdentityDocument.test.tsx`, `ContractSignViewIdentityDocument.test.tsx` |

## Ausweis beim Kunden speichern (#522)

* **Zweck und Entscheidung.** Ein bereits geprüfter Ausweis bleibt beim Kunden hinterlegt und wird bei künftigen Verträgen wiederverwendet, statt ihn erneut hochzuladen (Owner-Entscheidung 2026-12-23). Nur Staff entscheidet das; die öffentliche Sign-Seite bietet es nie an.
* **Management-Aktion.** `POST /api/management/contracts/{contract}/signers/{signer}/customer` (Body `save: true`, optionale Kundenfelder `name`, `email`, `company`, `street`, `zip`, `city`, `country`, `uid`, `birthdate`, `confirm_create_without_email`, `replace_identity_document`) ist `super_admin` vorbehalten und marken-isoliert wie die übrigen Management-Vertragsrouten. Nicht-UUID-Vertrags-/Signer-IDs ergeben 404, ein Signer eines anderen Vertrags 404, ein fremder Brand 403. Nur Kundenparteien sind zulässig (`party_kind = customer`); die Studio-Partei wird mit deutschem 422 abgelehnt und nie als Kunde verknüpft.
* **Nur geprüfte Dokumente.** Verknüpft wird ausschließlich das jüngste `contract_identity_documents` mit `status = verified`, `age_ok = true`, `checked_at` gesetzt und ohne `invalidated_at` desselben Signers/Vertrags. Das 24-Stunden-Fenster ist eine Aktualitätsgrenze für die Signatur, keine Ablauffrist der abgeschlossenen Prüfung; ein für ungültig erklärter Ausweis ist nie wiederverwendbar. Fehlt ein solches Dokument: 422 mit deutschem Text, ohne Kunden-, Datei- oder Audit-Änderung.
* **Zuordnung (nie allein durch Client-Eingabe).** Innerhalb des Brands des Vertrags: Eine bestehende `contract_signers.customer_id` hat Vorrang und wird markengeprüft; zeigt sie auf einen Kunden eines anderen Brands oder ins Leere, folgt 422 `customer_conflict` statt eines stillen Speicherns auf einem anderen Kunden. Ohne Verknüpfung darf eine E-Mail nur dann einen bestehenden Kunden auswählen, wenn sie der normalisierten E-Mail des Signers entspricht; eine abweichende Adresse ergibt 422 `email_mismatch`. Der Abgleich läuft in PHP über `EmailNormalizer` (nicht per SQL `LOWER`, das auf SQLite ASCII-only ist), damit alle Treiber identisch vergleichen; bei Duplikaten (kein Unique-Index auf `customers.email`) gilt zuerst der Kunde mit vorhandenem Ausweis, dann der älteste. Find-or-Create für denselben Brand+Adresse ist auf PostgreSQL per transaction-scoped Advisory Lock serialisiert (SQLite serialisiert Schreiber selbst). Ohne E-Mail wird nie über den Namen zugeordnet: Das Anlegen verlangt `confirm_create_without_email = true`, sonst 422 `confirmation_required` (`confirmation = create_without_email`) mit den gleichnamigen Kunden; die Erfolgsantwort enthält denselben Hinweis. Kunden anderer Brands werden weder gelesen noch geändert.
* **Ersetzen nur bestätigt.** Trägt der Zielkunde bereits eine Kundenkopie, wird sie nie still überschrieben: ohne `replace_identity_document = true` folgt 422 `confirmation_required` mit `confirmation = replace_identity_document` und `existing_document` (Kunden-ID, SHA-256, Upload-Zeitpunkt); erst die ausdrückliche Bestätigung schreibt die neue Kopie. Der Audit zeichnet den ersetzten Stand (Hash und Zeitpunkt) auf.
* **Signer-Verknüpfung.** Ist `contract_signers.customer_id` leer, setzt die Aktion ihn auf den gespeicherten Kunden; eine bestehende Verknüpfung wird nie umgehängt.
* **Kopie statt geteilter Pfad.** Der Vertragsausweis bleibt unverändert unter seinem gebundenen Pfad. Die Bytes werden mit dem Vertragskontext entschlüsselt und als eigene Kundendatei `customer-identity/{customerId}/{zufall}.{ext}` über `ModelFileStore::putEncrypted()` (ungebundene Hülle wie beim CRM-Upload, #351) geschrieben; `identity_document_sha256` (Hash der gespeicherten Bytes) und `identity_document_uploaded_at` werden gesetzt. Eine ersetzte Kundenkopie löscht der durable Cleanup erst nach dem Commit; ein Rollback räumt die neu geschriebene Datei auf. Die Kunden-Schreibvorgänge laufen unter `Customer::withoutSyncingToSearch`; der Scout-Index wird erst nach dem Commit über `CustomerSearchSyncService::defer()` angestoßen (Muster `CustomerController`), damit ein Rollback oder Deadlock-Retry keine Geister-Suchdokumente hinterlässt.
* **Audit.** Zwei `contract_audit_logs`-Zeilen je erfolgreicher Aktion: `customer_saved` (Akteur, Kunde, `customer_created`, `matched_by`, `has_email`, `duplicate_count`, `replaced_identity_document`) und `customer_identity_linked` (Akteur, Kunde, Dokument-ID, Zeitpunkt, `replacement_confirmed`, ersetzter Hash/Zeitpunkt). V114 erweitert dafür den Action-Constraint; bestehende Werte bleiben gültig.
* **Aufbewahrung und Löschung.** Die Kundenkopie folgt der Lebensdauer des CRM-Kunden, nicht der des Vertrags: Sie bleibt für die Wiederverwendung dauerhaft gespeichert und wird bei der DSGVO-Löschung des Kunden über `CustomerObserver` von der privaten Disk entfernt (Löschung auf Antrag wie andere CRM-Daten). Das Prüfergebnis (Status, Flags, Zeitpunkt) bleibt zusätzlich auf der Vertragsdokument-Zeile nachvollziehbar. Es gibt keinen zweiten Dokumentspeicher für Modelle (`model_profiles.age_proof_path` bleibt).
* **Bekannte Aufbewahrungsgrenze.** Eine Ungültigerklärung des Vertragsausweises löscht die Kundenkopie bewusst nicht mit: Der Vertragsvorgang ist dann ungültig, die Kopie ist davon unabhängige Wiederverwendungs-Daten des Kunden. Die Owner-Entscheidung zu #522 deckt eine Änderung dieses Vertrags nicht; Umsetzung und Code-Kommentar in `ContractIdentityInvalidationService` halten die Grenze fest. Eine gezielte, billige Prüfung wäre ein SHA-256-Vergleich (`customers.identity_document_sha256` gegen den invalidierten Dokument-Hash) und bei Gleichheit ein Audit-Hinweis/Flag – nicht implementiert, weil das den Invalidierungsvertrag ändern würde.

#### Verifikationsmatrix #522

| Verhalten | Testnachweis |
|---|---|
| E-Mail-Match im Brand, eigene Kopie, Signer verknüpft | `ContractSignerCustomerSaveTest::test_a_customer_is_matched_by_normalized_email_within_the_brand` |
| E-Mail muss die des Signers sein | `ContractSignerCustomerSaveTest::test_the_saved_email_must_match_the_signer_email`, `::test_a_customer_without_signer_email_cannot_be_matched_by_a_typed_email` |
| Unicode-Normalisierung statt SQL `LOWER` | `ContractSignerCustomerSaveTest::test_email_matching_uses_the_unicode_normalizer_on_every_driver` |
| Ohne E-Mail nur bestätigt, Duplikat-Warnung | `ContractSignerCustomerSaveTest::test_without_email_a_new_customer_is_created_only_after_confirmation_with_a_duplicate_warning` |
| Fremder Brand unberührt | `ContractSignerCustomerSaveTest::test_a_customer_of_another_brand_is_never_touched` |
| Vertragsbrand statt Ambient-Brand | `ContractSignerCustomerSaveTest::test_the_contract_brand_not_the_ambient_brand_selects_the_customer` |
| Bestehende Signer-Verknüpfung hat Vorrang | `ContractSignerCustomerSaveTest::test_an_existing_signer_link_wins_over_the_email` |
| Fremdbrand-Verknüpfung abgelehnt | `ContractSignerCustomerSaveTest::test_a_foreign_brand_signer_link_is_refused` |
| Fotografen-Partei abgelehnt | `ContractSignerCustomerSaveTest::test_a_photographer_party_is_rejected` |
| Nicht-UUID-IDs ergeben 404 | `ContractSignerCustomerSaveTest::test_non_uuid_ids_are_not_found` |
| Nur geprüfte, nicht invalidierte, geprüfte Dokumente | `ContractSignerCustomerSaveTest::test_only_a_verified_document_may_be_linked` |
| Dokument eines anderen Signers wird nicht genutzt | `ContractSignerCustomerSaveTest::test_a_document_of_another_signer_is_not_used` |
| Unlesbares Dokument abgelehnt | `ContractSignerCustomerSaveTest::test_an_unreadable_document_is_rejected` |
| Kundenkopie überlebt das Vertragsdokument | `ContractSignerCustomerSaveTest::test_the_customer_copy_survives_the_contract_document` |
| Kein Pfad in der Antwort | `ContractSignerCustomerSaveTest::test_the_response_never_leaks_a_storage_path` |
| Audit-Zeilen für Speichern und Verknüpfen | `ContractSignerCustomerSaveTest::test_the_save_is_audited_with_customer_and_document_ids` |
| Ersetzen nur bestätigt, Audit des Altstands, Cleanup nach Commit | `ContractSignerCustomerSaveTest::test_replacing_an_existing_document_requires_confirmation_and_is_audited` |
| Rollback räumt die geschriebene Kopie auf | `ContractSignerCustomerSaveTest::test_a_rollback_removes_the_written_copy` |
| Scout-Sync erst nach dem Commit | `ContractSignerCustomerSaveTest::test_customer_search_sync_is_deferred_until_after_the_commit` |
| Rollen- und Marken-Isolation | `ContractSignerCustomerSaveTest::test_roles_and_brand_isolation_are_enforced`, `::test_an_unbranded_super_admin_may_save` |
| UI: Häkchen nur bei geprüftem Ausweis/Kundenpartei, Duplikat- und Ersetzen-Warnung, Erfolgszustand | `ContractIdentityCustomerSave.test.tsx` |
| E2E: Panel nur für Kundenpartei, Ersetzen-Bestätigung, Erfolgszustand | `contracts-identity-customer-save.spec.ts` |

## Ausweisbild im finalen Vertrags-PDF (#355)

* Nach dem Abschluss trägt `pdf.contract_signatures` (Management-Archivfassung; Mail-Empfänger siehe Empfängerregel unten) je unterzeichnetem Signer mit einem Ausweisdokument des Vertrags **eine gemeinsame Seite** „Ausweisprüfung" mit Audit-Block: Unterzeichner (Name, E-Mail, Rollen), Erkennungsergebnis, Prüfverfahren (automatische OCR-Heuristik), Zeitpunkt der Prüfung, Name- und Altersflag sowie bei einer Ungültigerklärung Datum, deutscher Grund und der Akteur. Der Audit-Block selbst enthält keine Bilddaten, keinen `storage_path`, keinen OCR-Rohtext und kein Geburtsdatum (#346).
* Der Warnhinweis steht wörtlich auf jeder Ausweis-Seite: „OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen." Derselbe Wortlaut steht im Fließtext der Close-Mail (wenn `identity_document_required` gesetzt ist) und immer in der Resign-Anfrage (#367).
* Ist `contracts.identity_document_required` gesetzt und besitzt der Signer ein Dokument, steht das Ausweisbild **auf derselben Seite** unter der Unterüberschrift „Ausweisdokument", nicht auf einer zweiten Seite (#364). Die Zeile unter der Unterüberschrift nennt Unterzeichner und E-Mail und bettet das Bild als JPEG-Daten-URI ein; die Darstellung ist auf 360 px Höhe und 660 px Breite begrenzt (nie vergrößert), damit auch die längste Audit-Tabelle (inkl. Ungültigerklärung) mit dem Bild auf eine A4-Seite passt. Nachweis: `ContractPdfServiceTest::test_invalidated_identity_audit_with_image_adds_exactly_one_pdf_page`. Das gilt für Signer-Uploads und explizit übernommene Kunden-/Modelldokumente gleichermaßen, da beide als `contract_identity_documents`-Zeile mit verschlüsselter Datei enden. Liegt nur ein Audit oder nur ein Bild vor, bleibt es bei genau einer Seite.
* **Empfängerregel (#355; Mail-Verteilung seit 2026-12-13 superseded):** Der Management-Download bleibt die vollständige Archivfassung mit allen Ausweis-Seiten aller unterzeichnenden Signer. Dass jede Abschluss-E-Mail dieselbe vollständige Fassung an jeden Signer und die Rechnungsadresse erhält, ist durch die DSGVO-Datenminimierung ersetzt: `ContractPdfService::generate($contract, $recipientEmail)` (oder mit dem Signer-Modell) filtert die Ausweis-Seiten (Audit + Bild) für Mails auf die eigene Seite des Empfängers; eine Rechnungsadresse, die kein Signer ist, erhält keine Ausweis-Seite. `ContractClosedMail` übergibt seine Empfängeradresse als Filter. Signerliste und Vertragstext bleiben für jeden Abschluss-Mail-Empfänger vollständig. Damit gilt die recipient-spezifische Filterung aus #346 wieder für den Mailversand; die Management-Archivfassung bleibt unverändert vollständig. Die **Signaturbestätigung** an den Unterzeichner ist strenger empfängerspezifisch: `ContractSignatureConfirmationMail::build()` übergibt die E-Mail des adressierten Signers mit `scopeSignersToRecipient: true`, sodass die angehängte PDF zusätzlich zur eigenen Ausweis-Seite nur die eigene Unterschriftenzeile und das eigene Prüfprotokoll enthält und Mitunterzeichner weder mit Namen noch mit E-Mail, Audit oder Ausweis-Seite offenlegt.
* **Bildverarbeitung:** Das Original bleibt verschlüsselt auf der privaten `local`-Disk unverändert. `ContractIdentityImageService` liest es im Serverprozess (bei `BoundFileEncryption`-Umschlag nur mit passendem Marken-/Dokumentenkontext), erkennt den MIME-Typ und skaliert das Raster auf höchstens 1600 px lange Kante. Bei PDF-Quellen wird die erste Seite mit `pdftoppm` in einem frischen 0700-Unterverzeichnis des konfigurierten, von `CleanupTempFiles` geswepten App-Temp-Bereichs gerastert und im `finally` zusammen mit dem Präfix entfernt — kein lesbares Zwischenbild in global `/tmp`. Die Ausgabe wird immer als **JPEG mit Qualität 80** neu kodiert; EXIF/Metadaten entfallen, Transparenz wird weiß gefüllt. In das PDF gelangt ausschließlich dieses komprimierte Raster — kein `storage_path`, kein OCR-Rohtext, kein Geburtsdatum und keine Originaldatei. Es gibt keinen neuen öffentlichen Ausweis-Endpunkt und keine separate Kopie oder Frist: die Aufbewahrung folgt dem Vertrags-PDF.
* **Fail-closed:** Kann ein vorhandenes erforderliches Dokument nicht entschlüsselt, dekodiert oder komprimiert werden, wird kein Bild eingebettet und kein stilles Basis-PDF ausgeliefert: Die Seite erscheint mit dem sichtbaren deutschen Hinweis „Das Ausweisbild konnte nicht in das PDF eingebettet werden — bitte das Dokument manuell prüfen." Die PDF-Erzeugung selbst bleibt intakt. Markenfremde Dokumente werden weder gelesen noch eingebunden.

#### Verifikationsmatrix #355

| Verhalten | Testnachweis |
|---|---|
| Seite nur bei Ausweispflicht und vorhandenem Dokument; sichtbarer Fehlerhinweis | `ContractIdentityPdfTest::test_the_identity_image_page_appears_only_when_required_and_a_document_exists`, `::test_a_missing_document_fails_closed_without_breaking_pdf_generation` |
| Management-Archiv vollständig; Mail-PDF nur eigene Ausweis-Seite, Billing ohne Ausweis-Seite (#355-Minimierung seit 2026-12-13) | `ContractIdentityPdfTest::test_the_management_pdf_is_complete_and_stable_without_a_recipient`, `::test_a_recipient_pdf_contains_only_the_recipients_identity_page`, `ContractPdfServiceTest::test_recipient_filter_keeps_only_the_recipients_identity_pages_and_management_stays_complete`, `ContractClosedMailRecipientTest::test_every_recipient_gets_a_pdf_filtered_to_their_own_identity_pages`, `ContractClosedMailTest::test_the_pdf_is_generated_with_the_recipient_filter` |
| Signaturbestätigung nur mit eigener Unterschrift, Audit- und Ausweis-Seite (keine Mitunterzeichner) | `ContractIdentityPdfTest::test_a_recipient_scoped_confirmation_pdf_carries_no_co_signer_signature_audit_or_identity_page` |
| Signer ohne E-Mail-Adresse wird per Signer-ID gescoped (eigene Zeile, Parteienblock, Audit und Ausweis-Seite) | `ContractIdentityPdfTest::test_a_signer_without_email_is_scoped_by_signer_id` |
| Audit-Block, Warnhinweis, kein `storage_path` im HTML | `ContractPdfServiceTest::test_identity_page_renders_audit_block_warning_and_no_storage_path` |
| Audit und Bild auf einer Seite, keine zweite Ausweisseite | `ContractPdfServiceTest::test_identity_audit_and_image_share_one_page`, `::test_pdf_view_data_pairs_the_identity_audit_with_its_image`, `::test_invalidated_identity_audit_with_image_adds_exactly_one_pdf_page` |
| Alle Signer im Management-PDF | `ContractPdfServiceTest::test_pdf_view_data_carries_the_identity_audit_of_signed_signers` |
| JPEG-Kodierung, max. 1600 px, keine Metadaten/Pfad, Original unverändert, kein Klartext auf Disk | `ContractIdentityPdfTest::test_a_raster_document_is_downscaled_and_encoded_as_jpeg_without_metadata` |
| PDF-Quelle wird als JPEG von der ersten Seite gerastert | `ContractIdentityPdfTest::test_a_pdf_identity_document_is_rasterised_from_its_first_page` |
| Echtes DomPDF-Dokument enthält ein JPEG, keinen Pfad | `ContractIdentityPdfTest::test_a_real_pdf_embeds_the_identity_jpeg_without_the_storage_path` |
| Temporäres PDF-Raster privat (0700) und restlos aufgeräumt | `ContractIdentityPdfTest::test_pdf_rasterisation_uses_a_private_directory_and_leaves_no_raster_behind` |
| Korruptes Dokument fails closed ohne Klartext im PDF | `ContractIdentityPdfTest::test_a_corrupt_document_fails_closed_without_embedding_plaintext` |
| Marken-Isolation | `ContractIdentityPdfTest::test_a_document_from_another_brand_is_never_embedded`, `ContractPdfServiceTest::test_foreign_brand_identity_document_is_not_rendered` |
