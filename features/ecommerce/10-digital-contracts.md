---
domain: ecommerce
topic: digital-contracts
status: implemented
---

# Technical Concept: Digital Contracts & Signatures

## 1. Legal Framework & Audit Trail (SES / Clickwrap)
Das System implementiert eine Einfache Elektronische Signatur (EES / SES) via Clickwrap-Verfahren.
Da ein Vertrag mehrere Unterzeichner haben kann, wird der Audit-Trail pro Unterzeichner geführt.
Die `contract_audit_logs` protokollieren:
* **opened:** Unterzeichner öffnet den Link (erfasst IP-Adresse, User-Agent, Timestamp).
* **heartbeat:** Erfolgreiche Content-Abrufe während einer aktiven Signaturphase werden als Leseaktivität protokolliert; ein eigener per-personal-token Rate-Limiter begrenzt Polling und gedrosselte Requests erzeugen keinen Heartbeat.
* **signed:** Unterzeichner stimmt zu (erfasst finale IP, User-Agent, Timestamp und die am Unterzeichner gespeicherten Rollen).
* **modified:** Vertrag wurde im `active`-Status durch Admin bearbeitet (kein Signer-Bezug, erfasst Admin-IP).
* **Ausweis-Schalter:** Die Umstellung auf einem aktiven Vertrag erzeugt denselben `modified`-Eintrag wie andere Admin-Änderungen (kein Signer-Bezug, erfasst Admin-IP). `action` ist ein DB-Enum mit Check-Constraint (`opened`, `heartbeat`, `signed`, `modified`, `page_exit`, seit #345 zusätzlich `identity_invalidated` und `resign_deadline_restarted`); ohne eigene Änderung gibt es keine gespeicherte Ein/Aus-Richtung — der gespeicherte Wert selbst steht in `contracts`.

## 2. Multi-Signer & Signing Periods
Verträge sind nicht mehr strikt 1:1, sondern 1:n (Vertrag zu Unterzeichnern).
* **Signing Period:** Ein Vertrag hat einen Zustand (Draft, Active, Closed, Cancelled). Unterschriften können nur im `Active`-Zustand abgegeben werden. Die Periode kann manuell oder durch ein `closes_at` Datum beendet werden.
* **Feste Parteirollen (seit #508):** Der Ersteller des Vertrags ist die Fotografen-Partei und trägt die Rolle `Fotograf`; jede andere Partei (direkt eingeladen, per Join-Link oder über eine Vorlagen-Instanz) ist `Kunde`. Die Rolle wird serverseitig vergeben; `contract_signers.party_kind` speichert `photographer|customer`, `customer_id` verknüpft eine aus dem CRM angelegte Partei (nullable, `nullOnDelete`). Es gibt keine Rollenauswahl mehr in der Verwaltung oder auf der Beitrittsseite.
* **Legacy-Rollen:** `contracts.available_roles`, `contracts.allow_multiple_roles_per_signer` und `contract_signers.roles` bleiben für bestehende Zeilen unverändert gespeichert und lesbar (PDF, Historie, Sign-Seite). Aufrufer-Eingaben werden ignoriert; für **neue** Zeilen schreibt das Portal feste Werte: neue Verträge `available_roles = ['Fotograf', 'Kunde']` (die Spalte ist NOT NULL), neue Unterzeichner `roles = ['Fotograf']` (Ersteller) bzw. `['Kunde']` (alle anderen), Vorlagen-Instanzen kopieren die Felder der Vorlage. Bestehende Werte werden nie umgeschrieben. Für Zeilen ohne `party_kind` leitet `ContractSigner::partyKind()` die Partei aus den gespeicherten Rollen ab (Studio-Synonyme → Fotograf, sonst Kunde).
* **Join-Link vs. Direct-Link:** Unterzeichner können entweder vom Fotografen explizit eingeladen werden (Direct-Link) oder über einen generischen Join-Link selbst beitreten, ihre Daten angeben und unterschreiben (ideal für Fotowalks/Gruppen-TFP). Der Direct-Link ist seit 2026-12-22 umgesetzt: `POST /api/management/contracts/{id}/signers` legt eine Partei aus einem CRM-Kunden an, `.../signers/self` den angemeldeten Benutzer; jede Partei erhält einen eigenen persönlichen Signaturlink (`.../contracts/sign/{personal_token}`), der per `.../signers/{signer_id}/link` erneut gelesen werden kann (Super-Admin, Bearer-Credential, nie in Logs oder Audit). Die E-Mail-Adresse ist optional (V112: `contract_signers.email` und `normalized_email` nullable; der Unique-Index `(join_scope_key, normalized_email)` erlaubt viele NULLs), und die Zustellart `delivery` (`email`/`link`) wird am Unterzeichner gespeichert. Ohne Angabe gilt E-Mail bei vorhandener Adresse, sonst Link; eine explizite Wahl gewinnt. Im Portal wird bei `delivery=email` die Einladungsmail (`ContractSignerInvitationMail`) in derselben Transaktion gequeued, bei `link` nicht; über MCP wird nie eine Mail gequeued (D-140), dort wird nur die Zustellart gespeichert. Der generische Join-Link bleibt für unbekannte Parteien. Beim Anlegen eines direkten Vertrags wird der Ersteller implizit als Fotografen-Partei angelegt (Rolle `Fotograf`, `party_kind=photographer`); Vorlagen sind ausgenommen, weil ihr Signer-Scope erst je Instanz entsteht. Weitere Parteien sind nur möglich, solange nicht alle unterschrieben haben (danach ist der Vertrag endgültig) und nicht auf einer Vorlagen-Instanz, die bereits einen Unterzeichner hat (sie schließt nach der ersten Unterschrift).
* **Vertragsparteien im PDF:** Der Abschnitt „Vertragsparteien" wird aus den Portaldaten gerendert (Rechnungsempfänger aus `billing_details`, Unterzeichner aus `contract_signers`), nicht aus dem editierbaren Vertragstext. Die Parteiendaten stammen damit immer aus derselben Quelle wie der Signaturstand; eine zweite Snapshot-Spalte gibt es nicht.

### Ausweisdokument-Schalter (Issue #343)

* `contracts.identity_document_required` ist ein pro Vertrag/Vorlage gesetzter Boolean mit Default `false` und das **einzige** Signal für die Ausweispflicht vor der Online-Unterschrift. Es gibt **keinen automatischen Default** aus Profil, Order, Galerie oder Shooting-Kategorie. Das Vertragsformular leitet ebenfalls nichts ab: `shooting_categories` wird vom Backend nicht geliefert, und der frühere, nur bei explizit vorhandener Kategorie sichtbare Hinweis ist mit #352 entfernt (Owner-Entscheidung 2026-12-08: der Editor kennt die Shooting-Kategorie nicht; der Ersteller setzt das Häkchen bewusst, es wird am Vertrag persistiert und blockiert dann den Sign-Flow nach #344). Die Kategorien `akt`/`boudoir` liegen ausschließlich in den verschlüsselten `ModelProfile.answers`.
* Store/Update akzeptieren das Feld als `boolean`; der Vertragseditor sendet es bei jedem Speichern. Eine Änderung auf einem aktiven Vertrag wird über `ContractAuditService::log()` mit dem bestehenden `modified`-Action-Wert protokolliert (siehe §1) und folgt denselben Grenzen wie jede andere Inhaltsänderung: erlaubt bis zum Ende der Signaturperiode und bis alle Parteien unterschrieben haben; danach macht sie abgegebene Unterschriften ungültig (siehe „Bearbeiten nach Unterschriften").
* Eine Änderung nach abgegebenen Unterschriften ist seit 2026-12-22 kein 422 mehr: der Vertrag wird bearbeitet, alle signierten Parteien werden zurückgesetzt, die 48-Stunden-Frist startet und jede betroffene Partei erhält die Re-Sign-Mail. Der gespeicherte Wert ändert sich also; es gibt keine stille Sperre mehr, aber auch keine stille Ungültigmachung.
* `GET /api/contracts/sign/{personalToken}` liefert das Flag in `contract.identity_document_required` als Anzeige; die **autoritative** Sperre steht seit #344 im Sign-Endpunkt und nicht im Payload. Die Migration V100 ist additiv, hat keinen Backfill und ein leeres `down()`; bestehende Verträge bleiben aus.

### Ausweisdokument: Upload, lokales OCR und Sign-Sperre (#344)

Die Signieransicht bietet immer sichtbare, beschriftete Einstiege für den
Datei-Picker und die Kamera; beide verwenden dieselbe Vorschau-, Größen- und
Upload-Prüfung. Auf Mobilgeräten ist der Picker-/Kamera-Button der primäre Weg
und hat mindestens 44 px Tap-Höhe. Kunden-Ausweis, Model-Altersnachweis und
Vertrags-Ausweis verwenden dieselbe Frontend-Accept-/10-MiB-Regel
(`identityDocumentRules.ts`) sowie die Backend-Regel
`IdentityDocumentRules`. Ihre Metadaten und Verschlüsselungshüllen bleiben
getrennt: `ModelFileStore` und `BoundFileEncryption` sind nicht austauschbar.

* `contracts.identity_document_required = true` ist eine harte, **serverseitige** Sign-Bedingung. `ContractJoinController::sign()` prüft innerhalb des Signatur-Transaktionsblocks nach Signer-Lock, Verfügbarkeit und Content-Version, aber vor dem Status-Update: `ContractIdentityVerificationService::hasValidDocument($lockedSigner)` muss eine `verified`-Zeile mit `checked_at >= now() - ContractIdentityVerificationService::VALID_FOR_HOURS` (24 Stunden) finden. Andernfalls HTTP **422** mit `Ohne gültigen Ausweis ist keine Unterschrift möglich. Bitte laden Sie zuerst ein Ausweisdokument hoch.`; der Signer bleibt `joined`, es gibt keinen Audit-Eintrag und keine Mail. Ein deaktivierter Frontend-Button ist nur UX und nie die Autorität. Ohne Flag bleibt der Sign-Ablauf unverändert.
* `POST /api/contracts/sign/{personalToken}/identity-document` (`api.contracts.sign.identity-document`, `throttle:20,1`) ist öffentlich und ausschließlich über den persönlichen Token des Signers adressierbar. Unbekannter Token → 404 `Ungültiger persönlicher Link`; nicht öffentlich verfügbarer Vertrag → dieselbe 410 wie `sign`; bereits `signed` → 409. Ohne Flag antwortet der Endpunkt 422 mit `reason: not_required`: ohne Pflicht besteht kein Zweck zur Speicherung eines Ausweisbilds. Fremde Verträge/Marken sind über den Token nicht erreichbar; das Raten einer Identität aus E-Mail, Rolle oder `stage_name` ist untersagt.
* Vor dem OCR gelten: Datei vorhanden und `isValid`, **echter** MIME-Typ per `finfo` aus den Bytes (nicht Client-MIME/Dateiname) in `image/png|image/jpeg|image/webp|application/pdf`, höchstens 10 MB. Verstöße → 422 mit deutschem Text und `reason: mime` bzw. `too_large`. OCR läuft lokal über `EaReceiptOcrService::inspectImage()/inspectPdf()` (Tesseract `deu`, Poppler); kein HTTP-Fallback und keine neuen Binaries. Typisierte OCR-Gründe werden unverändert durchgereicht (`mime|raster|too_large|environment|no_text`), danach folgen `name_mismatch`, `birthdate_invalid`, `underage`. Der `EaReceiptOcrService` akzeptiert Test-Closures (`runner`/`rasteriser`/`textExtractor`); Tests kommen ohne Tesseract aus.
* Namensabgleich 1:1 normalisiert: `mb_strtolower`, Diakritika entfernen, alles außer Buchstaben zu einem Leerzeichen, Mehrfachleerzeichen zusammenfassen, trimmen. Der normalisierte `contract_signers.name` muss als zusammenhängende Folge im normalisierten OCR-Text stehen. Künstlernamen/`stage_name` sind nie Trefferquelle. Geburtsdatumskandidaten stammen aus `TT.MM.JJJJ`, `TT-MM-JJJJ`, `TT.MM.JJ` und MRZ (`YYMMDD` mit Prüfziffer, falls vorhanden); ein MRZ-Ablaufdatum oder ein beschriftetes Ablaufdatum schließt Kandidaten ab diesem Zeitpunkt aus. Gewählt wird der früheste Kandidat mit Alter 18–120 zum Upload-Zeitpunkt. Ohne plausibles Datum → `birthdate_invalid`; ausschließlich Daten mit Alter < 18 → `underage`. Das Geburtsdatum wird weder gespeichert, geloggt noch in Antworten übermittelt.
* Nur `verified` wird abgelegt: `BoundFileEncryption::store()` schreibt unter `contracts/{brand}/{contract_id}/identity/{documentId}.{ext}` auf der privaten `local`-Disk mit `tenantId = brand` und `documentId = <Zeilen-ID>`; Metadatenzeile und Verschlüsselung laufen in einer Transaktion, die Datei wird bei DB-Fehler gelöscht. **Abgelehnte Uploads werden grundsätzlich nicht gespeichert** — keine Datei, keine Zeile —, das ist eine Datenschutzentscheidung. Erfolgsantwort 201 mit genau `{document: {id, status, checked_at, name_matches, birthdate_valid, age_ok}}`; Fehler 422 mit `{error: <deutscher Satz>, reason: <code>}`. `storage_path`, URLs und Roh-Texte erscheinen in keiner Antwort; das Modell versteckt `storage_path` zusätzlich.
* **Schema-/Backfill-/Rollback-Entscheidung V101:** neue Tabelle `contract_identity_documents` (bigserial-PK, `brand` indexiert, UUID-FKs auf `contracts`/`contract_signers` mit `cascade`, `storage_path`, `mime_type`, `size_bytes`, `sha256`, `status`, `reason`, drei Booleans, `checked_at(6)`, Timestamps, Index `(brand, contract_signer_id, checked_at)`). Rein additiv mit `Schema::hasTable`-Guard, **kein Backfill**, `down()` leer; bestehende Verträge und Signer bleiben unberührt. Keine Geburtsdatum-Spalte, keine OCR-Rohtexte, keine Bilddaten in der Datenbank. Die Frontier steht in [`../tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md) AD-2.
* Die Übernahme eines Altersnachweises allein aus `ModelProfile.answers` bleibt bewusst ausgeschlossen: es gibt keinen belastbaren Identitätslink zwischen `contract_signers` und einem Profil. **Erledigt durch #351:** Die Übernahme erfolgt nur über ein vom Ersteller explizit gewähltes Kunden-/Modellprofil mit gespeichertem Dokument (siehe „Übernahme aus Profil-/Kundenausweis (#351)" unten) und erneuter OCR-Prüfung; die damalige `decision-needed`-Markierung ist nicht mehr offen.

#### Verifikationsmatrix #344

| Verhalten | Testnachweis |
|---|---|
| Flag aus: Sign ohne Dokument unverändert; Upload ohne Flag 422 | `ContractIdentityDocumentUploadTest::test_sign_without_flag_and_without_document_is_unchanged`, `::test_upload_is_rejected_without_the_flag_and_signing_stays_open` |
| Flag an: Sign ohne Dokument 422, kein Audit, keine Mail | `ContractIdentityDocumentUploadTest::test_flag_on_sign_without_document_returns_422_and_keeps_the_signer_joined` |
| Namensfehler / Minderjährigkeit / fehlendes Datum ohne Ablage | `ContractIdentityDocumentUploadTest::test_upload_with_a_name_mismatch_leaves_no_row_and_no_file`, `::test_upload_under_18_is_rejected_without_storage`, `::test_upload_without_a_recognizable_birthdate_is_rejected` |
| Verifizierter Upload, gebundene Verschlüsselung, danach Sign | `ContractIdentityDocumentUploadTest::test_valid_upload_is_encrypted_and_unlocks_signing` |
| 24-Stunden-Fenster | `ContractIdentityDocumentUploadTest::test_a_document_older_than_24_hours_does_not_unlock_signing` |
| MIME/Größe vor OCR, unbekannter Token, kein Pfad im Payload, Token-Scope | `ContractIdentityDocumentUploadTest::test_wrong_mime_and_oversized_uploads_are_rejected_before_ocr`, `::test_unknown_token_is_404_and_sign_payload_never_exposes_a_storage_path`, `::test_upload_is_scoped_to_the_token_owner` |
| Normalisierung, MRZ, Ablaufdatum, `environment` ohne Tesseract | `ContractIdentityVerificationServiceTest` (9 Tests) |
| UI-Sperre bis `verified`, deutsche Ablehnung, Warnhinweis, Flag aus | `ContractSignViewIdentityDocument.test.tsx` (8 Tests), `contractIdentityUpload.test.ts` (3 Tests), `contracts-identity-upload.spec.ts` |

### Verbrauchervertrag: gesonderte Erklärung zum vorzeitigen Leistungsbeginn (#467)

* `contracts.legal_classification` ist im Sign-Flow die maßgebliche Einstufung; `is_consumer_contract` bleibt ein abgeleitetes Kompatibilitätsfeld. Neue Verträge erhalten serverseitig `consumer_distance`, wenn keine Einstufung gesendet wird. `business` muss ausdrücklich gewählt werden; es gibt keine Ableitung aus Rolle, Profil, Order oder Kategorie. Die Legacy-Auflösung bleibt `ContractLegalClassification::resolve()`: bei `legal_classification = null` entscheidet das vorhandene Boolean.
* Store/Update validieren `legal_classification` und die dazugehörige Ausnahmegrundlage gemeinsam. Die Management-Lesemodell (`SerializesContracts`) liefert immer eine aufgelöste Einstufung und ein abgeleitetes Boolean.
* `GET /api/contracts/sign/{personalToken}` liefert `contract.is_consumer_contract` nur als Anzeige. Die gesonderten Erklärungen zum vorzeitigen Leistungsbeginn sind optional und sperren die Unterschrift nicht; der Sign-Endpunkt akzeptiert beide unabhängig vom Flag.
* Die Signieransicht zeigt bei Verträgen mit Rücktrittsrecht zwei getrennte, optionale Checkboxen für das Verlangen eines vorzeitigen Leistungsbeginns und die Kenntnisnahme vom Erlöschen des Rücktrittsrechts; bei Verträgen ohne Rücktrittsrecht fehlen die Erklärungsfelder im Sign-Payload und die Ansicht rendert keinen Block. Keine der Erklärungen ist Voraussetzung für die Unterschrift. Der Server beginnt keine Leistung automatisch; ein vorzeitiger Beginn ist nur dann freigegeben, wenn derselbe Signer **beide** Erklärungen abgegeben hat.
* `POST /api/contracts/sign/{personalToken}` akzeptiert `early_performance_requested` und `early_performance_acknowledged` jeweils als `sometimes|boolean`. Beide Werte werden unabhängig aufgezeichnet. Fehlt einer oder ist er `false`, darf die Leistung nicht vor Ablauf der Rücktrittsfrist beginnen. Der Sign-Button bleibt UX; die Unterschrift selbst bleibt ohne diese Erklärungen möglich.
* **Nachweis.** Unter `contract_audit_logs.details.early_performance` werden beide Booleans und der Zeitstempel gespeichert. Der jeweilige Wortlaut wird nur gespeichert, wenn die zugehörige Erklärung `true` ist. Der historische kombinierte `EARLY_PERFORMANCE_TEXT`-Wortlaut bleibt für alte Auditzeilen/PDFs unverändert und wird für neue Signaturen nicht als abgegebene Erklärung ausgegeben.
* **PDF.** Das Prüfprotokoll je Unterzeichner zeigt beide Erklärungen getrennt mit ihrem Ja/Nein-Status und den jeweiligen Wortlaut nur bei abgegebener Erklärung. Fehlt eine der beiden Erklärungen, weist das PDF ausdrücklich darauf hin, dass ein vorzeitiger Leistungsbeginn nicht freigegeben ist. Alte Auditzeilen mit dem historischen kombinierten Text bleiben lesbar.
* **Rechtliche Texte.** Die Widerrufsbelehrung (`/widerruf`) führt einen eigenen Abschnitt „Erlöschen des Rücktrittsrechts bei Dienstleistungen“ (§ 18 Abs. 1 Z 1 FAGG), der den möglichen Erlöschenstatbestand nach vollständiger Leistung behandelt. Die beiden davon getrennten Erklärungen zum vorzeitigen Leistungsbeginn und zur Kenntnisnahme sind unabhängig und optional, nicht vorausgewählt und keine Signaturbedingung. Nur wenn beide wahr sind, kann die Leistung vor Fristablauf beginnen. Die AGB (§ 6, § 7) nennen digitale Inhalte und Dienstleistungen gleichermaßen. Keine Abschnittsnummerierung wird verschoben.
* **Schema-/Backfill-/Rollback-Entscheidung V107.** Additiv: nicht nullable Boolean-Spalte `is_consumer_contract` mit Default `false` an `contracts`, `Schema::hasTable`/`hasColumn`-Guards, **kein Backfill** — bestehende Verträge bleiben aus, bereits gegebene Unterschriften erhalten keinen nachträglich erfundenen Nachweis, `down()` leer. Die Frontier steht in [`../tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md) AD-2.

#### Verifikationsmatrix #467

| Verhalten | Testnachweis |
|---|---|
| Verbraucher ohne beide Erklärungen: sign succeeds; neither declaration gates signing | `ContractJoinTest::test_consumer_contract_sign_without_declaration_succeeds_and_records_the_absence` |
| Only both declarations authorize early performance; separate values, timestamp and conditional texts audited | `ContractJoinTest` |
| Nicht-Verbraucher ohne das Feld: 200, keine `details` | `ContractJoinTest::test_non_consumer_contract_sign_without_early_performance_field_succeeds_without_audit_details` |
| Vorlagen-Vererbung des Flags auf die Instanz | `ContractJoinTest::test_template_join_copies_the_consumer_flag_to_the_instance` |
| UI: separate optional, unselected declarations; signing remains available without them | `ContractSignView.test.tsx` |
| Widerrufsbelehrung: Dienstleistungs-Abschnitt mit § 18 Abs. 1 Z 1 FAGG | `Widerrufsbelehrung.test.tsx`, `LicenseTerms.test.tsx` |
| E2E: Verbraucher signiert mit beiden optionalen Erklärungen ungeprüft | `frontend/tests/e2e/client/contracts-withdrawal.spec.ts`: `consumer signs without any early-performance declaration` (`@feature:contracts`) |

### FAGG-Rücktrittsrecht und elektronische Rücktrittsfunktion

* **Einstufung und Ausnahmegrundlage.** Die Klassifikationen sind `consumer_distance`, `consumer_off_premises`, `consumer_no_withdrawal`, `business` und `unclear`. Neue Verträge fallen auf `consumer_distance` zurück, wenn der Client weder Einstufung noch Legacy-Flag sendet; ein Legacy-Flag wird beim Store/Update auf `consumer_distance` (true) bzw. `business` (false) abgebildet und nie unabhängig von der Einstufung geschrieben. TFP ist standardmäßig Verbraucher. `unclear` wird fail-safe als Verbraucher behandelt. Einstufungen sind explizite Kontrollen, keine Ableitung aus Produktname, Preis oder Termin. Eine Einstufung ohne Verbraucherrecht braucht eine ausdrückliche Grundlage: `sec18_1_10_leisure_fixed_date` oder `sec18_1_11_digital_content`. § 18 Abs. 1 Z 10 ist manuell zu wählen und wird nie allein aus TFP, Titel, Preis oder Datum abgeleitet. `withdrawal_exclusion_basis` speichert die Grundlage; `withdrawal_instruction_text` ist der eingefrorene Hinweis, kein Schemafeld namens `withdrawal_exclusion_text`.
* **Eingefrorene Information und Zustellnachweis.** `WithdrawalInstructionService::freeze()` friert die FAGG Anhang I Teil A Belehrung und Teil B Musterformular samt Version am Vertrag ein. Sie werden vor der Unterschrift in der Signer-Content-Ansicht ausgeliefert; ausschließlich `contract_signers.withdrawal_instruction_delivered_at` ist der signerbezogene Fristnachweis. Eine Unterschrift selbst erzeugt keinen Zustellnachweis. Das Vertragsfeld `withdrawal_instruction_delivered_at`, soweit vorhanden, ist nur Zusammenfassung.
* **Frist.** Die Regelperiode beträgt 14 Kalendertage ab Vertragsschluss; der Ereignistag wird nicht mitgezählt. Es gibt keine Samstagsverschiebung; verschoben wird nur bei Sonntag oder gesetzlichem Feiertag. Fehlende oder verspätete Belehrung folgt der Verlängerungslogik des § 12 FAGG. Die genaue Fristberechnung ist an Implementierung und Tests gebunden; dieser Vertragstext ersetzt keine Rechtsprüfung.
* **Bestätigung auf dauerhaftem Datenträger.** Nach erfolgreicher Signatur eines jeden Verbrauchervertrags (auch `consumer_no_withdrawal`, nicht aber `business`) wird die Bestätigungsmail an den jeweiligen Unterzeichner eingereiht (`ContractSignatureConfirmationMail::build()`). Der Anhang wird mit `ContractPdfService::generate($contract, $recipientEmail, scopeSignersToRecipient: true)` **empfängerspezifisch** erzeugt: er enthält nur die Unterschrift, Prüfprotokollzeilen und Ausweis-Felder/Ausweisbilder des adressierten Signers; Mitunterzeichner erscheinen weder mit Namen/E-Mail noch mit Audit- oder Ausweis-Seite. Der Management-Download ruft `generate()` ohne Empfänger auf und bleibt die vollständige Archivfassung mit allen Signern; die Abschluss-E-Mail (`ContractClosedMail`) übergibt ihre Empfängeradresse als Filter und enthält nur die eigene Ausweis-Seite des Empfängers (eine Rechnungsadresse ohne Signer erhält keine Ausweis-Seite), während Signerliste und Vertragstext vollständig bleiben (#355). Die Signaturbestätigung ist zusätzlich auf den adressierten Signer begrenzt (`scopeSignersToRecipient: true`: Signerzeilen, Prüfprotokoll und Ausweis-Seite). Für Verträge mit Rücktrittsrecht rendert `pdf.contract_signatures` die am Vertrag eingefrorene `withdrawal_instruction_text` und – sofern vorhanden – `withdrawal_model_form_text`; das Prüfprotokoll gibt die Erklärungen und zugehörigen Texte des jeweiligen Signers aus. Der Mailtext fasst die Ja/Nein-Angaben und gegebenenfalls die Erklärungswortlaute sowie das Fristende des adressierten Signers zusammen; bei Verbraucherverträgen ohne Rücktrittsrecht enthält der Text weder Rücktrittsinformationen noch Erklärungen zum vorzeitigen Leistungsbeginn. Die Vertragsseite des PDFs nennt `contract_number ?? id` und den tatsächlichen Vertragsstatus (bei `closed` mit Abschlussdatum, nie pauschal „Geschlossen“).
* **Öffentlicher Ablauf.** `POST /api/contracts/withdraw/lookup` antwortet immer neutral mit 202 und mailt bei Treffer höchstens einmal je Signer innerhalb eines 15-Minuten-Cooldowns (`throttle:10,1`); die Suche akzeptiert Vertragsnummer oder ID und lädt nur die Metadaten. `GET /api/contracts/withdraw/form.pdf` liefert das Formular anonym, gedrosselt (`throttle:10,1`) und **niemals** mit Vertragsdaten oder Prefill-Parametern vorbefüllt. Der zeitgebundene, signer-gebundene Link benötigt weder Konto noch Login; Frontend-Route: `/vertrag-widerrufen`, API `GET/POST /api/contracts/withdraw/{contract}`. Ein Link eines fremden Markenvertrags wird auf diesem Host mit 404 abgelehnt. Beim ersten Eingang wird die Erklärung mit 201 als Receipt-Objekt gespeichert; Wiederholung desselben Signers liefert 200 `{success:true, already_submitted:true}` ohne PII. Die Formularansicht nennt unter `contract_withdrawn_at` einen bereits für den Vertrag erklärten Widerruf, ohne zu sagen, wer ihn erklärt hat. Der Rücktritt wirkt mit Zugang; die Bestätigungsmail dient als Nachweis, nicht als behördliche oder administrative Genehmigung.
* **Folgen und Abgrenzung.** Nichts storniert automatisch Vertrag oder Rechnung, erstattet Geld, macht Schadenersatz geltend oder löscht Bilder/Dateien. Rücktritt nach FAGG, Terminabsage, Vertragsbeendigung, Widerruf einer Datenschutzeinwilligung und Widerruf von Bildrechten sind verschiedene Vorgänge.
* **Management-API.** `GET /api/management/contract-withdrawals` liefert eine seitenweise Liste (`data`, `current_page`, `last_page`, `per_page`, `total`; 50 Zeilen je Seite, stabile Ordnung nach Empfang/ID); die Listeneinträge lassen `statement_text` weg, das Detail liefert die vollständige Erklärung. Detail und Update/Refund liefern ein nacktes Objekt; Update/Refund sperren die Zeile und schreiben Änderung plus `withdrawal_processed`-Audit in **einer** Transaktion; ein Statuswechsel weg von `settled` löscht `settled_at`. Resend liefert `{success:true}` nur, wenn der Dispatcher die Mail tatsächlich reserviert und eingereiht hat; andernfalls `409` ohne Audit-Eintrag oder Erfolgsmeldung. Die Endpunkte sind wie die Vertragsverwaltung `super_admin` vorbehalten (Controller und Route); brandgebundene Super-Admins bleiben auf ihre Marke beschränkt, nur der vertrauenswürdige markenlose Super-Admin arbeitet markenübergreifend. Antworten geben keine persönlichen Signatur-Tokens aus. Das Management-Vertragslesemodell (`SerializesContracts`) blendet die langen eingefrorenen Gesetzestexte (`withdrawal_instruction_text`, `withdrawal_model_form_text`) aus und gibt aus `contract_withdrawal_requests` nur den signerbezogenen `withdrawal.request_status` sowie die vertragsweite Zusammenfassung `withdrawal.received_at`/`request_count` aus, niemals die Erklärung, Kontaktdaten, interne Notiz, IP oder User-Agent; damit sehen auch normale Admins ohne `super_admin` keine Widerrufsdaten.
* **Mehrere Unterzeichner.** Jede Erklärung ist eindeutig je `(brand, contract_id, contract_signer_id)` und an genau diesen Unterzeichner gebunden; sie wird weder anderen Signern zugerechnet noch aus einer Rechnungs-E-Mail abgeleitet. Eigentümerentscheidung 2026-12-21 (#476, Option 2): **Der Rücktritt eines Verbrauchers wirkt für den Gesamtvertrag.** Der vertragsweite Zustand wird ausschließlich aus den Erklärungszeilen abgeleitet (`Contract::withdrawalReceivedAt()`, bewusst keine zweite Status-Spalte, die driften könnte): Nach der ersten Erklärung nehmen die Signatur- und Beitrittswege keine Unterschriften mehr an (410 „Der Vertrag wurde widerrufen …“), `ContractCloseService` lehnt Abschluss und damit Rechnungserzeugung ab, und das Management-Lesemodell weist `withdrawal.received_at`/`request_count` aus. Die Erklärung storniert weiterhin nicht automatisch Zahlung, Rechnung, Schadenersatz oder Dateien; die Rückabwicklung bleibt manuell. Die Rechtswirkung auf Mitunterzeichner ist in Österreich nicht ausjudiziert; die Produktentscheidung folgt der Auffassung, die den Übereilungsschutz des Einzelnen über das Bestandsinteresse der übrigen stellt.
* **Schema-/Backfill-/Rollback-Entscheidung V108.** Die additive Migration ergänzt rechtliche Klassifikation, `withdrawal_exclusion_basis`, Vertragsnummer pro Brand, eingefrorene Belehrung/Formular-Version und Zusammenfassung der Zustellung, signerbezogenen Zustellzeitpunkt, Nummernkreistabelle, Withdrawal-Request-Tabelle mit Empfangsmail-Dispatch/Sent-Buchführung sowie den erweiterten Audit-Action-Constraint. Kein Backfill; `down()` leer. Die ausgewählte Grundlage und der eingefrorene Text sind getrennte Werte (`withdrawal_exclusion_basis` / `withdrawal_instruction_text`). Bei fehlender gespeicherter Klassifikation (`null`/leer) bildet `ContractLegalClassification::resolve()` das Legacy-Boolean `is_consumer_contract` ab (`true` → `consumer_distance`, `false` → `business`); ein unbekannter nichtleerer gespeicherter Wert fällt fail-safe auf `unclear` (Verbraucher mit Rücktrittsrecht) zurück.
* **Verifikation V108.** `ContractWithdrawalTest` (öffentlicher Ablauf, Widerruf je Signer, Management-Pagination/Status/Refund/Resend-Konflikt, Fremdmarken-Host, PDF-Formular ohne Prefill), `ContractJoinTest::test_consumer_without_withdrawal_right_still_gets_a_durable_confirmation`, `ContractLegalClassificationTest`, `ContractNumberServiceTest`, `ContractControllerTest::test_open_consumer_contract_assigns_number_and_freezes_instruction`/`::test_open_rolls_back_state_and_number_when_publish_save_fails`, `ContractIdentityPdfTest::test_a_recipient_scoped_confirmation_pdf_carries_no_co_signer_signature_audit_or_identity_page`, `ContractPdfServiceTest::test_withdrawal_pages_render_contract_number_status_and_frozen_text`.

### Ausweis ungültig erklären und Wiederunterschrift (#345)

* **Ablauf.** `POST /api/management/contracts/{contract}/signers/{signer}/identity/invalidate` ist eine auth- und Management-geschützte Route; der Controller prüft zusätzlich `admin`/`super_admin` und dieselbe Marken-Isolation wie die übrigen Management-Routen. Body: `reason_code` zwingend aus `document_incorrect|age_proof_incorrect`, `reason_text` zwingend, mindestens 10 Zeichen, optional `restart` (Boolean). invalidation, Statuswechsel, Frist, Audit und Mail laufen in **einer** Transaktion mit `lockForUpdate` auf Vertrag und Signer. Ein bereits `signed`er Signer wird wieder `joined` und verliert `signed_at`; ein `joined`er Signer wird nur erneut invalidiert. Ein `closed`er Vertrag wird unter Beibehaltung von `join_token`, personal token und `content_version` wieder `active`. Es gibt genau eine `ContractResignRequestMail` (deutsch) an den Signer mit demselben persönlichen Link, dem Hinweis auf die neue Dokumentpflicht und der Frist mit Datum/Uhrzeit — keine Rechnung, keine Close-Mail-Duplikate.
* **48-Stunden-Frist.** `contracts.resign_deadline_at = now() + 48 h` (Datenbankuhr). Invalidiert ein Aufruf ein **neues**, noch nicht invalidiertes Dokument, beginnt die Frist neu; `restart = true` setzt eine bereits bestehende Frist ohne neues Dokument neu und schreibt `resign_deadline_restarted` mit alter und neuer Frist (beim allerersten Anlegen der Frist entsteht keine Restart-Zeile). Ein wiederholter Aufruf ohne neues Dokument und ohne `restart` ändert **nichts** und antwortet **422** mit `already_invalidated` (kein zweiter Audit-Eintrag, keine zweite Mail, gleiche Frist) — nur der ausdrückliche Neustart verlängert. Ein bereits wieder unterschriebener Signer ist kein Fehlerfall für eine erneute Invalidierung; `restart = true` liefert auf einem **aktiven** Vertrag dann **422** mit deutscher Meldung und ändert nichts. Auf einem **geschlossenen** Vertrag öffnet dieselbe Aktion die Instanz dagegen wieder (#362), weil die Wiederöffnung Vorrang vor der reinen Fristverlängerung hat. Nach erfolgreicher Wiederunterschrift bleibt der Fristwert als Auditbeweis stehen; er sperrt nur Signer, die noch nicht wieder unterschrieben haben.
* **Fristdurchsetzung (fail closed).** `GET` und `POST /api/contracts/sign/{personalToken}` sowie der Ausweis-Upload antworten **410** mit `Die Frist für die erneute Unterschrift ist abgelaufen. Der Betrieb kann die Frist neu starten.`, sobald die Frist gesetzt, abgelaufen und der Signer noch nicht wieder unterschrieben ist. Die Frist wirkt **nur für Signer mit einem invalidierten Dokument**; andere noch nicht unterschriebene Signer desselben Vertrags behalten ihr normales Signierfenster. Ohne Ausweis-Flag bleibt der Ablauf unverändert. Die 410 gilt auch für den Content-Abruf, damit die UI keine veraltete Signieransicht pollt. Innerhalb einer laufenden Frist überlebt der invalidierte Signer ein bereits abgelaufenes `closes_at`/`expires_at`: das ausdrückliche 48-Stunden-Fenster ist für ihn die maßgebliche Grenze, der Vertrag bleibt `active`.
* **Sign-Sperre nach Invalidierung.** `ContractIdentityVerificationService::hasValidDocument()` zählt nur `verified`-Zeilen ohne `invalidated_at` im 24-Stunden-Fenster. Nach der Invalidierung braucht es einen neuen Upload mit OCR-Erfolg, sonst bleibt die bestehende 422-Sperre aktiv. Ohne Ausweis-Flag weist der Endpunkt die Invalidierung mit **422** `Für diesen Vertrag ist kein Ausweisdokument erforderlich.` zurück; es werden keine Zeilen oder Mails erzeugt (entschiedene Alternative: still invalidation, verworfen, weil ein nichtpflichtiger Vertrag keinen Grund für eine Sperre hat).
* **Toter Token im Frontend.** Die öffentlichen Seiten `ContractJoinView` und `ContractSignView` klassifizieren den Lade-Fehler: **410** → „Dieser Link ist abgelaufen …", **404** → „Dieser Link ist ungültig …", sonst ein genereller Ladefehler; jede Meldung nennt den nächsten Schritt (neuen Link beim Anbieter anfordern). Sie erscheint in einer `role="status"`-Zeile zusammen mit „Erneut versuchen" (Reload) und einem Weg zurück zur Startseite; die Beitritts-/Signierform wird dann nicht mehr angeboten.
* **Audit.** `contract_audit_logs.action` wird um `identity_invalidated` und `resign_deadline_restarted` erweitert. Der Eintrag trägt Akteur, Grundcode, deutschen Grundtext, Zeitpunkt und die betroffenen Dokument-IDs in der neuen nullable JSON-Spalte `details`; bestehende Zeilen bleiben unberührt, bestehende Action-Werte bleiben gültig (Union, nie Narrowing).
* **Schema-/Backfill-/Rollback-Entscheidung V102.** Additiv: `contracts.resign_deadline_at`/`invoiced_at` (nullable `timestamp(6)`), `contract_identity_documents.invalidated_at`/`invalidated_by` (UUID-FK `users`, `nullOnDelete`)/`invalidated_reason` (nullable `string(64)`), `contract_audit_logs.details` (nullable JSON) und die zwei neuen Action-Werte. `hasTable`/`hasColumn`-Guards, **kein Backfill**, `down()` leer. Bestehende `closed`-Verträge mit Rechnung erhalten **keinen** `invoiced_at`-Backfill; die Frontier steht in [`../tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md) AD-2.
* **Idempotenz-Invariante.** `ContractCloseService::close()` erzeugt höchstens **eine** Order/Rechnung pro Vertrag: `invoiced_at` wird zusammen mit der bedingten `active → closed`-Übernahme gesetzt; ist der Marker gesetzt, entfallen `createInvoice()` und die Rechnungsnummernvergabe. Die Close-Mail entsteht einmal je Abschlussrunde; wiederholte `close()`-Aufrufe auf `closed` bleiben `already_closed` und versenden nichts.
* **Altvertrags-Grenze (Entscheidung).** Ein vor V102 geschlossener und fakturierter Vertrag hat keinen Marker; ein Reopen würde ohne Gegenmaßnahme erneut fakturieren. Entscheidung: der Marker wird **beim Reopen gezielt aus dem vorhandenen Rechnungssnapshot** nachgezogen (`InvoiceSnapshot::CONTRACT_ID_KEY` in `customer_details`), bevor der Vertrag wieder geöffnet und später geschlossen wird. Ein globaler Backfill über alle Verträge wird bewusst nicht ausgeführt; Verträge ohne Snapshot haben auch noch keine Rechnung und dürfen beim ersten Close fakturieren. Die Alternative „Reopen mit deutscher 422 verweigern" wurde verworfen, weil sie die fachlich gewollte Wiederunterschrift für Altverträge unmöglich gemacht hätte.
* **Management-Antwort.** `GET /api/management/contracts/{id}` ergänzt je Signer `identity_document_status`, `identity_document_checked_at`, `identity_document_valid`, `identity_document_invalidated_at` und `content_resign_pending` sowie am Vertrag `resign_deadline_at`. `storage_path`, OCR-Rohtexte und Geburtsdaten erscheinen in keiner Antwort. Der Server autorisiert `admin` und `super_admin`; die Management-Ansicht selbst ist derzeit auf Super-Admins beschränkt (bestehende Grenze), der Server bleibt autoritativ. Die Frist-Spalte erscheint in der Zeile eines Signers mit invalidiertem Dokument oder mit offener Wiederunterschrift nach einer Vertragsänderung.
* **Sign-Antwort.** `GET /api/contracts/sign/{personalToken}` trägt im `signer`-Block das Boolean `resign_required` und den Grund `resign_reason` (`identity` oder `content`); beide sind nur für den betroffenen Signer gesetzt. Die Sign-Ansicht zeigt den passenden deutschen Re-Sign-Hinweis genau dann, wenn das Flag gesetzt ist und eine Frist existiert; andere Signer desselben Vertrags sehen keinen Hinweis. Bei `content` verlängert das 48-Stunden-Fenster das normale Signierfenster nur; nach seinem Ablauf gilt wieder die normale Vertragsperiode (kein Neustartversprechen). Die Sperre bleibt serverseitig (410) und hängt nicht von diesen Anzeigefeldern ab.

#### Verifikationsmatrix #345

| Verhalten | Testnachweis |
|---|---|
| Rollen und Marken-Isolation | `ContractIdentityInvalidationTest::test_admin_and_super_admin_are_allowed_and_other_roles_are_forbidden`, `::test_super_admin_without_brand_may_invalidate`, `::test_other_roles_and_foreign_brands_are_forbidden` |
| Pflichtgründe ohne Datenänderung | `ContractIdentityInvalidationTest::test_reason_code_and_reason_text_are_required_without_changing_data` |
| Reopen, gleicher Link, Audit, 48 h | `ContractIdentityInvalidationTest::test_invalidation_reopens_a_closed_contract_with_the_same_link_and_writes_the_audit_trail` |
| Genau eine Mail mit gleichem personal token | `ContractIdentityInvalidationTest::test_exactly_one_resign_mail_uses_the_same_personal_link` |
| Neuer Upload nach Sperre | `ContractIdentityInvalidationTest::test_the_old_document_no_longer_unlocks_signing_until_a_fresh_one_is_uploaded` |
| 410 und Neustart der Frist | `ContractIdentityInvalidationTest::test_an_expired_deadline_returns_410_for_read_and_sign_and_restart_sets_a_new_one`, `::test_restart_is_rejected_after_the_signer_signed_again`, `::test_restart_reopens_a_closed_contract_whose_signer_signed_again` |
| Frist nur für den invalidierten Signer | `ContractIdentityInvalidationTest::test_the_deadline_gates_only_the_invalidated_signer_of_a_multi_signer_contract` |
| Wiederholung ohne Neustart bleibt idempotent | `ContractIdentityInvalidationTest::test_repeating_the_invalidation_without_restart_creates_no_duplicate_audit_or_mail` |
| Upload nach Frist ohne Datei/Zeile | `ContractIdentityInvalidationTest::test_uploading_after_the_deadline_is_rejected_without_creating_a_row` |
| Fenster überstimmt abgelaufene Signaturperiode | `ContractIdentityInvalidationTest::test_an_elapsed_signing_period_does_not_shadow_the_resign_window` |
| Fremder Snapshot setzt keinen Rechnungsmarker | `ContractIdentityInvalidationTest::test_a_foreign_snapshot_does_not_set_the_legacy_invoice_marker` |
| Close-Idempotenz und Altvertrag | `ContractIdentityInvalidationTest::test_close_creates_one_invoice_per_contract_but_one_mail_per_close_round`, `::test_legacy_closed_contract_gets_its_invoice_marker_from_the_existing_snapshot` |
| Ohne Flag, Management-Felder | `ContractIdentityInvalidationTest::test_without_the_identity_flag_the_endpoint_returns_422_and_changes_nothing`, `::test_management_response_exposes_identity_state_without_a_storage_path` |
| Dialog, Status, Fehler, Sign-Hinweis | `ContractIdentityInvalidationDialog.test.tsx` (3 Tests), `ManagementContractViewIdentityInvalidation.test.tsx` (4 Tests), `ContractSignViewIdentityDocument.test.tsx` (Re-sign-Hinweis), `contracts-identity-invalidation.spec.ts` (Playwright `@feature:id-verification`) |

#### Übernahme aus Profil-/Kundenausweis (#351)

* **Explizite Quelle statt Annahme.** `contracts.identity_document_source_customer_id` (nullable UUID-FK `customers`, `nullOnDelete`) hält den im Editor gewählten Kunden oder das Modell. Die Auswahl kommt aus der CRM-Suche (`GET /api/management/customers?q=`, Meilisearch, Presence-Flags `has_identity_document`/`has_model_age_proof`); eine Herleitung über E-Mail, Rolle oder Name ist ausgeschlossen. `ContractController` prüft die Quelle zusätzlich gegen `BrandRegistry` — das `exists:customers,id`-Rule allein wäre markenübergreifend.
* **Erneute OCR-Prüfung, nicht Vertrauen in die Ablage.** `ContractIdentityTakeoverService::takeOver()` entschlüsselt `model_profiles.age_proof_path` (Vorrang) oder `customers.identity_document_path`, erkennt den MIME-Typ und ruft `ContractIdentityVerificationService::verify()` mit dem Namen des Unterzeichners auf. Nur ein frisches `verified` erzeugt eine normale `contract_identity_documents`-Zeile mit `source = profile_age_proof|customer_document` und `source_customer_id`; die Datei wird unter `contracts/{brand}/{contract}/identity/{documentId}.{ext}` neu gebunden. Ein Mismatch, ein unlesbares oder markenfremdes Dokument hinterlässt keine Zeile und keine Datei.
* **Transaktionsgrenze.** Die Übernahme läuft innerhalb des bestehenden Sign-Locks und der Signaturoperation, nach allen Ablehnungsprüfungen. Ein abgelehnter Sign hinterlässt weder Dokumentzeile noch Datei; ein Deadlock-Retry kann keine verwaiste Kopie hinterlassen (Review #351, F1–F3). Die 24-Stunden-Grenze gilt für übernommene Zeilen genauso wie für Uploads; ohne erneute Übernahme entsperrt eine abgelaufene Zeile nicht.
* **Sign-Gate bleibt eine Aussage.** `hasValidDocument()` prüft weiterhin nur `verified`, nicht invalidierte Zeilen im 24-Stunden-Fenster — unabhängig von der Provenienz. Ein bereits gültiges Dokument des Signers wird nicht dupliziert. Invalidierung (#345) und das PDF-Audit (#346) gelten unverändert für übernommene Zeilen; die Close-Mail filtert die Ausweis-Seiten auf die eigene Seite des Empfängers (Management-Download bleibt vollständig) (#355).
* **Anzeige im Sign-Payload.** `GET /api/contracts/sign/{personalToken}` liefert `contract.identity_document_on_file` (Bool), wenn die Quelle aktuell ein Dokument hat. Das Feld enthält keinen Pfad, keine Kunden-ID und keinen Namen; die Sign-UI lässt die Unterschrift damit zu und weist auf die erneute Prüfung hin. Die harte 422-Sperre im Sign-Endpunkt bleibt die Autorität und schlägt auch bei fehlgeschlagener Übernahme zu.
* **Schema-/Backfill-/Rollback-Entscheidung V103.** Additiv: `customers.identity_document_path|_sha256|_uploaded_at`, `contracts.identity_document_source_customer_id`, `contract_identity_documents.source` (Default `signer_upload`) und `source_customer_id`. `hasTable`/`hasColumn`-Guards, **kein Backfill**, `down()` leer. Bestehende Kunden/Verträge bleiben ohne Quelle und ohne Dokument; die Frontier steht in [`../tech/07-architectural-decisions.md`](../tech/07-architectural-decisions.md) AD-2.

#### Ausweis-Seite im Close-PDF (#346)

Das signierte PDF enthält je unterzeichnetem Signer mit Ausweisdokument eine Ausweis-Seite mit Audit-Block und dem Warnhinweis „OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen." Liegt ein Ausweisbild vor, steht es auf derselben Seite; die frühere zweite Bildseite entfällt (#364). Derselbe Wortlaut steht im Fließtext der Close-Mail, wenn der Vertrag `identity_document_required` setzt, und immer im Fließtext der Resign-Anfrage (#367); beide Mails binden das gemeinsame Partial `emails.partials.contract_identity_warning` ein. Die recipient-spezifische Filterung aus #346 gilt für Close-Mails wieder: Der Management-Download bleibt die vollständige Archivfassung mit allen Signern; die Abschluss-E-Mail übergibt ihre Empfängeradresse an `generate()` und filtert die Ausweis-Seiten auf die eigene Seite des Empfängers (für Nicht-Signer fail-closed, #355; Mail-Teil seit 2026-12-13). Die Signaturbestätigung an den Unterzeichner ist zusätzlich enger und begrenzt mit `scopeSignersToRecipient: true` auch Signerzeilen und Prüfprotokoll auf dessen eigene Unterschrift, sein eigenes Prüfprotokoll und seine eigene Ausweis-Seite. Details und Verifikationsmatrix: [`features/crm/04-birthdate-age-verification.md`](../crm/04-birthdate-age-verification.md#ausweisbild-im-finalen-vertrags-pdf-355).

#### Prüfprotokoll im Vertrags-PDF (#364)

Das Prüfprotokoll in `pdf.contract_signatures` sortiert die Audit-Einträge je Signer nach Zeitpunkt. Von den `heartbeat`-Einträgen erscheinen nur der erste und der letzte; alle dazwischenliegenden Heartbeats werden ausgeblendet, damit langes Polling das PDF nicht mit Timeout-Zeilen aufbläht. Alle anderen Ereignisse (`opened`, `page_exit`, `signed`, `modified`, `identity_invalidated`, `resign_deadline_restarted`) bleiben vollständig erhalten. Nachweis: `ContractPdfServiceTest::test_audit_protocol_keeps_only_the_first_and_last_heartbeat`.

### Deadline Inheritance and Telemetry Semantics

* Öffentliche Join-, Content- und Signaturpfade prüfen `status`, `expires_at` und `closes_at` anhand der Datenbankzeit. Create-/Sign-Transaktionen serialisieren den Contract-/Template-Zugriff per Row-Lock; Signaturen verwenden zusätzlich ein bedingtes Database-Time-Update.
* Neue Template-Instanzen übernehmen die Deadline-Werte ihres Templates. Legacy-Instanzen mit `NULL`-Deadlines lösen ihre effektive Deadline dynamisch vom Template auf. Das Template ist dabei eine harte Obergrenze; bestehende Zeilen werden nicht per Mass-Update backfilled.
* `POST /api/contracts/sign/{personalToken}/page-exit` ist Telemetrie, kein Signatur- oder Autorisierungs-Gate. Ein gültiger persönlicher Token mit verknüpftem Contract wird auch nach Close/Signatur akzeptiert; der Audit-Action-Wert ist `page_exit`. Ungültige Tokens liefern `404`.
* `GET /api/contracts/sign/{personalToken}` behält den unveränderten Content-Payload bei und verwendet einen eigenen per-token Rate-Limiter. Die Grenze liegt oberhalb des regulären Frontend-Pollings; ein `429` wird vor dem Controller zurückgegeben und schreibt keinen Heartbeat (Belege: Abschnitt „Contract-Content-Limiter" unten). `page-exit` behält seinen separaten Route-Limiter.

### Contract-Content-Limiter: gemessene Grenze (2026-10-18)

Der Limiter steht als `RateLimiter::for('contract-content', ...)` in `app/Providers/AppServiceProvider.php` und erlaubt **30 Abrufe pro Minute und Personal-Token** (`Limit::perMinute(30)->by(hash('sha256', personalToken))`). Das Frontend pollt alle 5 Sekunden, also **12/min** — nominell Faktor **2,5**. Die Content-Route ist mit `App\Http\Middleware\AtomicThrottleRequests:contract-content` gedrosselt; `page-exit` bleibt bei seinem separaten `throttle:60,1`.

Gemessen gegen **MariaDB 11.4.13-MariaDB-ubu2404** in einem Wegwerf-Container, 40 gleichzeitig hinter einem Start-Gate freigegebene HTTP-Clients, 40 PHP-Server-Worker, `CACHE_STORE=database` (derselbe MariaDB-Server wie die Heartbeat-Zeilen). Reproduktionsbefehl — er druckt Version, Histogramm, Heartbeat-Zahl, Latenzen, Lock-Waits und Log-Scan und räumt Container, Volume und Temp-Dateien auf; Exit **2** = Überschreitung, **1** = Harness-/Nutzungs-/Verfügbarkeitsfehler, **0** = Grenze gehalten:

Die historische Zahl unten ist eine MariaDB-Messung vom 2026-10-18 und kein
PostgreSQL-Messergebnis. Das aktuelle PostgreSQL-Gegenstück startet eine
Wegwerf-Datenbank und ist mit folgendem Befehl ausführbar:

```bash
cd backend && ./tests/scripts/contract-content-postgres-probe.sh
```

Das Skript prüft vor dem Burst als Harness-Vorbedingung, dass die Content-Route die Middleware trägt; eine zurückgenommene Route würde sonst als Limiter-Defekt gemeldet.

**Befund, behoben am 2026-10-18.** Vor dem Fix hielt die 30er-Grenze unter Gleichzeitigkeit nicht — vier Läufe schrieben 32–37 Heartbeats, also 2–7 über dem Budget:

| Lauf | HTTP 200 | HTTP 429 | Heartbeat-Zeilen | InnoDB Row-Lock-Waits | Deadlocks | p50 / p95 / max |
|---|---|---|---|---|---|---|
| 1 | 36 | 4 | 36 | 65 | 0 | 202 / 310 / 353 ms |
| 2 | 32 | 8 | 32 | 54 | 0 | 133 / 299 / 310 ms |
| 3 | 33 | 7 | 33 | 55 | 0 | 144 / 211 / 225 ms |
| 4 | 37 | 3 | 37 | 69 | 0 | 181 / 325 / 351 ms |

In allen vier Läufen: **keine 5xx**, `Max_used_connections` stieg von 2 auf 27–34, das MariaDB-Laufzeitlog hatte **0 Zeilen**, und weder App-Log noch MariaDB-Log enthielten `SQLSTATE`, Lock-Timeout-, Deadlock- oder InnoDB-Fehler. Der Timeout-Zähler `Innodb_row_lock_timeouts` existiert in MariaDB 11.4 nicht; die 54–69 Row-Lock-Waits sind die erwartete Serialisierung auf der Contract-Zeile, keine Fehler. Eine Gegenprobe mit demselben Befehl lieferte 35 × 200, 5 × 429 und **35** Heartbeats.

**Ursache 1 — Prüfen-dann-Zählen.** `ThrottleRequests::handleRequest()` fragt `tooManyAttempts()` und ruft erst danach `RateLimiter::hit()`; zwischen Lesen und Inkrementieren können mehrere Worker denselben Wert `< 30` sehen. Die Überschreitung ist durch die Zahl gleichzeitig laufender Requests begrenzt (hier ≤ 7), nicht durch die Requestzahl (40) und nicht unbegrenzt.

**Ursache 2 — eine unbedingte Reparatur-Schreibung im Zähler selbst.** Der Umbau auf „erst zählen, dann entscheiden" zeigte in einem Lauf derselben Reihe weiterhin Überschuss (32 × 200, 8 × 429). `RateLimiter::increment()` endet mit `put($key, $amount, $decay)`, sobald ein Worker, der das `add()`-Rennen verloren hat, den Zähler von 0 auf 1 hebt. Diese Schreibung ist unbedingt: landet sie nach den Inkrementen anderer Worker, setzt sie den Zähler zurück und öffnet das Budget erneut. Die Zählung dieses Laufs passt genau zu einem Rücksprung von 3 auf 1 — 3 Anfragen davor plus 29 nachfolgende Inkremente ≤ 30 = 32 zugelassene, 8 abgelehnte. Der Lauf ist nicht getract; die Zuordnung ist aus den Zählern hergeleitet, nicht direkt beobachtet.

**Zählweise nach dem Fix.** Die Middleware ruft `RateLimiter::hit()` nicht auf. Sie erzeugt den Fensterzähler mit `add($key, 1, $decay)` (atomar, genau ein Request gewinnt) und zählt mit `increment($key)` (atomarer Read-Modify-Write, liefert den neuen Wert; auf dem `database`-Store in einer Transaktion mit Row-Lock). Beide Primitive haben keine unbedingte Schreibung, der Zähler wächst innerhalb eines Fensters also nur. `Retry-After` kommt weiter aus `RateLimiter::availableIn()` über den `:timer`-Schlüssel, den der Fenster-Erzeuger schreibt; abgelehnt wird vor dem Controller.

**Nach dem Fix, vier Läufe vom 2026-10-18 mit genau dem Befehl oben:**

| Lauf | HTTP 200 | HTTP 429 | Heartbeat-Zeilen | InnoDB Row-Lock-Waits | Deadlocks | p50 / p95 / max | Exit |
|---|---|---|---|---|---|---|---|
| 1 | 30 | 10 | 30 | 54 | 0 | 211 / 380 / 386 ms | 0 |
| 2 | 30 | 10 | 30 | 59 | 0 | 312 / 432 / 456 ms | 0 |
| 3 | 30 | 10 | 30 | 60 | 0 | 192 / 400 / 424 ms | 0 |
| 4 | 30 | 10 | 30 | 50 | 0 | 151 / 311 / 319 ms | 0 |

In allen vier Läufen zusätzlich: `Max_used_connections` 2 → 23–35, `Innodb_deadlocks` 0, MariaDB-Laufzeitlog **0 Zeilen**, Log-Scan auf beiden Seiten `none`, kein Statuscode außerhalb 200/429, und `Precondition verified: the content route carries App\Http\Middleware\AtomicThrottleRequests:contract-content.`

Rohausgabe Lauf 1 (vollständig):

```text
PHP 8.5.11 erfuellt ^8.5 (>= 8.5.0), auto_prepend_file leer.
Starting disposable MariaDB container: contract-content-mariadb-a78924171a0c (mariadb:11.4)
MariaDB server version: 11.4.13-MariaDB-ubu2404
Probe database endpoint: 127.0.0.1:32793/contract_content_probe (container only)
Simultaneous requests: 40; PHP server workers: 40
Expected named limiter budget from AppServiceProvider: 30 per minute per personal token
Cache store: database (same MariaDB; matches the production default in config/cache.php)
Disposable database migrated and seeded: php artisan migrate:fresh --seed --force
Precondition verified: the content route carries App\Http\Middleware\AtomicThrottleRequests:contract-content.
Burst wall time: 0.738s for 40 simultaneously gated requests
HTTP status histogram:
200 30
429 10
Latency ms: min=47.4 p50=210.5 p95=379.9 max=386.2 mean=235.6 n=40
Heartbeat audit rows: 30 (limiter budget: 30/minute/token; requests: 40)
MariaDB app connections observed: peak=34; active SQL peak=29
MariaDB Max_used_connections: before=2 after=35 (server-side peak since start)
MariaDB Connections total delta: 53 new client connections during the probe window
InnoDB row-lock waits delta: 54
InnoDB deadlocks delta: 0
InnoDB row-lock timeout counter: unavailable from this MariaDB build
MariaDB connection monitor samples (app connections, active SQL):
0	0
0	0
0	0
34	29
0	0
sampled max=34 active-max=29
MariaDB runtime log lines during probe: 0
Application/server error scan (SQLSTATE, lock timeout, deadlock, InnoDB, 5xx exception):
none
MariaDB error scan (lock timeout, deadlock, InnoDB error; runtime lines only):
none
Limiter verdict: strict bound held (30 heartbeat rows, limit 30/minute, 10 requests throttled).
Probe completed: 30 HTTP 200, 10 HTTP 429, 30 heartbeat rows, at least two simultaneously active MariaDB app connections, no matching database/application errors.
Cleanup verified: container contract-content-mariadb-a78924171a0c is absent.
Cleanup verified: volume abfbe7bf6c06aeba1379ac4bc0129a777c71e5635253cbf0d18958bdde2d793c is absent.
Cleanup verified: temporary files are absent.
```

Ein früherer Beleg („Zählerwerte exakt 1…40, jeder genau einmal") stützte sich auf einen temporären Trace, der **nicht im Baum geblieben ist**. Ohne reproduzierbares Artefakt ist die Zahl entfernt. Die Monotonie des Zählers ist stattdessen deterministisch gepinnt: der Rennsituationstest unten belegt, dass die Middleware den Zähler in genau dem Zustand nicht unbedingt überschreibt, in dem `RateLimiter::hit()` es täte — ein Rücksprung, der die Monotonie bräche, ist damit ausgeschlossen.

**Deterministische Belege ohne parallele PHPUnit-Worker** (PostgreSQL CI/lokale Verbindung):

```bash
cd backend && php artisan test --filter AtomicThrottleRequestsTest
cd backend && php artisan test --filter ContractContentHeartbeatPostgresTest
```

- `AtomicThrottleRequestsTest`: ein Zähler auf der Grenze wird abgelehnt, **bevor** der Handler läuft; die Route trägt die Middleware und nicht mehr `throttle:contract-content`; eine unzählbare Anfrage wird abgelehnt statt zugelassen; ein 429 schreibt keinen Heartbeat. Der Zähler wird nie unbedingt überschrieben, in **zwei** Stufen: ein sequenzieller Lauf mit Gegenbeispiel (`RateLimiter::hit()` schreibt dort unbedingt), und ein Test, der die Rennsituation selbst nachstellt — ein Store meldet das `add()`-Rennen verloren (`add()` → `false`) und liefert beim ersten `increment()` `1`, also genau den Zustand, den `RateLimiter::hit()` mit einem unbedingten `put()` repariert; die Middleware zählt in diesem Zustand korrekt und führt **kein** `put` aus. Gegen die alte Fassung („erst `hit()`, dann entscheiden") wird genau dieser Test rot — belegt am 2026-10-18 durch temporäres Zurücksetzen von `countAttempt()` auf `hit()`.
- `ContractContentHeartbeatPostgresTest` runs the persisted heartbeat contract against PostgreSQL: 30 successful polls, the 31st returns 429, and exactly 30 heartbeat rows remain. It skips on other drivers; the `backend-postgres` CI job treats any skip as a failure. It does not itself measure simultaneous requests; `tests/scripts/contract-content-postgres-probe.sh` is the disposable-database concurrency probe, and `AtomicThrottleRequestsTest` pins the middleware's lost-increment behavior.

**Reichweite der Aussage „ein 429 schreibt keinen Heartbeat".** Belegt ist zweierlei, nicht mehr: (1) deterministisch — nach 30×200 und einem 429 bleiben genau 30 Heartbeat-Zeilen, der Controller läuft für den abgelehnten Request also nicht; (2) in der Parallel-Messung ist die Heartbeat-Zahl in allen vier Läufen gleich der Zahl der 200er. (2) allein belegt **nicht**, dass jeder einzelne 429 ohne Heartbeat blieb — es zeigt, dass keine zusätzlichen Heartbeats entstanden.

**Begrenzt umgestellt (D-38), sonst bewusst nicht angefasst.** Owner-Entscheidung D-38 zieht genau die priorisierten sicherheits- und abrechnungsrelevanten Pfade auf die Zählen-vor-Entscheiden-Form um: die drei Checkout-Quota-Buckets und die Turnstile-Zähler (Attempt, Failure-Velocity) in `CheckoutRiskService`, die Coupon-Validierungsroute (`coupon-validate`) und die Zahlungs-Webhook-Route (`10,1`, heute Mollie). Alle vier zählen über das gemeinsame Primitiv `App\Support\AtomicRateCounter` — dieselbe Zähleinheit, die `AtomicThrottleRequests` benutzt. **Alle übrigen** Limiter tragen weiter die Prüfen-dann-Zählen-Reihenfolge des Frameworks und bleiben eine dokumentierte Grenze. Sie haben zwei verschiedene Formen, und nur die erste steht in `routes/`:

* **Routen-Middleware** — was ein `throttle:`-Argument wirklich auf einer Route ist. Reproduktion: `grep -rno 'throttle:[a-zA-Z0-9,:]*' backend/routes/*.php backend/bootstrap/app.php` (gemessen 2026-10-18 u. a. `throttle:api`, `throttle:ai` aus `ai-generate`, `throttle:model` aus `model-registration`, `throttle:coupon` aus `coupon-validate`, `throttle:contract` nur aus dem Kommentar zur Content-Route, `throttle:60,1`, `throttle:10,1`). Stand nach D-38 tragen `api`, `ai-generate` und `model-registration` weiter das Framework-Middleware, dazu die positionalen Formen (Auth/Invites, Downloads, `page-exit`); `coupon-validate` und `10,1` (Zahlungs-Webhook) laufen über `AtomicThrottleRequests`. **`throttle:api` liegt nicht auf „allen API-Routen"**, sondern nur an einzelnen Routen in `routes/api.php`; `bootstrap/app.php` setzt gar keine `api`-Throttle.
* **Service-Zähler** — Zähler, die **nicht** als Routen-Middleware existieren, sondern im Service laufen. Reproduktion: `grep -rn 'RateLimiter::hit' backend/app` — nach D-38 trifft das nur noch den FTP-Reset-Zähler in `FtpCredentialService`; die Checkout-Quota-Buckets und die Checkout-Fehlerzähler in `CheckoutRiskService` zählen über `AtomicRateCounter`. **`throttle:checkout` liegt auf keiner Route** — `tests/Feature/CheckoutRateLimitTest.php:51,53` assertiert ausdrücklich seine Abwesenheit (`assertNotContains('throttle:checkout', …)`).

Dort kann die Grenze unter Gleichzeitigkeit weiterhin um die Zahl gleichzeitig laufender Requests überschritten werden; eine globale Umstellung wäre eine eigene Entscheidung. Ebenfalls unangetastet: `withoutOverlapping` (die Middleware hält keinen Lock um die Controller-Arbeit).

**Offene Grenzen der neuen Middleware.** Exakt ist sie nur auf Cache-Stores mit atomarem `increment`: Produktions-Default `database` (gemessen), Redis/Memcached. Der `file`-Store (Dev-Fallback ohne `CACHE_STORE`) zählt per Read-Modify-Write und ist nicht prozessübergreifend atomar. Dazu vier benannte Grenzen; die ersten drei sind heute unerreicht, die vierte tritt nur in einem Cache-Eviction-Fenster auf:

* **`Retry-After: 0` bei halbem Fenster.** Zähler und `:timer` sind zwei Schlüssel. Stirbt der Prozess zwischen `add($key)` und `add($key.':timer')`, existiert der Zähler ohne Timer; überlebt ein Alt-Timer seinen Zähler, ist es umgekehrt. In beiden Fällen liefert `RateLimiter::availableIn()` über `max(0, get(':timer') − now)` den Wert 0, und `ThrottleRequests::buildException()` setzt daraus `Retry-After: 0`. Die **Grenze bleibt korrekt** — die Ablehnungsentscheidung liest den Timer nie, sie vergleicht nur den Zähler mit `maxAttempts` —, aber der Header nennt dann 0 Sekunden statt der Restfensterdauer.
* **Stille Abhängigkeit von `config('cache.limiter')`.** Gezählt wird im injizierten `Repository` (Default-Store); `availableIn()` und `attempts()` — und damit `Retry-After` und `X-RateLimit-Remaining` — laufen im Store des `RateLimiter`-Singletons, den `Illuminate\Cache\CacheServiceProvider::register()` aus `config('cache.limiter')` baut. Solange `cache.limiter` ungesetzt bleibt (heute der Fall), ist es derselbe Store. Setzt jemand später `'limiter' => …`, zählt die Middleware weiter korrekt im Default-Store, aber die beiden Header lesen einen anderen Zähler. Seit D-38 gilt dieselbe Abhängigkeit für die Service-Zähler in `CheckoutRiskService`: `App\Support\AtomicRateCounter` zählt im injizierten `Repository`, `RateLimiter::attempts()` und `RateLimiter::availableIn()` lesen im Store des `RateLimiter`-Singletons.
* **Multi-Limit und `->after()`.** Die Middleware zählt vorab für jedes Limit. Ein `Limit::…->after()`-Limit zählt im Framework nur passende Antworten; hier ist der Request bis zur Controller-Rückgabe bereits gezählt, ein zweiter gleichzeitiger Request kann deshalb vor dem Controller abgelehnt werden, obwohl das `after()`-Limit ihn nachträglich gar nicht gezählt hätte (der Refund greift erst danach). Zusätzlich ist `RateLimiter::decrement()` kein reines Dekrement: es ruft `increment($key, $decay, −1)`, legt einen fehlenden Zähler per `add($key, 0, …)` an und kann ihn auf `−1` setzen. Heute unerreicht, weil **kein** benannter Limiter `->after()` nutzt (`grep -rn '\->after(' backend/app backend/routes` trifft nur Validator-`after()` in Requests/Controllern, kein `Limit::…->after()`).
* **Ein unbestimmbarer Zähler wird fail-closed behandelt.** `App\Support\AtomicRateCounter::count()` liefert `AtomicRateCounter::UNCOUNTABLE`, wenn der Zähler **weder angelegt noch hochgezählt** werden konnte: `add($key, 1, $decay)` schlug fehl, weil die Zeile existierte, und `increment($key)` fand sie nicht mehr vor — sie wurde also **zwischen** den beiden Aufrufen gelöscht, etwa durch ein nebenläufiges `cache:clear` (das die `cache`-Tabelle leert) oder durch eine Eviction. Das ist **nicht** „der Store ist down": ein nicht erreichbarer Store wirft bereits im `add()`, im alten Code (`RateLimiter::hit()`) genauso wie im neuen — dieser Pfad war schon immer ein 500 und bleibt unverändert. Die drei Folgen eines unbestimmbaren Zählers: die **Checkout-Quota** antwortet **429** (mit dem unveränderten Body und `Retry-After`), die **Turnstile-Attempt-Zähler** verlangen die **Sicherheitsprüfung** (403 `turnstile_required`; liegt ein Token vor, läuft die Prüfung normal weiter, der Zähler wird in diesem Fenster nur nicht erhöht), und die **Failure-Velocity-Zähler** laufen über den bestehenden Best-Effort-Pfad (`Log::warning`, für den Kunden nicht sichtbar). Die Richtung ist bewusst **fail-closed**: der alte Code rechnete einen unbestimmbaren Zähler als **0**, verbreiterte also das Budget und übersprang die Prüfung. Sichtbarer Rückstand ist deshalb eine kleine Zahl zusätzlicher 429er und zusätzlicher Sicherheitsprüfungen **innerhalb** eines Cache-Eviction-Fensters. Nachweis, dass D-38 alle priorisierten Zähler umfasst: `grep -rn 'RateLimiter::hit' backend/app` — nach D-38 ist der einzige **Aufruf** der FTP-Reset-Zähler in `FtpCredentialService` (die übrigen Treffer sind Docblock-Erwähnungen); alle übrigen Zähler laufen über `App\Support\AtomicRateCounter`.

### Join-Identität und V039-Dateninvariante

* Jeder `contract_signers`-Datensatz erhält zwei kanonische Identitätsfelder: `normalized_email` (`lower(trim(email))`) und `join_scope_key`. Der unveränderte Originalwert in `email` bleibt erhalten.
* Der Scope ist ein unveränderlicher Snapshot: `contract:<contract UUID>` für direkte Verträge und `template:<template UUID>` für **jede** Instanz, die aus einer Vorlage erzeugt wurde. Das Löschen oder Umhängen einer Vorlage ändert die Identität bestehender Signer nicht.
* V039 führt den Preflight vor dem Backfill aus. Der Preflight leitet fehlende Identitäten deterministisch ab, validiert bestehende Snapshots, und bricht bei malformed/ambiguous Zeilen ab. Für Legacy-Verträge ist `template_id = NULL` nur mit einem nicht-leeren `join_token` eindeutig direkt; bei `template_id = NULL` und `join_token = NULL` wird der Eintrag als historisch mehrdeutig (Direktabzug vs. gelöschte Vorlage) berichtet, auch wenn bereits ein Snapshot gespeichert ist. Ein nicht-null `template_id` verlangt weiterhin einen gültigen Template-Datensatz; ein vorhandener gültiger Template-Snapshot wird bei bekannter/erhaltener Template-Historie nicht neu berechnet. Bei Duplikaten werden maximal 20 Gruppen mit maximal 20 Signer-IDs pro Gruppe in einem Log/Eintrag und einer klaren Exception ausgegeben. Es werden weder Signer noch Audit-Daten gelöscht oder zusammengeführt.
* Erst nach einem sauberen Preflight werden die Felder befüllt und der Unique-Index `contract_signers_scope_normalized_email_unique` auf `(join_scope_key, normalized_email)` angelegt. Seit V112 sind `email` und `normalized_email` nullable (die Adresse ist optional, Issue #507); `join_scope_key` bleibt die physische Pflichtspalte. Die Writer-Guards (PostgreSQL-Triggerfunktion, SQLite- und Legacy-MySQL-Trigger) lassen `email`/`normalized_email` nur gemeinsam NULL zu und verlangen sonst weiterhin `normalized_email = LOWER(TRIM(email))`; der Scope bleibt Pflicht, gültig und unveränderlich. Die INSERT-Guards laden den referenzierten Contract sowie den optionalen Template-Datensatz, prüfen deren Typen und vergleichen sowohl die kanonische E-Mail als auch den daraus abgeleiteten Scope. UPDATE-Guards leiten bewusst nicht neu ab: Sie verwerfen Contract-, E-Mail- und beide Identity-Feldänderungen, damit ein Template-Relink oder eine Löschung den gespeicherten Snapshot nicht verändert. MySQL/MariaDB-Trigger-Lokale sind binär; UUIDs werden vor den Vergleichen explizit als `CHAR` normalisiert, sodass gemischte Server-/Tabellenkollationen wie `utf8mb4_uca1400_ai_ci` und `utf8mb4_unicode_ci` keinen SQLSTATE-1267-Fehler auslösen. Nicht unterstützte Datenbank-Treiber werden fail-closed abgebrochen, bevor DDL ausgeführt wird.
* Der Maintenance-Window-Rollout ist fail-closed: Schreiber/Worker anhalten, den Preflight-Bericht prüfen und die betroffenen Legacy-Zeilen manuell entscheiden, `php artisan migrate --force` ausführen, danach `php artisan db:seed --force`; erst nach erfolgreichem LaufWriter wieder starten. Ein Retry validiert bereits befüllte Snapshots, repariert nur fehlende Felder und ist nach partieller DDL-/Index-/Trigger-Ausführung vorgesehen. Während des pausierten Laufs werden die Guard-Trigger für den Backfill kurzzeitig entfernt und anschließend wiederhergestellt; auch ein fehlgeschlagener Preflight stellt den fail-closed Guard-Zustand wieder her.
* Der Unique-Index ist die letzte Autorität auch bei einem Race zwischen zwei Verbindungen. Beide Join-Writer prüfen die kanonischen Felder, fangen den passenden Unique-Constraint-Fehler erst außerhalb der DB-Transaktion ab und geben ausschließlich einen generischen 409 ohne Token, Namen oder Rollen zurück. Template-Instance und Signer werden bei jedem Signer-Fehlschlag gemeinsam zurückgerollt.
* Eine bestehende Snapshot-Spalte wird niemals aus der aktuellen Vorlage neu berechnet. Ein fehlender oder ungültiger Template-/Contract-Scope wird abgewiesen; die Migration errät keine Historie. Das Backfill verändert keine bestehende E-Mail, keinen Zeitstempel, keine Tokens und keine Audit-Zeile.
* Operative Grenzen: Der Preflight läuft in 500-Zeilen-Chunks, legt die Report-/Datenänderungen in einer Transaktion an und ist kein Online-Backfill. Ein großer Legacy-Bestand muss im Wartungsfenster vollständig geprüft werden; bei einem Report-Abbruch wird keine Teilbereinigung als Erfolg interpretiert.

## 3. Database Schema
* **`contracts`**: `id` (UUID), `status` (draft, active, closed, cancelled), `resign_deadline_at`/`invoiced_at` (nullable `timestamp(6)`, #345), `billing_details` (JSON - falls der Vertrag kostenpflichtig ist, gibt es *einen* Rechnungsempfänger), `items` & `discounts` (JSON), `terms_html` (Text), `available_roles` (JSON Array, Legacy — Aufrufer-Eingaben werden ignoriert; neue Verträge erhalten `['Fotograf', 'Kunde']`, bestehende Werte bleiben unverändert), `allow_multiple_roles_per_signer` (Boolean, Legacy), `identity_document_required` (Boolean, default false — Anzeige im Sign-Payload und serverseitiges Sign-Gate, #344), `is_consumer_contract` (Boolean, default false — abgeleitetes Kompatibilitätsfeld zur `legal_classification`, Anzeige im Sign-Payload, kein Sign-Gate, #467), `legal_classification` (nullable `string(32)`: `consumer_distance|consumer_off_premises|consumer_no_withdrawal|business|unclear`, V108), `withdrawal_exclusion_basis` (nullable `string(64)`: `sec18_1_10_leisure_fixed_date|sec18_1_11_digital_content`, V108), `contract_number` (nullable `string(32)`, je Brand eindeutig, V108), `withdrawal_instruction_version` (nullable `string(32)`, V108), `withdrawal_instruction_text`/`withdrawal_model_form_text` (nullable longText, eingefroren, V108), `withdrawal_instruction_delivered_at` (nullable `timestamp(6)`, Zusammenfassung der Erstzustellung, V108), `identity_document_source_customer_id` (nullable UUID-FK `customers`, `nullOnDelete` — ausdrückliche Übernahmequelle, #351), `join_token` (String, für öffentliche Invites), `closes_at` (Nullable Timestamp, Auto-Ende), `content_version` (Integer, default 0 — wird bei Bearbeitung im active-Status inkrementiert), `created_at`, `updated_at`.
* **`contract_signers`**: `id` (UUID), `contract_id` (FK UUID), `name`, `email` (nullable seit V112), `normalized_email` (canonical identity, nullable seit V112), `delivery` (nullable `string(16)`: `email|link`, V112), `join_scope_key` (immutable direct/template scope snapshot), `roles` (JSON Array, Legacy — bestehende Werte bleiben lesbar; neue Parteien erhalten feste `['Fotograf']`/`['Kunde']`), `party_kind` (nullable `string(16)`: `photographer|customer`, V113; `NULL` bei Altzeilen, abgeleitet beim Lesen), `customer_id` (nullable UUID-FK `customers`, `nullOnDelete`, V113; indiziert — nur für aus dem CRM angelegte Parteien), `personal_token` (String), `status` (invited, joined, signed), `signed_at` (Nullable Timestamp), `withdrawal_instruction_delivered_at` (nullable `timestamp(6)`, autoritativer signerbezogener Zustellnachweis, V108), `created_at`, `updated_at`. The durable identity index is `(join_scope_key, normalized_email)`. Für `delivery = NULL` gilt beim Lesen die Ableitung „E-Mail vorhanden ? email : link“; für `party_kind = NULL` die Ableitung aus den Legacy-Rollen (Studio-Synonyme → `photographer`, sonst `customer`).
* **`contract_audit_logs`**: `id` (BIGINT auto-increment), `contract_id` (FK UUID), `contract_signer_id` (FK UUID), `action` (VARCHAR mit Check-Constraint: `opened`, `heartbeat`, `signed`, `modified`, `page_exit`, `identity_invalidated`, `resign_deadline_restarted`, `withdrawal_requested`, `withdrawal_processed`), `ip_address` (VARCHAR), `user_agent` (TEXT), `details` (nullable JSON, #345), `created_at`.
* **`contract_number_sequences`** (V108): `brand` (`string(20)`), `year` (`smallInteger`), `current_value` (`integer`, default 0), Timestamps; Primärschlüssel `(brand, year)`. Vergabe über eine gesperrte Zeile je Brand/Jahr, Format `JJJJ-NNNN`.
* **`contract_withdrawal_requests`** (V108): `id` (UUID), `brand` (`string(20)`, indexiert), `contract_id` (UUID-FK, cascade), `contract_signer_id` (nullable UUID-FK, `nullOnDelete`), `channel` (`string(16)`, default `electronic`), `consumer_name`, `consumer_email`, `contract_reference`, `statement_text` (longText), `status` (`received|in_review|settled`, default `received`), `received_at(6)`, `ip_address`, `user_agent`, `refund_amount_cents` (nullable BIGINT, ganze Cent), `refunded_at(6)`, `settled_at(6)`, `internal_note`, `confirmation_sent_at(6)`, `confirmation_queued_at(6)`, `confirmation_attempts` (`unsignedSmallInteger`, default 0), Timestamps. Eindeutig je `(brand, contract_id, contract_signer_id)`; Indizes `(brand, status, received_at)` und `(brand, contract_id)`.
* **`contract_identity_documents`**: `id` (BIGINT auto-increment), `brand`, `contract_id`/`contract_signer_id` (UUID-FKs, cascade), `storage_path` (verschlüsselt, nie in Antworten), `mime_type`, `size_bytes`, `sha256`, `status` (`verified|rejected`), `reason` (nullable), `name_matches`/`birthdate_valid`/`age_ok`, `checked_at(6)`, `invalidated_at(6)`, `invalidated_by` (UUID-FK `users`, `nullOnDelete`), `invalidated_reason` (nullable `string(64)`), `source` (`signer_upload|profile_age_proof|customer_document`, Default `signer_upload`, #351), `source_customer_id` (nullable UUID-FK `customers`, `nullOnDelete`, #351), Timestamps. Kein Geburtsdatum, kein OCR-Text, keine Bilddaten.
* **`customers`** ergänzt `identity_document_path` (verschlüsselt, `$hidden`), `identity_document_sha256` und `identity_document_uploaded_at` (nullable, #351). Kein zweiter Dokumentspeicher für Modelle: dort gilt weiterhin `model_profiles.age_proof_path`.

## 4. Token Auth Architecture (Reuse Invite Pattern)
Keine JWT-Auth für Contract-Signer — simpler DB-Token-Lookup (identisch zum `GalleryInvite`-Pattern mit `Str::random(64)`):

* **Join-Link:** `contracts.join_token` (`Str::random(64)`) — öffentlich, kein Login nötig
  * GET `/api/contracts/join/{token}` → Contract-Metadaten (inkl. Legacy-`available_roles`, nur lesbar; analog `InviteController::check()`)
  * POST `/api/contracts/join/{token}` → Signer-Eintrag als `Kunde` (Rollenfelder alter Clients werden ignoriert) → returns personal_token
* **Personal Token:** `contract_signers.personal_token` (`Str::random(64)`) — pro Signer, kein JWT
  * GET `/api/contracts/sign/{personal_token}` → Contract-Content + Signer-Info (Heartbeat-Log)
  * POST `/api/contracts/sign/{personal_token}` → Clickwrap-Signature + Audit-Log
* **Code-Reuse:**
  * `Str::random(64)` Token-Generierung (identisch GalleryInvite)
  * `$request->ip()` + `$request->userAgent()` für Audit-Log
  * `AbstractBrandAwareMailable` + `Pdf::loadView()` + `attachData()` für ContractClosedMail
  * `OfferTokenService` für `%OFFER_JWT%` Marker im PDF
  * `InvoiceService`-Pattern für Auto-Invoicing

### Authoritative pricing snapshot

* Contract item/fixed-discount `price` values and quantities are canonical integer cents/whole units. Percentage-discount `price` values are integer basis points (`10% = 1000`). Contract wire integers are no larger than JavaScript `Number.MAX_SAFE_INTEGER` (`9007199254740991`). This is the contract-scoped instance of the one system-wide money rule in [`../tech/02-backend-architecture.md` § 4](../tech/02-backend-architecture.md); `discounts[].price` is the discriminator field whose unit `type` selects — money branch cents, percentage branch basis points.
* Manual invoices keep the same integer-cent prices/basis-point rates, but quantities are explicitly fixed-point hundredths: new UI payloads send `quantity_scale: 100`, so `0.25` is serialized as `qty: 25`. The marker is accepted on every manual wire line; discount rows may carry the same `qty`/`quantity_scale` metadata, which pricing ignores. Direct legacy API payloads without `quantity_scale` remain accepted when their positive decimal quantity has at most two exact places; the backend normalizes them to the same hundredths before calculating. Offer-PDF roundtrips retain the scale marker so the editor restores the decimal quantity.
* The shared invoice table exposes an explicit manual mode (`step=0.25`, `min=0.25`) and a contract mode (`step=1`, `min=1`); this keeps the existing manual product behavior visible without weakening the contract snapshot's whole-unit rule.
* New contract writes accept only canonical JSON integers. Contract reads may normalize older integer-like strings and integral floats within the bound; manual legacy quantity reads additionally accept exact decimals with at most two places. Decimal/exponent ambiguity, non-finite/non-integral contract values, and every value above the safe maximum are rejected before totals or PDFs are derived.
* Discounts are applied in stored order to the running total. Item rows use `round(price cents × quantity units / quantity scale)` and percentage deductions use `round(running total × rate / 10000)`, both with half-up-away-from-zero behavior and checked integer intermediates. PHP uses bounded integer arithmetic and the TypeScript mirror uses `BigInt` intermediates; neither path relies on unsafe floating-point multiplication. Running additions/subtractions and discount magnitudes are checked against the same safe bound; no pricing total uses or returns a float, and the final total is clamped to zero.
* The line wire boundary remains `Number.MAX_SAFE_INTEGER`, but a contract whose authoritative final total would later be persisted is limited to the shared signed 32-bit money ceiling `PersistedMoney::MAX_CENTS = 2,147,483,647` cents. Store, update, open, close, and template-instance copy preflight this ceiling before any contract/accounting mutation; the Eloquent `Order` and `InvoiceSnapshot` write guards enforce the same bound as a last line of defense.
* The editor boundary remains `Number.MAX_SAFE_INTEGER`. Editor major-unit values accept at most two decimal places, validate that precision before conversion, and then use a bounded `Math.round(value * scale)` conversion. This deliberately repairs the unavoidable binary representation of max-safe cents (`fixedPointToMajorUnits(9007199254740991)`) so item, fixed/percentage discount, and manual-quantity roundtrips return the same wire integer. Wire normalization and all running-total arithmetic remain strict integer/`BigInt` operations; rounding is never used as a pricing arithmetic shortcut.
* Legacy mixed-placement template rows may be copied only when canonicalizing the separate `items`/`discounts` partitions preserves the original line-type order. A row that would move a discount before an item fails closed with a validation error before an instance or signer is inserted; the source template remains unchanged. Canonical and order-preserving legacy rows remain readable/copyable.
* `calculated_percentage` is derived display metadata in percentage points, never the basis-point wire rate: `1000` is emitted as integer `10`, while non-whole values such as `1001` use an exact decimal string (`10.01`). The PDF fragments format integer cents through `PersistedMoney::formatCents()` (integer grouping plus two exact decimals, never `/ 100` float division), keep the existing German decimal-comma typography, and append one `%`; the focused regression runs the real manual-invoice service, Blade view, and Dompdf output.
* `GET /api/contracts/sign/{personal_token}` returns the server-calculated `contract.total` in cents from the same method used when the contract closes. The signing view treats that field as authoritative.
* For a legacy response that predates `contract.total`, the frontend may calculate a compatibility total only from valid bounded integer contract lines. It does not trust a client-editable or stale `row_total`; current API responses remain server-authoritative.
* New management writes enforce the canonical partition: ordinary `type=item` lines belong in `items`, and ordered `discount_fixed`/`discount_percent` lines belong in `discounts`. Mixed placement is rejected before persistence. Legacy rows that already contain mixed placement are normalized on read; only this explicit compatibility path is accepted.
* The editor's untouched empty item row (`description` and `notes` empty, `qty` 1, `price` 0) is dropped by `serializeContractSnapshot` before a write. Laravel's empty-string-to-null middleware would otherwise turn its description into `null` and reject the PUT with a `string` validation error. A row with any entered value is never silently discarded — it still reaches server-side validation and shows the real error.
* Contract invoice/PDF snapshots serialize the same normalized, ordered line stream used for the response and close total, so derived `row_total` values cannot diverge from the authoritative amount.

## 5. Content Versioning & Stale-Detection (Lock on First Signature)

### Problem
Ein Admin soll einen aktiven Vertrag noch korrigieren können, bis alle Parteien unterschrieben haben. Sobald ein Signer jedoch die Seite geöffnet hat, darf er nicht versehentlich eine alte Version signieren; unterschriebene Parteien müssen die neue Fassung erneut unterschreiben.

### Lösung: `content_version`
* **`contracts.content_version`** (Integer, default 0) wird bei jeder **Inhalts**-Bearbeitung eines `active`-Vertrags **inkrementiert**; reine No-op-Speicherungen und Änderungen nur an `closes_at`/`expires_at` zählen nicht als Inhaltsänderung.
* Der Heartbeat-Endpoint (`GET /api/contracts/sign/{personal_token}`) gibt das aktuelle `content_version` zurück.
* Das Frontend speichert die Version beim ersten Laden und vergleicht sie bei jedem Heartbeat-Tick (30s).
* **Bei Abweichung:** Frontend zeigt Warning-Banner ("Vertrag wurde geändert — bitte neu laden") und deaktiviert den Sign-Button.
* Der Sign-Endpoint (`POST /api/contracts/sign/{personal_token}`) **erfordert `content_version` im Body** und lehnt ab, wenn es nicht mit der aktuellen Vertragsversion übereinstimmt (409 Conflict).

### Bearbeiten nach Unterschriften (Owner-Entscheidung 2026-12-22)

Ein aktiver Vertrag bleibt bearbeitbar, solange die Signaturperiode läuft und noch nicht alle Parteien unterschrieben haben.

* **Erlaubt:** `status = active`, Signaturperiode nicht abgelaufen (`publicAvailabilityError()` ist `null`) und mindestens eine Partei hat noch nicht unterschrieben.
* **Endgültig:** Haben alle Parteien unterschrieben, antwortet der Update-Pfad mit **403** `Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.` Es ändert sich nichts.
* **Abgelaufene Periode:** 403 mit dem Verfügbarkeitsgrund (`Die Signaturphase ist beendet` bzw. `Der Vertragslink ist abgelaufen`).
* **Folge einer Inhaltsänderung mit Unterschriften:** `content_version` steigt, jede `signed`-Partei wird wieder `joined` ( `signed_at` leer), `contracts.resign_deadline_at = now + 48h` (eine spätere laufende Frist wird nie verkürzt), je Partei eine `resign_deadline_restarted`-Audit-Zeile mit `reason_code = content_changed` und genau eine `ContractResignRequestMail` mit derselben persönlichen Link. Die historischen `signed`-Audit-Zeilen bleiben unverändert.
* **Warum verwerfen statt behalten:** Eine Unterschrift bindet an die gesehene Inhaltsversion. Würde sie nach einer Änderung weiter zählen, wäre der Vertrag mit Inhalt abgeschlossen, den die Partei nie unterschrieben hat. Deshalb ist die alte Unterschrift Historie, nicht Gültigkeit.
* **Nicht betroffen:** Entwürfe (`draft`) — dort gibt es keine laufende Frist; eine Änderung ohne Unterschriften startet kein Re-Sign-Fenster.

### Guard
```php
// ContractController::update()
// Erlaubt: status === 'draft'
// Erlaubt: status === 'active' UND Signaturperiode läuft UND mindestens eine Partei nicht 'signed'
// Verboten: status === 'active' MIT allen Parteien 'signed' → 403 (endgültig)
// Verboten: status === 'active' UND Signaturperiode abgelaufen → 403
// Verboten: status === 'closed' || status === 'cancelled' → 403
```

Bei Bearbeitung eines `active`-Vertrags wird zusätzlich ein `modified`-Audit-Log-Eintrag geschrieben.

## 6. Smart Document Integration & Auto-Invoicing
1. **Auto-Invoicing Trigger:** Das Auto-Invoicing (Erstellung von `Order` und `InvoiceSnapshot`) wird erst ausgelöst, wenn der Vertrag in den Status **`closed`** übergeht UND die `total_gross` > 0 ist. Rechnungsempfänger ist die in `billing_details` definierte Person.
2. **JWT-Fallback (Polyglot PDF):** Das finale PDF enthält weiterhin den `%OFFER_JWT:{token}%` Marker für den Re-Import in den Manual Invoice Builder.

### Idempotent closure and concurrency

* `ContractCloseService::close()` is the single lifecycle claim for manual and template-instance closure. It locks the contract row and performs the conditional `active` → `closed` update, accounting writes, and one database-queue insert per unique signer/billing recipient in the same database transaction. The queue uses the application database with `after_commit=false`; a partial enqueue failure rolls back the close, accounting, and every inserted recipient job, so the manual close or final-signature request can be retried. A retry or the loser of a concurrent close observes `closed` and performs no second order, invoice, or recipient enqueue.
* Automatic closure of a template instance runs inside the same outer transaction as the final signature update. A close conflict therefore rolls back both the signature and the accounting claim; the public endpoint returns a generic retryable `409` without exposing database details.
* A contract-created invoice records the source UUID in the existing `invoice_snapshots.customer_details.contract_id` JSON field. This is the durable source identity for accounting reconciliation; the contract row remains the lifecycle/idempotency authority. It is not a new order or invoice column, so no V039+ migration is required for this closure behavior.
* With the production transactional database queue, all intended recipient jobs are durably enqueued with the close, not via a bare after-commit callback. The guarantee is at-most-once durable enqueue and accounting state, not exactly-once SMTP delivery. Queue-worker retries and terminal mail recovery remain separate operational concerns.

## 7. Final PDF Compilation & Dispatch
Erst wenn der Vertrag geschlossen wird (`status = closed`), wird das finale, unveränderliche PDF generiert:
1. **Seite 1-X:** Vertragsdetails und Text (reused pattern: `manual_offer.blade.php`).
2. **Signatur-Block:** Eine Auflistung aller Personen, die unterschrieben haben, inkl. ihrer jeweiligen Rollen.
3. **Zertifikats-Anhang:** Das Digitale Signatur-Zertifikat listet tabellarisch für **jeden** Unterzeichner die IPs, Timestamps (Opened, Signed) auf.
4. **Dispatch:** Nach der Generierung erhalten alle E-Mail-Adressen aus der `contract_signers` Tabelle das finale PDF zugesendet.

## 8. API Routes

### Management (auth:api + management + super_admin)
```
POST   /api/management/contracts              → store (create draft)
GET    /api/management/contracts              → index (list all)
GET    /api/management/contracts/{id}         → show (detail + signers)
PUT    /api/management/contracts/{id}         → update (draft OR active ohne signed signers)
POST   /api/management/contracts/{id}/open    → open (draft → active, create join_token)
POST   /api/management/contracts/{id}/close   → close (active → closed, trigger PDF+Mail+AutoInvoice)
POST   /api/management/contracts/{contract}/signers/{signer}/identity/invalidate → Ausweis invalidieren + 48-h-Wiederunterschrift (#345)
```

### Public (no auth, token-based)
```
GET    /api/contracts/join/{token}            → metadata (Legacy-available_roles lesbar)
POST   /api/contracts/join/{token}            → join (name, email; Legacy-Rollen ignoriert) → personal_token
GET    /api/contracts/sign/{personal_token}   → contract content + signer info (heartbeat)
POST   /api/contracts/sign/{personal_token}   → submit clickwrap signature (erfordert content_version, 409 bei Staleness)
POST   /api/contracts/sign/{personal_token}/identity-document → Ausweis-Upload (Multipart, throttle:20,1, 201/422)
```

## 9. File Map

### Backend
| File | Purpose |
|------|---------|
| `database/migrations/V021__digital_contracts.php` | Tables: contracts, contract_signers, contract_audit_logs |
| `database/migrations/V039__enforce_contract_signer_identity.php` | Preflight/backfill, immutable scope snapshot, canonical unique index, driver-specific writer guards |
| `database/migrations/V022__add_content_version_to_contracts.php` | Add content_version column |
| `database/migrations/V023__add_modified_action_to_contract_audit_logs.php` | Add 'modified' to audit action enum |
| `app/Models/Contract.php` | Model + relationships |
| `app/Models/ContractSigner.php` | Model + relationships |
| `app/Models/ContractAuditLog.php` | Model + relationships |
| `database/factories/ContractFactory.php` | Test factory |
| `database/factories/ContractSignerFactory.php` | Test factory |
| `database/factories/ContractAuditLogFactory.php` | Test factory |
| `app/Http/Controllers/ContractController.php` | Management CRUD + open/close |
| `app/Http/Controllers/ContractJoinController.php` | Public join/sign endpoints |
| `app/Http/Requests/StoreContractRequest.php` | Validation |
| `app/Http/Requests/UpdateContractRequest.php` | Validation |
| `app/Services/ContractAuditService.php` | IP + User-Agent logging |
| `app/Services/ContractPdfService.php` | Multi-signer PDF generation |
| `app/Services/ContractPricingService.php` | Canonical/legacy normalization and checked integer pricing engine |
| `app/Support/PersistedMoney.php` | Shared signed-32-bit persisted-money ceiling and exact cent formatting |
| `database/migrations/V102__contract_identity_invalidation_and_resign.php` | Additive invalidation/deadline/invoice-marker columns and audit actions (#345) |
| `app/Services/Contract/ContractIdentityInvalidationService.php` | Transactional invalidation, 48-h deadline, reopen and re-sign mail |
| `app/Http/Controllers/ContractIdentityInvalidationController.php` | Management invalidate endpoint with role/brand checks |
| `app/Mail/ContractResignRequestMail.php` | German re-sign request to the unchanged personal link |
| `app/Services/ContractCloseService.php` | Close orchestration (invoice + PDF + mail; `invoiced_at` idempotency) |
| `app/Exceptions/ContractCloseConflictException.php` | Generic retryable close conflict |
| `app/Mail/ContractClosedMail.php` | PDF mail; #355 made every recipient receive the same complete PDF, reversing #346 — mail part reversed again 2026-12-13: mails carry only the recipient signer's own identity page, the management archive stays complete (see crm/04 #355) |
| `resources/views/pdf/contract_signatures.blade.php` | PDF template |
| `routes/api.php` | Route definitions |

### Frontend
| File | Purpose |
|------|---------|
| `src/ui/management/ManagementContractView.tsx` | Contract builder/manager with signer identity state and invalidation action |
| `src/ui/management/ContractIdentityInvalidationDialog.tsx` | Reason/description dialog with verbatim German errors (#345) |
| `src/logic/contractPricing.ts` | Safe-integer contract/manual pricing, fixed-point serialization, display metadata |
| `src/logic/useContractManagement.ts` | SWR hooks for management API |
| `src/ui/ContractJoinView.tsx` | Public join page (token-based) |
| `src/ui/ContractSignView.tsx` | Public sign page (personal token) |
| `src/logic/useContractJoin.ts` | SWR hooks for public API |
| `src/App.tsx` | Add /admin-contracts, /contracts/join/:token, /contracts/sign/:token |
| `src/ui/management/ManagementDashboard.tsx` | Add contract view switch |
| `src/ui/components/Sidebar.tsx` | Add "Verträge" menu entry |

### Tests
| File | Purpose |
|------|---------|
| `tests/Feature/Contract/ContractControllerTest.php` | Management API CRUD tests |
| `tests/Feature/Contract/ContractJoinTest.php` | Public join/sign token flow |
| `tests/Feature/Contract/ContractSignerIdentityTest.php` | Model identity, direct/template conflicts, raw-writer email/scope/relation guards, PostgreSQL case-variant uniqueness, unique rollback |
| `tests/Feature/Contract/ContractSignerIdentityMigrationTest.php` | V039 schema, deterministic backfill, replay, bounded duplicate report |
| `tests/Feature/Contract/ContractSignerIdentityRaceTest.php` | Driver-gated real PostgreSQL multi-connection race (skipped on other drivers; required by the PostgreSQL CI contract job) |
| `tests/Feature/Contract/ContractCloseTest.php` | Close → invoice → PDF → mail |
| `tests/Feature/Contract/ContractIdentityInvalidationTest.php` | Invalidation, deadline, restart, mail and invoice idempotency (#345) |
| `tests/Unit/ContractAuditServiceTest.php` | Audit log unit tests |
| `src/logic/__tests__/contractPricing.test.ts` | Safe-integer/fixed-point Vitest regressions |
| `src/logic/__tests__/useContractManagement.test.ts` | Vitest hook tests |
| `src/logic/__tests__/useContractJoin.test.ts` | Vitest hook tests |
| `tests/e2e/admin/documents/contracts.spec.ts` | E2E: create → open → sign → close |
