---
domain: mcp
topic: access-tokens-and-tool-permissions
status: active
---

# MCP-Zugänge: widerrufbare Tokens mit feingranularen Tool-Rechten

Vertrag für [D-139](../owner-decisions.md#d-139-mcp-zugänge-sind-widerrufbare-capability-tokens-mit-rollen-obergrenze).
Die Begriffe „Entwurf", „Obergrenze" und „kundenwirksam" sind dort normativ definiert.

## 1. Ziel und Abgrenzung

Das Portal stellt seine bestehenden `/api`-Funktionen als **Remote-MCP-Server** bereit.
Ein Nutzer erzeugt selbst einen Zugang, erhält eine URL als Secret und trägt sie in
ChatGPT, Claude oder einen anderen MCP-Client ein. Der Zugang ist an diesen Nutzer
gebunden, jederzeit widerrufbar und darf ausschließlich Operationen ausführen, die
der Nutzer opt-in aktiviert hat **und** die seine live Rolle erlaubt.

Kein Bestandteil dieses Vertrags ist eine externe Server-zu-Server-Integration, ein
`Idempotency-Key`-Vertrag, ein Rate-Limit-Vertrag für Dritte oder eine Wiederbelebung
der gepinnten OpenAPI ([D-71](../owner-decisions.md#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract),
[D-72](../owner-decisions.md#d-72-no-service-to-service-scope-tokens-for-the-ku-online-client)).

## 2. Transport und Protokoll

- **Ein Endpunkt:** `POST /api/mcp/{secret}`. Nur POST, kein GET, kein SSE, keine
  `Mcp-Session-Id`, keine Subscriptions. Antwort ist immer ein einzelnes JSON-Objekt
  (`Content-Type: application/json`). Clients senden
  `Accept: application/json, text/event-stream`, `Content-Type: application/json`
  und `MCP-Protocol-Version`.
- **Secret:** langes Opaque-Token als Pfadsegment. Alternativ akzeptiert derselbe
  Endpunkt `Authorization: Bearer <secret>` ohne Pfadsegment (`/api/mcp`). Ein
  Query-Parameter ist **nicht** erlaubt — die Auth-Spezifikation verbietet Tokens
  in der Query. Das Secret erscheint nie in Logs oder Audit-Einträgen und nie in
  einer Listenantwort; die einzige Ausnahme ist die ausdrückliche Offenlegung mit
  `Cache-Control: no-store`. Zugriffslogs maskieren das Pfadsegment.
- **Dual-Era:** Der Server antwortet auf die Legacy-Sequenz
  `initialize` → `notifications/initialized` → `tools/list` → `tools/call`
  (Protokollversion `2025-11-25`) und zusätzlich auf `server/discover` mit
  `_meta.io.modelcontextprotocol/protocolVersion` (Protokollversion `2026-07-28`).
  Modern-only würde Legacy-Clients ausschließen, weil es kein Fall-Forward gibt.
  Für 2026-07-28 tragen Antworten `resultType: "complete"`, `ttlMs` und
  `cacheScope`; `tools/list`/`discover` sind cachebar, `tools/call` nicht.
- **Capability:** nur `tools`. Keine Prompts, keine Resources, keine Elicitation.
- **Fehler:** JSON-RPC-Envelope `{jsonrpc, id, error: {code, message, data?}}`.
  Ein nicht im Token enthaltenes Tool ist `-32601` (`Method not found`) — die
  Existenz eines fremden Tools wird nicht verraten. Ungültige Argumente sind
  `-32602`. Tool-Ausführungsfehler werden als `tools/call`-Ergebnis mit
  `isError: true` geliefert, nicht als JSON-RPC-Fehler.
- **Annotationen:** Jedes Tool deklariert explizit `readOnlyHint`,
  `destructiveHint` und `openWorldHint` — die Defaults (`false`/`true`/`true`)
  würden Client-Konfermierungen falsch auslösen. Alle Katalog-Tools sind
  `destructiveHint: false`, `openWorldHint: false`; Lese-Tools zusätzlich
  `readOnlyHint: true`.

## 3. Token-Lebenszyklus

Neue Tabelle `mcp_access_tokens` (additive Migration, Guard `Schema::hasTable`,
leeres `down()`, kein Backfill; Frontier und Anzahl nur in AD-2):

| Spalte | Typ | Bedeutung |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | `foreignUuid → users` | ausstellender Nutzer, Self-Scope |
| `brand` | string, nullable | Marken-Bindung zum Ausstellungszeitpunkt |
| `name` | string | Nutzer-Label |
| `token_hash` | string(64), unique | SHA-256 des Secrets; einziger Auth-Lookup |
| `secret_encrypted` | text, nullable | Eloquent-`encrypted`-Kopie für die wiederholte Offenlegung; kein Klartext in der DB |
| `scopes` | JSON | opt-in gewählte Permission-IDs |
| `expires_at` | timestamp, nullable | harte Ablaufgrenze |
| `last_used_at` | timestamp, nullable | bei jedem erfolgreichen Abruf |
| `revoked_at` | timestamp, nullable | Widerruf, hart und sofort |
| `usage_count` | unsignedBigInteger, Default 0 | Anzahl authentifizierter MCP-Anfragen |
| `last_tool` | string, nullable | zuletzt versuchtes Tool (auch bei Ablehnung) |
| `last_used_ip` | string(45), nullable | IP der letzten authentifizierten Anfrage (D-50), nie in Nutzer-Payloads |
| `allowed_ip_ranges` | JSON, nullable | optionale IPv4/IPv6-Adressen oder CIDR-Blöcke; leer/unrestricted |
| `created_at`, `updated_at` | timestamps | |

Zusätzlich schreibt dieselbe Migration `mcp_tool_calls`: `id` (UUID PK), `token_id` (nullable FK `mcp_access_tokens`, `set null on delete`), `user_id` (FK `users`), `brand`, `tool`, `permission`, `status` (`ok|denied|error`), `ip_address` (45), `user_agent` (text) und `created_at`, mit Indizes auf `(user_id, created_at)`, `(tool, created_at)` und `(token_id, created_at)`. Dieselbe Migration legt `mcp_token_reveals` an: `id` (UUID PK), `token_id` (nullable FK, `set null on delete`), `user_id` (FK `users`), `ip_address` (45, nullable) und `created_at` — ohne Secret, Hash oder URL.

- Erzeugung: `Str::random(64)`; die Antwort enthält den Klartext. Gespeichert
  werden der Hash und eine unter `APP_KEY` verschlüsselte Kopie. Die URL ist
  mehrfach kopierbar: `POST /api/mcp/tokens/{id}/secret` gibt sie nach
  ausdrücklicher, auditierter Offenlegung erneut zurück. Bei der Offenlegung
  wird der entschlüsselte Wert gegen den gespeicherten Hash geprüft; weicht er
  ab, wird fail-closed abgelehnt. Bestehende Zeilen ohne verschlüsselte Kopie
  sind nicht offenlegbar (`secret_available: false`) und müssen neu erzeugt
  werden.
- Widerruf setzt `revoked_at`; ein gelöschter Nutzer macht alle seine Tokens
  ungültig. Ablauf und Widerruf werden bei **jeder** Anfrage geprüft, nicht
  gecacht.
- `last_used_at`, `usage_count`, `last_tool` und `last_used_ip` werden bei jeder
  authentifizierten Anfrage aktualisiert. Die IP stammt aus `$request->ip()` mit
  der vertrauten Proxy-Grenze (D-50); ein clientgesetzter `X-Forwarded-For`
  zählt nicht.
- `allowed_ip_ranges` ist standardmäßig leer/unrestricted. Eine gesetzte Liste
  muss die Anfrage-IP per `Symfony\Component\HttpFoundation\IpUtils::checkIp()`
  treffen (IPv4 und IPv6 inklusive CIDR); fehlerhafte gespeicherte Werte sperren
  fail-closed. **Warnung:** Cloud-MCP-Clients haben dynamische Egress-IPs; eine
  gesetzte Liste blockiert diese Clients. Ohne ausdrückliche Entscheidung bleibt
  das Feld leer.

## 4. Rechte-Modell

1. Der Katalog ist eine statische Registry
   `Permission-ID → Tool-Name, Required-Role, Handler, Annotations`. `tools/list`
   und `tools/call` lesen **dieselbe** Registry; sie können nicht auseinanderlaufen.
2. Die Obergrenze eines Nutzers ist die Vereinigung der Operationen, die seine
   live Rollen erlauben (`AuthorizationService`, D-78). Sie wird bei jeder
   Anfrage neu berechnet.
3. Die effektiven Rechte eines Tokens sind `Obergrenze(des Nutzers) ∩ scopes(Token)`.
   Default deny. Der Nutzer kann nur reduzieren; ein Token kann nie mehr Rechte
   als sein Aussteller haben.
4. Es gibt **keine** globale Super-Admin-Allowliste, die über die Rollen-Obergrenze
   hinausgeht. Ein Super-Admin hat nur die größte Obergrenze, nicht Sonderrechte.
5. **Enforcement am Dispatcher:** `McpToolDispatcher::call()` prüft in dieser
   Reihenfolge: Token laden (revoked/expired/brand), Permission gegen Registry
   und Token-Scopes, Rolle erneut über `AuthorizationService`, Marken-/Mandanten-
   Isolation der referenzierten Ressource, dann erst Handler-Aufruf. Ein gefiltertes
   `tools/list` allein ist **kein** Nachweis — ein Regressionstest ruft `tools/call`
   mit einem nicht erlaubten Tool direkt auf und erwartet Ablehnung.
6. Die optionale IP/CIDR-Liste wird bei **jeder** Anfrage gegen die vertrauenswürdige
   Quell-IP geprüft; eine leere Liste schränkt nicht ein, eine Nichtdeckung
   antwortet einheitlich `401`, ohne Hinweis auf Token oder Liste. Sie ist keine
   Rolle und keine Erweiterung der Rechte.
7. `auth:mcp` nutzt einen eigenen Guard (`mcp_opaque`). Die MCP-Route liegt
   außerhalb der Browser-Cookie-Kette: `AuthenticateJwtCookie` darf dort keinen
   Cookie-Header erzeugen, sonst könnte ein Browser-Cookie den Token ersetzen.
   Die Self-Service-Verwaltungsrouten bleiben regulär `auth:api`.
 8. Jeder Tool-Aufruf wird im Namen des ausstellenden Nutzers ausgeführt: Der
    Dispatcher setzt den Token-Owner für die innere Route und entfernt die
    Bindung danach wieder. Audit-Zeilen in `mcp_tool_calls` tragen seine
    `user_id` und `token_id` — auch bei Ablehnung —, und über Tools angelegte
    Datensätze gehören ihm. Künftige Audit-Log-Arbeit muss diese Identität
    wiederverwenden; eine System- oder Sammelidentität für Super-Admins gibt es
    nicht.

## 5. Tool-Katalog

Permission-IDs sind stabil und werden nie umbenannt. „Mensch" kennzeichnet
Operationen, die absichtlich **nicht** im MCP angeboten werden, sondern einer
Separataktion im Portal vorbehalten sind.

| Permission-ID | Tool | Rolle | Klasse |
|---|---|---|---|
| `search.read` | `search.query` | alle | Lese |
| `gallery.read` | `gallery.list_managed`, `gallery.get`, `gallery.rating_status`, `gallery.export_ratings` | photographer+ | Lese |
| `gallery.create` | `gallery.create` | photographer+ | Schreib, lokal |
| `gallery.update` | `gallery.update`, `gallery.sync_access` | photographer+ | Schreib, lokal |
| `gallery.group.create` | `gallery_group.create` | photographer+ | Schreib, lokal |
| `gallery.group.update` | `gallery_group.update` | photographer+ | Schreib, lokal |
| `photo.version.read` | `photo.metadata_get` | photographer+ | Lese |
| `photo.metadata.update` | `photo.metadata_update` | photographer+ | Schreib, lokal |
| `photo.metadata.revert` | `photo.metadata_revert` | photographer+ | Schreib, lokal |
| `photo.rate` | `photo.rate` | client+ | Schreib, lokal |
| `contract.read` | `contract.get` | admin+ | Lese |
| `contract.create` | `contract.create_draft` | admin+ | Schreib, Entwurf |
| `contract.update` | `contract.update_draft` | admin+ | Schreib, Entwurf |
| `ea.invoice_preparation.read` | `ea.invoice_preparation.list`, `ea.invoice_preparation.next_number` | accounting+ | Lese |
| `ea.invoice_preparation.create` | `ea.invoice_preparation.create` | accounting+ | Schreib, **Entwurf ohne Buchung** |
| `ea.entry.read` | `ea.entry.list`, `ea.month.get` | accounting+ | Lese |
| `ea.export.read` | `ea.export.month` | accounting+ | Lese |
| `notification.read` | `notification.preferences_get` | alle | Lese |
| `notification.opt_in.write` | `notification.opt_in_set` | alle | Schreib, nur eigene Abonnements |
| `user.read` | `user.list_managed` | admin+ | Lese |
| `workflow.project.read` | `workflow.project.list` | admin+ | Lese |
| `workflow.photo_job.read` | `workflow.photo_job.list` | photographer/super_admin | Lese |
| `workflow.project.create` | `workflow.project.create` | admin+ | Schreib, lokal |
| `workflow.project.update` | `workflow.project.update` | admin+ | Schreib, lokal |
| `workflow.project.move` | `workflow.project.move` | admin+ | Schreib, lokal |
| `workflow.project.handoff` | `workflow.project.handoff` | super_admin | Schreib, lokal |
| `workflow.photo_job.create` | `workflow.photo_job.create` | photographer/super_admin | Schreib, lokal |
| `workflow.photo_job.update` | `workflow.photo_job.update` | photographer/super_admin | Schreib, lokal |
| `workflow.photo_job.move` | `workflow.photo_job.move` | photographer/super_admin | Schreib, lokal |
| `workflow.photo_job.handoff` | `workflow.photo_job.handoff` | super_admin | Schreib, lokal |
| `invoice.manual_create` | `manual_invoice_create`, `manual_offer_create` | super_admin | PDF-Render, nicht persistiert |

Die Workflow-Tools adressieren die kanonischen Basen
`/api/management/workflow/projects` und `/api/management/workflow/photo-jobs`;
Projekt-Board und Foto-Board teilen sich einen Datensatz, die Sichtbarkeit
regelt `WorkflowBoardScopeService` (Super-Admin sieht alle, andere Rollen nur
eigene oder zugewiesene Einträge). Einstellungen und einmalige
Konfigurationsoperationen sind gemäß Owner-Entscheidung bewusst ausgeschlossen.
Beide `destroy`-Routen sind Hard Delete und haben keine Permission-ID; die
Handoff-Tools sind Super-Admins vorbehalten.

`ea.document.create`/`ea.document.classify` und `invoice.extract_offer` fehlen,
weil ihre Routen einen hochgeladenen `file`-Parameter verlangen, den
JSON-RPC-Argumente nicht übertragen können. Die vorbereitete Buchhaltung läuft
über `ea.invoice_preparation.create`. Die beiden PDF-Tools rendern Rechnung
bzw. Angebot direkt und geben die Bytes als MCP-Embedded-Resource
(`mimeType: application/pdf`, Basis64-Blob) zurück, mit Dateiname und Größe in
`structuredContent`. Ein Super-Admin kann das PDF so an einen anderen MCP
weitergeben, der es an eine E-Mail anhängt; es wird weder persistiert noch
gebucht oder versendet.

`ea.invoice_preparation.mark_paid` (Buchung), `ea.document.manual_invoice_takeover`
(Belegbuchung), Vertrags-`open`/`close`, alle `DELETE`-Routen, Monatsabschluss,
`sign-all`, Zahlungen, Checkout, Mails, Einladungen und Benachrichtigungsversand
sind **Mensch**-Operationen und haben keine Permission-ID. Für einen MCP-Zugang
gibt es keinen Weg, sie auszuführen — auch nicht über einen anderen Tool-Namen
oder direkten API-Aufruf mit dem Token.

Die eigentliche Buchung (`ea.entry.create` und `ea.entry.update`) bleibt dauerhaft
außerhalb des MCP-Zugangs; über MCP sind ausschließlich vorbereitete Entwürfe und
Reservierungen möglich.

## 6. Entwurf statt Versand

- Verträge besitzen bereits `status: "draft"`; `create`/`update` bleiben im
  Entwurf, `open` (Veröffentlichung mit Join-Token) und `close` (Buchung plus
  Mail) sind Mensch-Operationen.
- Die vorbereitete Rechnung (`ea_invoice_preparations`) ist die buchhalterische
  Entsprechung: sichtbar und bearbeitbar, aber ohne Buchung, bis `mark-paid`
  außerhalb des MCP ausgeführt wird.
- E-Mails haben **keinen** Entwurfsstatus. Ein versandbares `mail_draft` mit
  getrenntem `send` ist erforderlich, damit die Metapher „Entwurf erstellen,
  nicht senden" auch für Mail, Angebot und Einladung gilt; das ist eigene
  Folgearbeit und keine Aufgabe dieses Tokens.
- Die PDF-Tools `manual_invoice_create` und `manual_offer_create` rendern das
  Dokument serverseitig und geben es als Base64-Blob zurück. Es wird nicht
  persistiert, gebucht oder versendet; der Versand bleibt ein anderer MCP oder
  eine Portalaktion. Ein persistierbarer Rechnungsentwurf ist Folgearbeit.

## 7. Selbstverwaltungs-API

Alle Routen unter `auth:api`, self-scoped; fremde IDs ergeben 404.

| Route | Zweck |
|---|---|
| `GET /api/mcp/catalog` | verfügbare Permissions des Nutzers, gruppiert, mit Tool-Namen und Beschreibung |
| `GET /api/mcp/tokens` | eigene Tokens ohne Secret |
| `POST /api/mcp/tokens` | `{name, ttl_days?, scopes[], allowed_ip_ranges?}` → 201 mit `token`, `url`, `name`, `scopes`, `expires_at`, `allowed_ip_ranges` |
| `PUT /api/mcp/tokens/{id}` | `{name?, ttl_days?, scopes[], allowed_ip_ranges?}` → 200 mit dem aktualisierten Token (ohne Secret) |
| `POST /api/mcp/tokens/{id}/secret` | ausdrückliche, auditierte Offenlegung → 200 `{token, secret, url, revealed_at, reveal_count}` mit `Cache-Control: no-store`; fremde, widerrufene oder abgelaufene Zugänge → 404 |
| `DELETE /api/mcp/tokens/{id}` | Widerruf, 200, idempotent |

Response von `GET /api/mcp/catalog` (exakt, ohne `groups`-Feld):
`{permissions: [{id: string, tools: [{name: string, description: string, annotations: {readOnlyHint?: boolean, destructiveHint?: boolean, openWorldHint?: boolean}}]}], ttl_days_max: number}`.
`permissions` ist die bereits auf die **live** Rollen des Nutzers begrenzte, flache Liste; `id` ist die stabile Permission-ID (z. B. `search.read`), `tools` enthält die zugehörigen Tool-Namen mit deutscher Beschreibung, und `ttl_days_max` ist die maximale Laufzeit in Tagen (365). Das Frontend leitet Anzeigegruppen aus dem ID-Präfix und `read_only` aus `annotations.readOnlyHint` ab; die Permission-IDs bleiben die einzige Obergrenze.

`scopes` wird serverseitig gegen die **live** Obergrenze validiert; Hinzufügen
und Entfernen sind innerhalb dieser Obergrenze erlaubt, ein unbekanntes oder
nicht erlaubtes Element ist ein 422-Feldfehler, kein stilles Ignorieren. Die
Schnittmenge wird weiterhin bei jedem `tools/call` neu geprüft; eine spätere
Rollenverkleinerung wirkt sofort. `allowed_ip_ranges` ist optional und muss aus
IPv4/IPv6-Adressen oder CIDR-Blöcken bestehen; ungültige Einträge sind ein
422-Feldfehler. `ttl_days` ist optional; ohne Ablauf wird `expires_at = null`
gespeichert. Token-Payloads enthalten nie `token_hash`, das Secret oder die
Roh-IP; sie liefern `last_used_ip_masked` (IPv4 `x.x.x.*`, IPv6 `…:*`) und
`secret_available`. `allowed_ip_ranges` ist Konfiguration und wird mitgeliefert.
Die Offenlegung ist absichtlich kein GET: sie ist eine explizite Aktion, wird
gedrosselt und auditiert und kann nicht durch Prefetch oder Proxies ausgelöst
werden.

Super-Admin-Auswertung: `GET /api/management/mcp/usage?days=30` hinter
`auth:api`, `management` und `super_admin`. Antwort: `{days, totals, per_user,
per_token, per_tool, daily, rows}` mit Aufrufzahlen, Statusanteilen,
`last_used_at` und Tageszahlen aus `mcp_tool_calls`. `rows` ist die
Frontend-Tabelle mit genau `{user_id, user_name, user_email, token_id,
token_name, usage_count, last_used_at, top_tool}`, gruppiert nach Nutzer und
Token, nach Aufrufzahl sortiert und auf 100 Zeilen begrenzt. IPs erscheinen
ausschließlich als Anzahl (`unique_ips`), nie zeilenweise; Secrets und
Argumente kommen nicht vor. `days` ist auf 1–365 begrenzt.

## 8. Audit

Jeder `tools/call` schreibt genau eine Zeile in `mcp_tool_calls` mit `token_id`,
`tool`, Permission-ID, `status` (`ok|denied|error`), Brand, Nutzer-ID,
Zeitpunkt, `ip_address` (D-50) und `user_agent`. Das Secret, rohe Argumente,
E-Mail-Adressen und Dateiinhalte erscheinen nie; der begleitende Log-Eintrag
enthält nur explizit erlaubte, PII-freie **Schlüssel** (etwa IDs), niemals
Werte. Fehlgeschlagene Scope-Prüfungen werden auditiert, damit ein
Abfrageversuch eines fremden Tools nachvollziehbar bleibt. Die IP wird nur in
der Super-Admin-Aggregation als Anzahl ausgewiesen. Jede Offenlegung schreibt
zusätzlich eine Zeile in `mcp_token_reveals` mit `token_id`, `user_id`, IP und
Zeitpunkt; Secret, URL und Hash erscheinen dort nicht.

## 8.1 Drosselung und ungültige Zugänge

- `throttle:mcp`: 120 Anfragen/Minute je Token-Hash (konfigurierbar in
  `config/mcp.php`, `MCP_THROTTLE_PER_TOKEN`), nie je Klartext. Ohne gültigen
  Token greift ein IP-Bucket.
- `throttle:mcp-global`: 600 Anfragen/Minute (konfigurierbar,
  `MCP_THROTTLE_GLOBAL`), Schlüssel ist die aktive Marke oder ersatzweise die
  vertrauenswürdige IP — ein einzelner Client kann die Grenze nicht durch viele
  Tokens umgehen.
- Fail2ban: zehn ungültige Credentials pro Quell-IP in fünf Minuten sperren
  diese IP für fünfzehn Minuten. Die Zählung nutzt den atomaren
  `AtomicRateCounter` (D-38); die Antwort ist für gesperrte Quellen ein
  einheitlicher `429` mit `Retry-After`, unabhängig davon, ob der vorgelegte
  Token existierte. Der Sperr-Log enthält nur die IP. **Ungültige Versuche
  löschen oder widerrufen kein Token** — ein Ratenlimit darf keine
  Bestandsdaten verändern. Die optionale IP-Liste pro Zugang ist
  Nutzerkonfiguration und wirkt als Allowlist; sie ist nicht die Fail2ban-Sperre.

## 9. Einrichtung (DE)

1. Im Portal unter **Profil → MCP-Zugänge** auf „Zugang erstellen" klicken,
   einen Namen vergeben und genau die Operationen auswählen, die der AI-Assistent
   brauchen darf. Weniger ist immer sicher als mehr.
2. Die angezeigte URL kopieren. Sie enthält das Secret und ist wie ein Passwort
   zu behandeln: nicht in Chats, Tickets oder Repositories einfügen. Falls sie
   später erneut gebraucht wird, **URL anzeigen** am Zugang aufrufen — die
   Offenlegung ist auditiert, dreht das Secret nicht und setzt keine neue URL.
3. In ChatGPT: **Einstellungen → Connectors → Custom MCP server hinzufügen**,
   die URL einfügen und den Hinweis zu Drittanbieter-Servern bestätigen. Danach den
   Connector aktivieren. Tools, die das Portal als schreibend markiert, fragen
   vor der Ausführung nach Bestätigung.
4. In Claude: **Einstellungen → Connectors → Add custom connector**, Remote-MCP
   auswählen und dieselbe URL eintragen. Alternativ kann die Basis-URL
   `/api/mcp` mit `Authorization: Bearer <secret>` konfiguriert werden.
5. Zum Widerruf den Zugang in der Liste entfernen. Bestehende Client-Verbindungen
   verlieren damit sofort ihre Berechtigung; eine neue Verbindung ist nötig.

## 10. Nachweise

- Backend Feature-Tests: Token-Erzeugung, verschlüsselte Kopie statt Klartext,
  erneute Offenlegung nur für den Owner (fremde ID → 404, `no-store`, Audit ohne
  Secret), Hash bleibt Auth-Lookup, Widerruf/Ablauf, Rollen-Obergrenze,
  `tools/list` entspricht Scopes, **direkter `tools/call` ohne Scope wird
  abgelehnt**, Markenisolation, Audit ohne Secret. Unit-Tests für Registry,
  Permission-Schnitt, `encrypted`-Cast und Schlüsselrotation.
- Tool-Tests: Happy-Path und Rollenablehnung für Workflow-, PDF- und
  Buchhaltungs-Tools; PDF-Antwort mit `application/pdf`-Blob ohne Persistenz.
- Frontend Unit-Tests für Ableitungslogik (Obergrenze, nur Änderung innerhalb
  der Obergrenze), Offenlegung und `secret_available`.
- Playwright: `frontend/tests/e2e/client/mcp-access.spec.ts` mit
  `{ tag: ['@feature:mcp'] }`, Main-scoped Dialoge. Die Suite läuft in der CI;
  auf diesem Host wird sie nicht lokal ausgeführt.
- Gates: `pnpm lint:fix && pnpm build`, `php artisan test`, `ratchet check`.

## Related

- [D-139](../owner-decisions.md#d-139-mcp-zugänge-sind-widerrufbare-capability-tokens-mit-rollen-obergrenze)
- [Roles & Access Management](../auth/01-roles-and-access.md)
- [Roles & RBAC](../auth/03-roles-and-rbac.md)
- [Per-User Settings Pattern](../infrastructure/26-per-user-settings.md)
- [EAR API contract](../ea/06-api-contracts.md)
