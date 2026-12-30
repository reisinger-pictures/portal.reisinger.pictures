# Terminology glossary

The canonical Fachbegriffe of this portal: each term used in code, UI or
documentation is defined exactly once, here, with the meaning it must carry
wherever it appears. A term that is not listed here has no canonical meaning
yet — adding it is a glossary change, not a wording detail.

## Canonical vocabulary

A countable term row is a data row of the canonical table in this section:
the header row and the separator row do not count, and only rows within this
section count. The `glossary-term-count` ratchet counts exactly these rows.

| Begriff (kanonisch) | Definition (deutsch, 1 Satz) | Gilt für | Nicht verwechseln mit | Belegstelle |
|---|---|---|---|---|
| Buchung | Ein erfasster Journal-Datensatz (`eur_entries`) mit Richtung Einnahme oder Ausgabe. | EA-Journal | Eintrag (Payload-Element), Position (Belegzeile) | `backend/app/Models/EaEntry.php:13`; `frontend/src/ui/management/ea/EaEntriesPanel.tsx:473` |
| Abschlussvorbereitung | Fester Schritt vor der Signatur, in dem Belegnummern vergeben werden und der Monatsabschluss vorbereitet wird. | EA-Monatsabschluss | Vorbereitung allgemein, Rechnungsvorbereitung | `features/ea/08-belegnummern-im-abschluss.md:7`; `frontend/src/ui/management/ea/EaSignaturePanel.tsx:81` |
| Betriebsanteil | Betrieblicher Nutzungsanteil eines Guts oder einer Buchung in Prozent (API-Fachdaten dazu `business_share`). | EA-Anlagegüter und Buchungen | Anteil allein, effektiver (Gruppen-)Anteil, privater Anteil | `features/ea/06-api-contracts.md:15`; `frontend/src/ui/management/ea/EaAssetCreateDialog.tsx:460` |
| Nutzungseinlage-Beleg | Vom Portal erzeugter Beleg für den betrieblichen Anteil einer Sacheinlage, historisch „Eigenbeleg“ genannt. | EA-Nutzungseinlagen | Eigenbeleg (Sammelname), Lieferantenrechnung | `frontend/src/ui/management/ea/EaNutzungseinlageBelegDetailDialog.tsx:51`; `features/ea/08-belegnummern-im-abschluss.md:11` |
| Sammelbeleg | Von der Abschlussvorbereitung je Jahr erzeugter kollektiver Beleg (`NES-<Jahr>-<NNN>` der Nutzungseinlagen, `AFS-<Jahr>-<NNN>` der Abschreibungen), der alle Jahreszeilen bzw. gebuchten 31.12.-AfA-Buchungen des Jahrs in einem nummerierten Dokument zusammenfasst (#466). | EA-Abschluss | Einzelbeleg je Gut, Verzeichnis-PDF (`assets`/`nutzungseinlagen` on demand), Änderungsbeleg | `backend/app/Services/Ea/EaPdfService.php:238`; `features/ea/08-belegnummern-im-abschluss.md` (§8) |
| Offene Nutzungseinlage | Anschaffungskosten minus bis zum gewählten Jahr gebuchte Belege der Nutzungseinlage — der noch als Nutzungseinlage abschreibbare Betrag (geplante Belege verbrauchen nichts). | EA-Nutzungseinlagen | Restbuchwert, theoretische AfA | `frontend/src/ui/management/ea/EaAssetsPanel.tsx:2149`; `frontend/src/logic/eaAssetProjection.ts:153` |
| Entnahme | Zusätzlich zum Kauf angelegte Buchung des privaten Anteils bei gemischter Nutzung (0 < Anteil < 100). | EA-Anlagegüter | Auszahlung, Rückzahlung, Ausscheiden | `features/ea/06-api-contracts.md:1081`; `frontend/src/ui/management/ea/EaAssetsPanel.tsx:453` |
| AfA / Abschreibung | Jährliche Wertminderung eines Anlageguts nach Nutzungsdauer und Methode. | EA-Anlagegüter | Restbuchwert, GWG-Soforterfassung — kanonisch UI-Wort „Abschreibung“, Kürzel AfA nur ergänzend prüfen (§6) | `frontend/src/ui/management/ea/EaDepreciationPanel.tsx:75`; `frontend/src/ui/management/ea/EaIncomeTaxPanel.tsx:73` |
| GWG | Geringwertiges Wirtschaftsgut unter der serverseitig gelieferten Grenze mit Soforterfassungs-Option. | EA-Anlagegüter | Regelfall-AfA über Nutzungsdauer | `frontend/src/ui/management/ea/EaAssetsPanel.tsx:87,764` |
| Restbuchwert | Buchwert eines Anlageguts nach der AfA einer Periode. | EA-Anlagegüter | Anschaffungswert, Verkaufserlös | `frontend/src/ui/management/ea/EaOverviewPanel.tsx:249`; `frontend/src/ui/management/ea/EaDepreciationPanel.tsx:103` |
| Rechnung (fiskalisch) | Portal-Rechnung mit eigenem `P-`-Nummernkreis, getrennt von Lieferschein `L-` und technischem Angebots-Schlüssel `A-`. | Portal/EA-Übernahme | Beleg, Rechnungsvorbereitung, Lieferantenrechnung | `features/ecommerce/09-stripe-checkout-flow.md:120`; `features/ea/08-invoice-takeover.md:34` |
| Rechnungsvorbereitung | Vorbereitete, noch nicht wirksame Rechnung, die erst mit Zahlungsdatum buchhalterisch wirksam wird. | EA-Rechnungsvorbereitung | Angebot, Bestellung, Abschlussvorbereitung | `features/ea/05-ui.md:137`; `features/ea/06-api-contracts.md:367` |
| Auswahlgalerie | Private Galerie, in der Favoriten bewertet/kommentiert werden, ohne Download/Metadaten-Freigabe. | Portal-Galerien | Liefergalerie, Favorit (einzelne Auswahl im Bild) | `features/gallery/01-core-architecture.md:15`; `backend/app/Models/Gallery.php:184` |
| Liefergalerie | Galerie mit Download- und Metadaten-Rechten statt Bewertung. | Portal-Galerien | Auswahlgalerie | `features/gallery/01-core-architecture.md:15` |
| Lizenzmodell `scope` / `volume` | Kanonische Achse `licensing_mode` mit den Werten Scope-Lizenzierung oder Volume-Lizenzierung (Preset). | Galerien/Lizenzpreise | Lizenz-Use-Case-Katalog (andere Achse) | `features/infrastructure/17-pricing-strategy-pattern.md:103` |
| Angebotsanfrage | Reaktive Anfrage ohne Preisbindung, Anzeige „Preis auf Anfrage“, `is_quote_request=true`, Status `pending`. | Portal-Bestellungen | Proaktives Festpreis-Angebot (zu entscheiden, §6) | `features/ecommerce/03-custom-quotes-and-stripe.md:30` |
| Bestellung | Portal-Vorgang in `orders` mit eigener Statusmaschine von `pending` bis `archived_in_collective`. | Portal-Commerce | Auftrag (Fotojob), Angebot | `backend/app/Models/Order.php:31` |
| Board-Projekt | Workflow-Eintrag (`workflow_items`) mit gesetztem Projekt-Track (`project_status`), geführt im Projekte-Board und über `orders.workflow_project_id` mit einer Bestellung verknüpfbar. | Kanban-Projekte-Board, Bestell-Verknüpfung (PB-15) | EA-Projekt, Foto-Auftrag ohne Projekt-Track | `backend/app/Http/Controllers/WorkflowProjectBoardController.php:73`; `features/b2b/11-kanban-board.md` (§10) |
| EA-Projekt | Projektstamm der EA-Buchhaltung (`ea_projects`), über `ea_project_id` an EA-Buchungen gebunden. | EA-Buchungen (`ea_entries.ea_project_id`) | Board-Projekt | `backend/app/Models/EaProject.php:14`; `frontend/src/ui/management/ea/EaEntryDialog.tsx:628` |
| Organisation | B2B-Zusammenschluss als UI-Begriff, technisch `Org`/`org_id`. | Portal-B2B | Brand, Mandant, Tenant | `features/infrastructure/08-org-brand-concept.md:47` |
| Brand | Host-basierte technische Marke (`rp`/`srp`) für White-Label und Routing, UI derzeit teils „Marke“. | Portal-Plattform | Organisation, Mandant — UI-Wort zu entscheiden (§6) | `features/infrastructure/08-org-brand-concept.md:17` |
| Kunde (CRM) | Person/Datensatz in `customers`, von Portal-User und Rechnungsempfänger zu unterscheiden. | Portal-CRM/Verträge | Client-Rolle, API-Client | `backend/database/migrations/V006__crm_and_snippets.php:11`; `features/ecommerce/10-digital-contracts.md:90` |
| Rechnungsempfänger | Erste Kundenpartei eines Vertrags (#510), beim Abschluss in den Rechnungs-Snapshot übernommen; nie der Fotograf. Legacy-Verträge ohne Kundenpartei nutzen ihren bestehenden Snapshot weiter. | Verträge/manuelle Rechnungen | Kunde (CRM), Fotograf, Auftraggeber (ungenutzt) | `features/ecommerce/10-digital-contracts.md` (#510); `features/ecommerce/05-manual-invoices.md:27` |
| Vertragsrolle | Legacy: freie, pro Vertrag definierte Rolle eines Unterzeichners (`available_roles`/`roles`). Seit #508 vergibt das Portal fest `Fotograf` (Ersteller) bzw. `Kunde` (alle anderen Parteien); alte Werte bleiben gespeichert und lesbar. | Digitale Verträge | System-Rolle (RBAC) — Qualifikationswort zu entscheiden (§6) | `features/ecommerce/10-digital-contracts.md:22` |
| Rücktritt nach FAGG | Erklärung des Verbrauchers, einen vom FAGG erfassten Vertrag zu lösen; vom Terminabsage, Vertragsbeendigung, Widerruf einer Datenschutzeinwilligung und Widerruf von Bildrechten getrennt. | FAGG-Verträge | Terminabsage, Vertragsbeendigung, Einwilligungswiderruf, Bildrechtswiderruf | `features/ecommerce/10-digital-contracts.md` |
| System-Rolle | Globale RBAC-Rolle (`roles`), z. B. `photographer`, `org_admin`, `accounting`. | Portal-Zugriff | Vertragsrolle | `features/auth/03-roles-and-rbac.md:10,15,25` |
| Monat | Cockpit-Monat 1–12 eines Wirtschaftsjahres, immer wählbar. | EA | Zeitraum (Scope-Parameter), Periode (MCP/OpenAPI) | `features/ea/05-ui.md:16-20`; `frontend/src/logic/useEa.ts:603` |
| Wirtschaftsjahr | Kalenderjahr der EA-Darstellung und Zuordnung aller Werte. | EA-UI/Docs | Buchungsjahr (API-Akzeptanz), Regeljahr (Vorjahresvergleich) — Gleichsetzung zu entscheiden (§6) | `frontend/src/ui/management/ManagementEaView.tsx:909`; `features/ea/05-ui.md:3` |
| Kategorie | Menschenlesbarer Name der gewählten Einnahmen-/Ausgabenart aus dem Katalog, Snapshot, nie leer und kein Freitext. | EA-Buchungen | Art (`kind_type`, bindend), Belegart | `features/ea/06-api-contracts.md:1545,1567-1569` |
| Kennzahl (KZ) | Formular-Kennzahl (z. B. E1A/USt) aus demselben Katalogsatz wie Art/Kategorie. | EA-Steuerformulare | KPI (nur Doku-Kommentar, kein Feld) | `features/ea/06-api-contracts.md:176-178`; `backend/app/Ea/Domain/MonthStatement.php:140` |
| Umsatzsteuer (Vorsteuer = Eingangsseite) | Steuer auf Umsätze mit eigener USt-Voranmeldung, Vorsteuer ist die abziehbare Eingangsseite (KZ 057). | EA-USt | USt-Kürzel im Fließtext, MwSt/VAT im OCR — UI-Kanon zu entscheiden (§6) | `backend/app/Ea/Domain/VatReturnService.php:133`; `frontend/src/ui/management/ea/EaVatPanel.tsx:120` |
| Einnahme / Ausgabe | Gerichtete Journalströme (`direction income/expense`), keine Eingang/Ausgang-Begriffe. | EA-Journal | Wareneingang (Lager), Aufwand (im EA nicht als Feld) | `backend/database/migrations/V061__create_eur_bookkeeping_schema.php:59-60`; `frontend/src/ui/management/ea/EaOverviewPanel.tsx:78-79` |
| Belegnummer vs. Rechnungsnummer | **zu entscheiden:** Systemnummer einer EA-Buchung (`receipt_no`), interne ANG-Nummer eines Guts (`invoice_no`), Lieferanten-Nummer (`supplier_invoice_no`) und abgedruckte OCR-Nummer (`external_receipt_no`) brauchen je ein eigenes deutsches Wort. | EA-Nummern | gegenseitig (alle vier Nummernkreise) | `features/ea/06-api-contracts.md:89,232-240,464-466,1052-1063` |
| SSO | Einmalige Anmeldung an einem zentralen Identity-Provider, die für mehrere Anwendungen gilt. | Authentik/Portal-Login | Passwort-Login (entfernt), Magic Link | `features/auth/06-sso-oidc.md` |
| OIDC | OpenID Connect: Identitätsschicht auf OAuth 2.0, die ein signiertes ID-Token liefert. | SSO | SAML, OAuth ohne Identitätsschicht | `backend/app/Services/Auth/OidcService.php` |
| Authentik | Zentraler Identity-Provider der Familie unter `auth.reisinger.pictures`. | SSO | Portal, Edge-Proxy | `features/auth/06-sso-oidc.md` |
| ID-Token | Signiertes OIDC-JWT mit den Identitätsclaims (`iss`, `sub`, `aud`, `nonce`, `exp`). | OIDC | Access-Token, Browser-Session (`rp_session`) | `backend/app/Services/Auth/OidcService.php` |
| PKCE | Proof Key for Code Exchange: Verifier und Challenge binden den Authorization Code an den Client. | OIDC | State, Nonce | `backend/app/Services/Auth/OidcService.php` |
| Nonce | Einmalwert im ID-Token, der einen Token-Replay verhindert. | OIDC | State, CSRF-Token | `backend/app/Services/Auth/OidcService.php` |
| State | Einmalwert, der den Callback an die im selben Browser gestartete Login-Transaktion bindet. | OIDC | Nonce, Session | `backend/app/Services/Auth/OidcService.php` |
| JWKS | JSON Web Key Set mit den öffentlichen Signaturschlüsseln des IdP. | OIDC | Client-Secret | `backend/app/Services/Auth/OidcService.php` |
| Externe Identität | Verknüpfung eines lokalen Accounts mit dem Paar `(issuer, subject)` eines IdP in `external_identities`. | Portal-Auth | E-Mail-Adresse, Rolle | `backend/database/migrations/V109__create_external_identities.php` |
| Browser-Session | Serverseitige opake Browser-Sitzung: der Browser hält nur ein Zufallsgeheimnis im `rp_session`-Cookie (Produktion `__Host-rp_session`), die Datenbank nur dessen SHA-256-Hash; Rechte werden je Request neu aufgelöst. | Portal-Auth (Web) | PHP-Session, JWT, API-Token | `features/auth/01-roles-and-access.md` §8 |
| Magic-Link-Exchange | Einmaliger Tausch eines per E-Mail verschickten Eintritts-Tokens gegen eine Browser-Session: GET validiert und setzt das `rp_magic_tx`-Transaktionscookie, POST konsumiert das Token; at rest liegt nur ein Token-Hash. | Portal-Auth (Magic Links) | OIDC-Login, Invite-Redemption (wiederholbar), JWT | `features/auth/02-magic-links.md` §5 |
| API-Token (Personal Access Token) | Persönliches Bearer-Credential eines persistierten Accounts (`Authorization: Bearer`, ohne Ability-Payload): in der Browser-Sitzung im Profil erzeugt, widerrufen auch per Bearer; Klartext nur einmal bei der Ausgabe, at rest nur der SHA-256-Hash. | Portal-Auth (API, Lightroom-Plugin, Maschinen) | Browser-Session (`rp_session`), MCP-Secret (D-139), Legacy-`refresh`-Token | `features/auth/01-roles-and-access.md` §8 |
| Zustellart | Gewählter Weg der Vertragseinladung an eine Vertragspartei (`contract_signers.delivery`): `email` (Einladungsmail mit persönlichem Signaturlink) oder `link` (nur Link zum Anzeigen/Teilen); NULL wird beim Lesen als „Adresse vorhanden ? email : link“ abgeleitet. | Digitale Verträge, MCP | Versandstatus (`mail_sent`), Zustellnachweis (`withdrawal_instruction_delivered_at`) | `backend/app/Http/Controllers/ContractSignerController.php`; `features/ecommerce/10-digital-contracts.md` |
| Ersteller-Partei | Die Vertragspartei, die das Studio/den Fotografen vertritt. Anzeige-Identität ist `Contract::creatorParty()` (früheste Fotografen-Partei, sonst früheste Partei); im Namen des Fotografen signieren darf nur `Contract::storedCreatorParty()` mit gespeicherter `party_kind = photographer`. | Digitale Verträge | Kunden-Partei, Unterzeichner (allgemein) | `backend/app/Models/Contract.php`; `features/ecommerce/10-digital-contracts.md` |
| Kunden-Partei | Vertragspartei auf Kundenseite, abgeleitet `partyKind() === customer` (gespeichert oder Legacy-Nicht-Studio-Rollen). Voraussetzung für Finalität und Auto-Close; eine zweite Studio-Partei ist keine Kunden-Partei. | Digitale Verträge | Ersteller-Partei, Rechnungsempfänger | `backend/app/Models/Contract.php`; `features/ecommerce/10-digital-contracts.md` |
| Finalität | Endzustand der Bearbeitbarkeit eines aktiven Vertrags: mindestens eine Kunden-Partei und alle Parteien `signed` (`Contract::isFullySigned()`). Danach ist der Vertrag nicht mehr bearbeitbar; der Auto-Close schließt ihn. | Digitale Verträge | Schließung (`closed`), Unterschrift | `backend/app/Http/Controllers/ContractController.php`; `features/ecommerce/10-digital-contracts.md` |
| Deploy-Agent | Dienst auf dem Produktionshost, der einen per OIDC autorisierten Deploy-Auftrag (`stack`, `image_tag`) annimmt, die Compose-Datei in das Stack-Verzeichnis schreibt und `pull` + `up -d --wait` ausführt. | Produktions-Deploy | GitHub-Actions-Runner, SSH-Deploy, Watchtower | `.github/workflows/deploy.yml`; `deploy/compose.yaml` |
| Image-Tag | Unveränderlicher `:<git-sha>`-Bezeichner eines in `images.yml` gebauten Anwendungs-Images, der über `DEPLOY_IMAGE_TAG` genau einen Rollout adressiert. | Produktions-Deploy, Rollback | `:latest`, Image-Digest | `.github/workflows/images.yml`; `deploy/compose.yaml` |
| Companion-CLI | Native `portal-mcp`-Laufzeitclient für den Remote-MCP-Endpunkt, der das gespeicherte MCP-Secret nur für `tools/list`/`tools/call` nutzt und keine Tokens verwaltet. | MCP-Zugänge (`docs/cli/portal-mcp.md`) | Allgemeiner MCP-Client (ChatGPT/Claude), Token-Verwaltung in der Browser-Sitzung | `cli/portal-mcp/main.blood`; `features/mcp/01-access-tokens-and-tool-permissions.md` §9.1 |
| BloodPDF | Native HTML/CSS-zu-PDF-Engine (CLI, Zero-Capabilities/kein Datei- oder Netzwerkzugriff aus HTML), die DomPDF als einzige Produktions-Engine ersetzt; Bilder müssen als Data-URI eingebettet werden, deterministische Ausgabe. | PDF-Rendering (`backend/app/Support/BloodPdfRenderer.php`, `deployment/Dockerfile`, `deployment/Dockerfile.backend`) | DomPDF (historische Engine bis 2026-12-30, kein Fallback), Headless-Chromium | `backend/config/pdf.php`; `features/documents/pdf-typography.md` §2; GitHub-Issue #563 |

## Maintenance

- A new Fachbegriff introduced in code, UI or documentation gets a row in
  the table above in the same change; the `glossary-term-count` floor rises
  with it via `ratchet baseline update` in the same commit.
- An existing term is used as defined here. Respect the definition; do not
  silently redefine a term in a consuming document, label or identifier.
- Removing or renaming a term is a deliberate decision, not a same-commit
  drive-by: it lowers the `glossary-term-count` floor, which requires the
  deliberate baseline change via `ratchet baseline raise --reason`,
  justified in the commit.

## Known limitation

A pure count floor is swap-blind: deleting one term and adding another keeps
the count and passes the gate. The floor stops the glossary from shrinking,
not from being silently rewritten term for term.
