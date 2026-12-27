---
domain: mcp
topic: access-tokens-and-tool-permissions
status: active
---

# MCP-Zugänge: widerrufbare Tokens mit feingranularen Tool-Rechten

Vertrag für [D-139](01-access-tokens-and-tool-permissions.md#d-139-mcp-zugänge-sind-widerrufbare-capability-tokens-mit-rollen-obergrenze)
und [D-140](01-access-tokens-and-tool-permissions.md#d-140-die-mcp-grenze-ist-die-portal-benachrichtigung-nicht-die-kunden-sichtbarkeit).
Die Begriffe „Entwurf", „Obergrenze" und „Benachrichtigung" sind dort normativ definiert.

## 1. Ziel und Abgrenzung

Das Portal stellt seine bestehenden `/api`-Funktionen als **Remote-MCP-Server** bereit.
Ein Nutzer erzeugt selbst einen Zugang, erhält eine URL als Secret und trägt sie in
ChatGPT, Claude oder einen anderen MCP-Client ein. Der Zugang ist an diesen Nutzer
gebunden, jederzeit widerrufbar und darf ausschließlich Operationen ausführen, die
der Nutzer opt-in aktiviert hat **und** die seine live Rolle erlaubt.

Kein Bestandteil dieses Vertrags ist eine externe Server-zu-Server-Integration, ein
`Idempotency-Key`-Vertrag, ein Rate-Limit-Vertrag für Dritte oder eine Wiederbelebung
der gepinnten OpenAPI ([D-71](../ea/06-api-contracts.md#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract),
[D-72](../auth/01-roles-and-access.md#d-72-no-service-to-service-scope-tokens-for-the-ku-online-client)).

## 2. Transport und Protokoll

- **Ein Endpunkt:** `POST /api/mcp/{secret}`. Nur POST, kein GET, kein SSE, keine
  `Mcp-Session-Id`, keine Subscriptions. Antwort ist immer ein einzelnes JSON-Objekt
  (`Content-Type: application/json`). Clients senden
  `Accept: application/json, text/event-stream`, `Content-Type: application/json`
  und `MCP-Protocol-Version`.
- **Secret:** langes Opaque-Token als Pfadsegment. Alternativ akzeptiert derselbe
  Endpunkt `Authorization: Bearer <secret>` ohne Pfadsegment (`/api/mcp`). Ein
  Query-Parameter ist **nicht** erlaubt — die Auth-Spezifikation verbietet Tokens
  in der Query. Die Pfadsegmente `catalog`, `tokens` und `files` sind reserviert
  und keine gültigen Secrets für die Pfadform. Das Secret erscheint nie in Logs
  oder Audit-Einträgen und nie in einer Listenantwort; die einzige Ausnahme ist
  die ausdrückliche Offenlegung mit `Cache-Control: no-store`. Zugriffslogs
  maskieren das Pfadsegment.
- **Dual-Era:** Der Server antwortet auf die Legacy-Sequenz
  `initialize` → `notifications/initialized` → `tools/list` → `tools/call`
  (Protokollversion `2025-11-25`, ohne moderne Antwortfelder) und zusätzlich auf
  `server/discover`. `DiscoverResult` meldet
  `supportedVersions: ["2026-07-28", "2025-11-25"]` (höchste Version zuerst, der
  Client wählt daraus), `resultType: "complete"`, `capabilities`, `ttlMs`,
  `cacheScope` und die Server-Identität in
  `_meta["io.modelcontextprotocol/serverInfo"]`. `protocolVersion` ist kein
  Discover-Feld und bleibt der `initialize`-Antwort vorbehalten. Modern-only
  würde Legacy-Clients ausschließen, weil es kein Fall-Forward gibt.
  Für 2026-07-28 tragen alle Antworten `resultType: "complete"`. Cachebare
  Antworten (`initialize`, `tools/list`, `server/discover`) zusätzlich `ttlMs`
  und `cacheScope: "private"` — `initialize` behält dabei seine Legacy-
  `protocolVersion`; `tools/call` trägt nur `resultType` und keine Cache-Felder.
  Erlaubte `cacheScope`-Werte sind `public` und `private`; weil die
  Tool-Auswahl an Nutzer und Zugang gebunden ist, ist `private` verpflichtend.
  Unabhängig davon tragen alle HTTP-Antworten des JSON-RPC-Endpunkts
  `Cache-Control: private, no-store`, auch JSON-RPC-Fehler. Erfolgsantworten
  können Link-Credentials wie `creator_sign_link`, `join_link` oder `sign_link`
  enthalten; `ttlMs` und `cacheScope` sind Protokollmetadaten und setzen die
  HTTP-Cache-Regel nicht außer Kraft.
- **Protokollheader:** Der Request trägt
  `_meta["io.modelcontextprotocol/protocolVersion"]` unter `params`; die
  Top-Level-Position bleibt nur für ältere Clients als Fallback erhalten.
  Bei `2026-07-28` müssen `MCP-Protocol-Version` und `Mcp-Method` mit Version
  bzw. Methode im Body übereinstimmen; eine Abweichung wird mit HTTP 400 und
  JSON-RPC `-32020` abgelehnt. Legacy-Requests ohne diese Header bleiben gültig.
- **Datei-Transport (Welle 5):** Ein binäres Ergebnis bis
  `MCP_FILE_BASE64_MAX_BYTES` (Default 10 MB) wird als MCP-Embedded-Resource
  mit Base64-Blob ausgeliefert. Ein größeres Ergebnis wird **nicht gepuffert**:
  der Tool-Aufruf liefert `transport: "url"` mit einer kurzlebigen
  (`MCP_FILE_URL_TTL_SECONDS`, Default 600 s), **einmalig** verwendbaren
  signierten URL auf `/api/mcp/files/download`. Die Signatur deckt Token,
  Tool, Argumente und Host; jeder Abruf prüft Token, Marke, Live-Rolle und
  Scope erneut, bevor die Portal-Route erneut läuft. Das MCP-Secret und die
  Dateibytes stehen nie in der URL, im Audit oder im Log. Uploads nutzen
  denselben Mechanismus in Gegenrichtung über `/api/mcp/files/upload`.
  Erfolgreiche und fehlerhafte HTTP-Antworten dieser signierten Einmal-Transfers
  tragen `Cache-Control: private, no-store`.
  Caddys Access-Logs lassen bei signierten Download- und Upload-URLs den
  gesamten Query-String weg, weil er Signatur und Transfer-Payload enthält.
- **Capability:** nur `tools`. Keine Prompts, keine Resources, keine Elicitation.
- **Schemas:** `inputSchema.properties` ist immer ein JSON-Objekt; Tools ohne
  Parameter melden `{}`, nie `[]`.
- **Fehler:** JSON-RPC-Envelope `{jsonrpc, id, error: {code, message, data?}}`.
  Ein nicht im Token enthaltenes Tool ist `-32601` (`Method not found`) — die
  Existenz eines fremden Tools wird nicht verraten. Ungültige Argumente sind
  `-32602`. Tool-Ausführungsfehler werden als `tools/call`-Ergebnis mit
  `isError: true` geliefert, nicht als JSON-RPC-Fehler.
- **Annotationen:** Jedes Tool deklariert explizit `readOnlyHint`,
  `destructiveHint` und `openWorldHint` — die Defaults (`false`/`true`/`true`)
  würden Client-Konfermierungen falsch auslösen. Alle Katalog-Tools sind
  `openWorldHint: false`; Soft-Delete-Tools tragen `destructiveHint: true`, alle
  übrigen `destructiveHint: false`; `readOnlyHint: true` gilt nur für Tools
  ohne schreibende Nebenwirkungen. `order.status` bleibt zur Kompatibilität in
  der stabilen Permission `order.read`, erhält wegen der möglichen Persistierung
  verifizierter Zahlungsänderungen aber `readOnlyHint: false`.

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
9. **Eine Capability pro Permission-ID.** `tools/list` filtert pro
   Permission-ID anhand der dort deklarierten Capability; der Aufruf prüft die
   Capability des einzelnen Tools. Eine gemischte Gruppe zeigt deshalb mehr
   Tools, als der Aufruf erlaubt. `stats.logs` liegt darum in
   `stats.admin.read` (admin), `stats.summary` bleibt in `stats.read`
   (photographer) — #366. Ein Test hält für jede Permission-ID genau eine
   Capability fest.

## 5. Tool-Katalog

Permission-IDs sind stabil und werden nie umbenannt. „Mensch" kennzeichnet
Operationen, die nach D-140 nicht im MCP angeboten werden, sondern einer
Separataktion im Portal vorbehalten sind — insbesondere jeden
Benachrichtigungsversand.

**Katalogumfang (Messung, #365):** `McpToolRegistry::TOOLS` enthält **235
Tool-Definitionen** in **128 Permission-IDs** mit 235 eindeutigen Tool-Namen.
Reproduzierbar im Backend:

```bash
php -r 'require "vendor/autoload.php"; $a = require "bootstrap/app.php";
$a->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
$t = (new ReflectionClass(App\Services\Mcp\McpToolRegistry::class))->getConstant("TOOLS");
$d = 0; $n = [];
foreach ($t as $g) foreach ($g as $x) { $d++; $n[$x["name"]] = true; }
printf("permissions=%d definitions=%d unique=%d\n", count($t), $d, count($n));'
```

`McpCatalogCompletenessTest` sichert die Routenabdeckung, nicht die
Gesamtzahl; ein neues Tool erhöht die Zahl, ohne einen Hardcode-Test zu
brechen.

**Hinweis zu `ea.document.group_batch`:** Das Batch-Tool kann eine
Zuordnung nicht lösen: ein übergebenes `group_id: null` scheitert an der
int-Typisierung, und das Weglassen von `group_id` ohne vollständige neue
Gruppe (`group_name` + `group_business_share`) erfüllt die
Gruppenanforderungen nicht. Zum Lösen der Zuordnung eines einzelnen
Belegs `ea.document.group` mit `id` aufrufen und `group_id` weglassen.

| Permission-ID | Tool | Rolle | Klasse |
|---|---|---|---|
| `search.read` | `search.query`, `search.locations` | alle | Lese |
| `gallery.read` | `gallery.list_managed`, `gallery.get`, `gallery_group.get`, `gallery.rating_status`, `gallery.export_ratings` | photographer+ | Lese |
| `gallery.create` | `gallery.create` | photographer+ | Schreib, lokal |
| `gallery.update` | `gallery.update`, `gallery.sync_access` | photographer+ | Schreib, lokal, ohne Versand |
| `gallery.sync_photographers` | `gallery.sync_photographers` | photographer+ | Schreib, lokal, ohne Versand |
| `gallery.group.create` | `gallery_group.create` | photographer+ | Schreib, lokal |
| `gallery.group.update` | `gallery_group.update` | photographer+ | Schreib, lokal, ohne Versand |
| `gallery.group.sync_photographers` | `gallery_group.sync_photographers` | photographer+ | Schreib, lokal, ohne Versand |
| `gallery.group.delete` | `gallery.group.delete` | photographer+ | Soft-Delete |
| `photo.version.read` | `photo.metadata_get`, `photo.context` | photographer+ | Lese |
| `photo.metadata.update` | `photo.metadata_update` | photographer+ | Schreib, lokal |
| `photo.metadata.revert` | `photo.metadata_revert` | photographer+ | Schreib, lokal |
| `photo.rate` | `photo.rate` | client+ | Schreib, lokal |
| `contract.read` | `contract.list`, `contract.get`, `contract.templates.list`, `contract.instances` | super_admin | Lese |
| `contract.create` | `contract.create_draft` | super_admin | Schreib, Entwurf |
| `contract.update` | `contract.update_draft`, `contract.draft.append`, `contract.draft.patch` | super_admin | Schreib, Entwurf |
| `contract.open` | `contract.open` | super_admin | Schreib, Join-Link ohne Mail |
| `contract.signer.add` | `contract.signer.add`, `contract.signer.add_self`, `contract.signer.link` | super_admin | Schreib/Lese, Unterzeichner aus Kunde oder angemeldetem Benutzer, persönlicher Link; `delivery` (`email`/`link`) wird gespeichert, über MCP nie versendet |
| `text_snippet.read` | `text_snippet.list`, `text_snippet.get` | super_admin | Lese |
| `text_snippet.create` | `text_snippet.create` | super_admin | Schreib, HTML wird bereinigt |
| `text_snippet.update` | `text_snippet.update` | super_admin | Schreib, HTML wird bereinigt |
| `quote.read` | `quote.decode_link` | alle | Lese, Angebotslink ohne Checkout |
| `quote.link.create` | `quote.link.create` | admin+ | Schreib, Angebotslink ohne Mail |
| `invite.link.create` | `invite.link.create` | photographer+ | Schreib, Einladungslink ohne Mail |
| `invite.update` | `invite.update` | photographer+ | Schreib, Benennung ohne Versand |
| `invite.read` | `invite.list` | photographer+ | Lese, Einladungsliste mit rohem Token (zugangsdatenhaltig) |
| `action.draft.create` | `action.draft.create` | admin+ | Schreib, Aktionsentwurf |
| `action.draft.get` | `action.draft.get` | admin+ | Lese, Aktionsentwurf |
| `action.draft.read` | `action.draft.list` | admin+ | Lese |
| `action.draft.update` | `action.draft.update` | admin+ | Schreib, Aktionsentwurf |
| `action.draft.preview` | `action.draft.preview` | admin+ | Lese, Aktionsentwurf |
| `action.draft.delete` | `action.draft.delete` | admin+ | Soft-Delete |
| `ea.invoice_preparation.read` | `ea.invoice_preparation.list`, `ea.invoice_preparation.next_number` | accounting+ | Lese |
| `ea.invoice_preparation.create` | `ea.invoice_preparation.create` | accounting+ | Schreib, **Entwurf ohne Buchung** |
| `ea.invoice_preparation.mark_paid` | `ea.invoice_preparation.mark_paid` | accounting+ | Schreib, Buchung ohne Abschluss oder Mail |
| `ea.invoice_preparation.delete` | `ea.invoice_preparation.delete` | accounting+ | Soft-Delete |
| `ea.entry.read` | `ea.entry.list`, `ea.month.get` | accounting+ | Lese |
| `ea.entry.create` | `ea.entry.create`, `ea.entry.import`, `ea.entry.invoice_correction`, `ea.entry.barter`, `ea.entry.internal_expense` | accounting+ | Schreib, Buchung/Import, Datei-Transport beim Import |
| `ea.entry.update` | `ea.entry.update` | accounting+ | Schreib, Buchung im offenen Buchungsmonat |
| `ea.entry.delete` | `ea.entry.delete` | accounting+ | Soft-Delete |
| `ea.period.write` | `ea.month.create`, `ea.month.create_year` | accounting+ | Schreib, Monate ohne Abschluss |
| `ea.analytics.read` | `ea.summary`, `ea.analytics`, `ea.analytics.by_income_type`, `ea.analytics.by_expense_type`, `ea.analytics.by_project`, `ea.reconciliation`, `ea.years` | accounting+ | Lese |
| `ea.reference.read` | `ea.reference`, `ea.help_texts`, `ea.kinds`, `ea.ausfuellhilfe` | accounting+ | Lese |
| `ea.settings.read` | `ea.settings.get` | accounting+ | Lese |
| `ea.settings.write` | `ea.settings.update`, `ea.settings.opening_balances`, `ea.kinds.update` | super_admin | Schreib, Kataloge und Startsalden |
| `ea.assets.read` | `ea.assets.list`, `ea.assets.compare`, `ea.assets.plan`, `ea.asset.share_simulation`, `ea.asset_groups.list` | accounting+ | Lese, Vergleichsrechner ohne Persistenz |
| `ea.assets.write` | `ea.asset.create`, `ea.asset.update`, `ea.asset.carry_over`, `ea.asset.switch_to_linear`, `ea.asset.switch_directory`, `ea.asset.book_depreciation`, `ea.asset.dispose`, `ea.asset.dispose_undo`, `ea.asset.document_attach`, `ea.asset.document_detach`, `ea.asset_group.create`, `ea.asset_group.update`, `ea.asset_group.assign`, `ea.asset_group.unassign` | accounting+ | Schreib, Anlagegüter ohne Monatsabschluss oder Löschung |
| `ea.travel.read` | `ea.travel.list` | accounting+ | Lese |
| `ea.travel.write` | `ea.travel.create`, `ea.travel.document_attach`, `ea.travel.document_clear` | accounting+ | Schreib, Reisen ohne Monatsabschluss oder Löschung |
| `ea.calc` | `ea.vat.calc`, `ea.travel.calc`, `ea.est.calc` | accounting+ | Lese, reine Berechnung ohne Persistenz |
| `ea.hours.read` | `ea.hours.list` | accounting+ | Lese |
| `ea.hours.write` | `ea.hour.create` | accounting+ | Schreib |
| `ea.warehouse.read` | `ea.warehouse.list` | accounting+ | Lese |
| `ea.warehouse.write` | `ea.warehouse.create` | accounting+ | Schreib |
| `ea.signatures.read` | `ea.signatures.list` | accounting+ | Lese; Sign-all bleibt Mensch-Aktion |
| `ea.signatures.write` | `ea.signature.create` | accounting+ | Schreib, externer Signatur-Eintrag |
| `ea.document.create` | `ea.document.create`, `ea.document.create_with_ocr`, `ea.document.ocr`, `ea.document.intake_classify`, `ea.document.signed_upload`, `ea.document.monthly_signed_upload`, `ea.document.position.create`, `ea.document.group`, `ea.document.group_batch`, `ea.document.correction` | accounting+ | Schreib, Datei-Transport; OCR prüft nur |
| `ea.pdf.read` | `ea.pdf.month`, `ea.pdf.annual`, `ea.pdf.assets`, `ea.pdf.ausfuellhilfe`, `ea.pdf.nutzungseinlage_beleg`, `ea.pdf.interne_ausgabe` | accounting+ | Lese, Datei-Transport (Base64/URL) |
| `ea.export.read` | `ea.export.month`, `ea.export.year` | accounting+ | Lese, Datei-Transport (Base64/URL) |
| `notification.read` | `notification.preferences_get` | alle | Lese |
| `notification.opt_in.write` | `notification.opt_in_set`, `notification.group_opt_in_set` | alle | Schreib, nur eigene Abonnements |
| `user.read` | `user.list_managed` | admin+ | Lese |
| `role.read` | `role.list` | super_admin | Lese, Rollen |
| `user.update` | `user.update` | super_admin | Schreib, Rollen und Zuordnungen |
| `order.read` | `order.list`, `order.get`, `order.status` | alle | Eigene Bestellungen; `order.status` gleicht mit Mollie ab und kann verifizierte Zahlungs- und Bestelldaten persistieren (`readOnlyHint: false`) |
| `order.management.read` | `order.list_managed` | admin+ | Lese, Bestellungen der eigenen Marke |
| `order.management.update` | `order.update_status`, `order.link_workflow_project`, `order.unlink_workflow_project` | admin+ | Schreib; Statuswechsel behalten die Mollie-Prüfungen, Projektverknüpfung ohne Versand |
| `workflow.project.read` | `workflow.project.list` | admin+ | Lese |
| `workflow.photo_job.read` | `workflow.photo_job.list` | photographer/super_admin | Lese |
| `workflow.project.create` | `workflow.project.create` | admin+ | Schreib, lokal |
| `workflow.project.update` | `workflow.project.update` | admin+ | Schreib, lokal |
| `workflow.project.move` | `workflow.project.move` | admin+ | Schreib, lokal |
| `workflow.project.handoff` | `workflow.project.handoff` | super_admin | Schreib, lokal |
| `workflow.project.delete` | `workflow.project.delete` | admin+ | Soft-Delete |
| `workflow.photo_job.create` | `workflow.photo_job.create` | photographer/super_admin | Schreib, lokal |
| `workflow.photo_job.update` | `workflow.photo_job.update` | photographer/super_admin | Schreib, lokal |
| `workflow.photo_job.move` | `workflow.photo_job.move` | photographer/super_admin | Schreib, lokal |
| `workflow.photo_job.handoff` | `workflow.photo_job.handoff` | super_admin | Schreib, lokal |
| `workflow.photo_job.delete` | `workflow.photo_job.delete` | photographer/super_admin | Soft-Delete |
| `product.read` | `product.list` | super_admin | Lese |
| `product.create` | `product.create` | super_admin | Schreib, ganze Cent |
| `product.update` | `product.update` | super_admin | Schreib, ganze Cent |
| `product.delete` | `product.delete` | super_admin | Soft-Delete |
| `org.read` | `org.list`, `org.get` | admin+ | Lese, Organisationen der eigenen Marke |
| `org.create` | `org.create` | admin+ | Schreib, Organisation anlegen |
| `org.update` | `org.update` | admin+ | Schreib, Organisation ändern |
| `org.sync` | `org.sync_users`, `org.sync_groups` | admin+ | Schreib, Mitgliedschaften und Galeriegruppen |
| `org.collective_invoice` | `org.collective_invoice` | admin+ | Schreib, Kollektivrechnung ohne Versand |
| `customer.read` | `customer.list` | super_admin | Lese, Kunden der eigenen Marke |
| `customer.create` | `customer.create` | super_admin | Schreib, Kunde anlegen |
| `customer.update` | `customer.update` | super_admin | Schreib, Kunde ändern |
| `model.read` | `model.list` | admin+ | Lese, Modelle der eigenen Marke inkl. Kontakt- und Foto-Metadaten |
| `model.contact_sheet` | `model.contact_sheet`, `model.contact_sheet_bulk` | admin+ | Lese, Datei-Transport (Base64/URL), kein Versand |
| `model_invite.read` | `model_invite.list` | admin+ | Lese, Registrierungseinladungen mit Link-Credential; Versand und Widerruf bleiben Mensch-Aktionen |
| `model.primary_photo` | `model.set_primary_photo` | admin+ | Schreib, Hauptbild (nur öffentliche Fotos) |
| `model.access_link` | `model.access_link_create`, `model.access_link_revoke` | admin+ | Schreib, 24h-Profil-Link; der Link ist ein Bearer-Credential |
| `model.contact_sheet_share` | `model.contact_sheet_share` | admin+ | Schreib, 7-Tage-Extern-Link für bis zu 25 Modelle; kein Versand |
| `text_snippet.delete` | `text_snippet.delete` | super_admin | Soft-Delete |
| `coupon.read` | `coupon.list`, `coupon.list_for_gallery`, `coupon.list_for_group`, `coupon.validate` | photographer+ | Lese |
| `coupon.create` | `coupon.create`, `coupon.create_for_gallery`, `coupon.create_for_group` | photographer+ | Schreib, lokal |
| `coupon.update` | `coupon.update` | photographer+ | Schreib, lokal |
| `coupon.delete` | `coupon.delete` | admin+ | Soft-Delete |
| `lightroom_catalog.read` | `lightroom_catalog.list` | photographer+ | Lese, eigene Kataloge |
| `lightroom_catalog.create` | `lightroom_catalog.create` | photographer+ | Schreib, lokal |
| `lightroom_catalog.update` | `lightroom_catalog.update` | photographer+ | Schreib, lokal |
| `lightroom_catalog.delete` | `lightroom_catalog.delete` | photographer+ | Soft-Delete |
| `trash.read` | `trash.list` | admin+ | Lese |
| `trash.restore` | `trash.restore` | admin+ | Schreib, Wiederherstellung |
| `invoice.manual_create` | `manual_invoice_create`, `manual_offer_create` | super_admin | PDF-Render, nicht persistiert |
| `invoice.manual_preview` | `manual_invoice_preview`, `manual_offer_preview` | super_admin | PDF-Vorschau ohne Nummernreservierung, nicht persistiert |
| `settings.read` | `settings.brand_config`, `settings.license_pricing`, `settings.calculator_terms` | alle | Lese, öffentliche Endpunkte ohne Bank-/Firmendaten |
| `settings.license_terms.read` | `settings.license_terms` | super_admin | Lese, vollständige Preisparameter in ganzen Cent |
| `settings.management.read` | `settings.watermark_get`, `settings.watermark_svg`, `settings.brand_settings`, `settings.system_info` | admin+ | Lese, keine Konfigurationsänderung |
| `settings.volume_presets.read` | `settings.volume_presets` | photographer+ | Lese, Staffelpreise in ganzen Cent |
| `settings.write` | `settings.watermark_opacity`, `settings.billing_details_get`, `settings.billing_details_update`, `settings.license_terms_update`, `settings.brand_settings_update`, `settings.license_use_case_create`, `settings.license_use_case_update`, `settings.license_modifier_create`, `settings.license_modifier_update`, `settings.volume_preset_create`, `settings.volume_preset_update`, `settings.volume_preset_set_default` | super_admin | Schreibzugriffe auf Einstellungen und Bankdaten, ganze Cent; Hard-Deletes, Test-Mail und alle D-140-Aktionen bleiben ausgeschlossen |
| `stats.read` | `stats.summary` | photographer+ | Lese, Rollen- und Markenbereich |
| `stats.admin.read` | `stats.logs` | admin+ | Lese, Download-Protokolle der eigenen Marke |
| `mcp.usage.read` | `mcp.usage` | admin+ | Lese, Nutzungsstatistik ohne Token-Geheimnisse |
| `photo.read` | `photo.download` | alle | Lese, Datei-Transport (Base64/URL) |
| `photo.upload` | `photo.upload` | photographer+ | Schreib, Datei-Transport, ohne Versand |
| `gallery.download` | `gallery.download_zip` | alle | Lese, Datei-Transport (Base64/URL) |
| `contract.download` | `contract.download` | super_admin | Lese, Datei-Transport (Base64/URL) |
| `order.download` | `order.invoice`, `order.download_zip` | alle | Lese, eigene Bestellungen, Datei-Transport |
| `model.download` | `model.photo_download`, `model.age_proof_download` | admin+ | Lese, Datei-Transport (Base64/URL) |
| `customer.download` | `customer.identity_document_download` | super_admin | Lese, sensibles Dokument, Datei-Transport |
| `ea.document.read` | `ea.document.list`, `ea.document.positions`, `ea.document.download`, `ea.document.signed_download`, `ea.document.preview` | accounting+ | Lese; Downloads über Datei-Transport (Base64/URL) |
| `customer.upload` | `customer.identity_document_upload` | super_admin | Schreib, sensibles Dokument, Datei-Transport |
| `invoice.extract_offer` | `invoice.extract_offer` | super_admin | Lese, Datei-Transport, nicht persistiert |

Wave 2a ergänzt **lesende** Einstellungs- und Statistik-Tools, Wave 2b die
zugehörigen **Schreibzugriffe**; die früher pauschale Aussage, Einstellungen
seien vollständig ausgeschlossen, ist damit überholt. Ausgeschlossen bleiben
Versandpfade, Hard-Deletes, Test-Mail, Mollie-Diagnose, der Watermark-Upload
und die in D-140 genannten Mensch-Aktionen. Bankdaten sind über MCP ausschließlich für
Super-Admins les- und schreibbar (`settings.write`), auch wenn die Portal-Route
`GET /settings/billing-details` selbst nur `auth:api` verlangt, weil Clienten
die Bankverbindung für den Kauf auf Rechnung brauchen. Ebenso ist
`PUT /management/settings/license-terms` in der Portal-Route nur über
`management` (Admin eingeschlossen) geschützt; die MCP-Capability `super_admin`
ist bewusst strenger als diese Routen. Weil `permissionsFor()` und `catalogFor()` die
Rollen-Obergrenze je Permission-ID aus deren erster Definition lesen, erhalten
unterschiedlich geschützte Routen eigene stabile IDs. Die drei öffentlichen
Routen `/settings/brand-config`, `/settings/license-pricing` und
`/settings/calculator-terms` liegen außerhalb von `auth:api` und tragen die
niedrigste Registry-Capability `all` (ein MCP-Token setzt weiterhin einen
persistierten, markengebundenen Nutzer voraus). `/settings/license-terms` liegt
in `auth:api` plus `super_admin`. Wasserzeichen-, Marken- und System-Reads
liegen in `auth:api` plus `management`; `ManagementMiddleware` lässt diese
Pfade nur Administratoren (und Super-Admins) zu. Die Pfade
`/management/settings/volume-presets` und `/management/stats` stehen dort
zusätzlich Fotografen offen; `/management/stats` zusätzlich Org-Admins. Die
Registry-Capability `photographer` deckt Fotografen, Admins und Super-Admins
ab, aber keine Org-Admins — Org-Admins erreichen `stats.summary` deshalb nicht
über MCP, obwohl sie die Portal-Route lesen dürfen. Sie schließt außerdem
Buchhaltung ein, die `ManagementMiddleware` an diesen Pfaden abweist: Der
Katalog zeigt dort also ein Tool, die live Route verweigert die Ausführung.

Wave 4a ergänzt Organisationen und Kunden. Die Org-Routen liegen in
`auth:api` + `management`; `ManagementMiddleware` lässt dort auch Fotografen
und Org-Admins unter `api/management/orgs*` zu, der Controller beschränkt
Schreibzugriffe jedoch auf Administratoren (bzw. die eigene Organisation des
Org-Admins). Die Registry-Capability `admin` ist deshalb bewusst strenger als
die reine Routen-Obergrenze und deckt Administratoren und Super-Admins ab.
Die drei Kundenrouten liegen im verschachtelten `super_admin`-Block und tragen
dementsprechend `super_admin`; ein reiner Admin sieht sie weder in
`tools/list` noch erreicht er sie über `tools/call`. Die Argumente folgen den
Validierungen von `OrgController` und `CustomerController`: bei Organisationen
`name` und `invoice_frequency` (immediate/monthly/quarterly) sowie optionale
Cent-Beträge als ganze Zahlen, bei Kunden optionalen Kontaktfeldern.
Ausgeschlossen bleiben `DELETE /management/orgs/{id}` und
`DELETE /management/customers/{id}` (Hard-Deletes) sowie
`POST /management/orgs/{id}/invites` (D-140-Versand).
`POST /management/orgs/{id}/collective-invoice` ist über
`org.collective_invoice` erreichbar: der Handler erzeugt die Rechnung ohne
Mailversand. Die beiden
Identity-Document-Routen nutzen den Datei-Transport aus Welle 5 (Download) und
Welle 5b (Upload).

Wave 3 ergänzt `invite.list`, `role.list`, `user.update` und `order.status`.
Die Einladungsliste liefert das rohe Token; der vollständige Link lautet
`<frontend_url>/invite/{token}`. Sie ist zugangsdatenhaltig und nur für eigene
Galerien gedacht: `GalleryInvite` hat kein E-Mail-Feld (nur `name`), die Suche
erfolgt also über Galerie plus Einladungs-ID bzw. Token und nicht über eine
E-Mail-Adresse. `order.status` vermeidet `pay` bewusst im Namen (D-140
Forbidden-Name-Guard), ist auf die eigenen Bestellungen des Aufrufers begrenzt
und trägt wegen der möglichen Persistierung verifizierter Zahlungsänderungen
`readOnlyHint: false`.

Wave 4b ergänzt Modelle (`model.list`, `model.set_primary_photo`,
`model.access_link_create`, `model.access_link_revoke`,
`model.contact_sheet_share`). Die Routen liegen in `auth:api` + `management`
und der Controller gated sie über `AdminOnly::authorizeAdmin()` (Admin oder
Super-Admin); die Registry-Capability `admin` entspricht dieser Grenze.
`lifecycle_status=inactive|expired|all` verlangt zusätzlich Super-Admin, was der
Controller live mit 403 durchsetzt. Der Profil-Link und der Contact-Sheet-Link
sind Bearer-Credentials: sie werden als Ergebnis zurückgegeben, aber weder in
`mcp_tool_calls` noch in Logs geschrieben; `model.access_link_revoke`
widerruft nur die Links, es löscht keine Datei. Die binären Downloads laufen
über den Datei-Transport (Welle 5). Ausgeschlossen bleiben der Foto-/Altersnachweis-Upload (dafür gibt es
keinen Management-Endpunkt; er läuft über die menschliche Model-Profil-Seite)
und `DELETE /management/models/{customer}` (DSGVO-Hard-Delete).

Welle 5 ergänzt den Datei-Transport für **Downloads** (`photo.download`,
`gallery.download_zip`, `contract.download`, `order.invoice`,
`order.download_zip`, `model.photo_download`, `model.age_proof_download`,
`customer.identity_document_download`, `ea.document.download`,
`ea.document.signed_download`, `ea.document.preview`). Kleine Ergebnisse
kommen als Base64-Resource, große als einmalige signierte URL; die Bytes werden
nie in `mcp_tool_calls` oder Logs geschrieben. `customer.identity_document_download`
bleibt Super-Admins vorbehalten.

Welle 5b ergänzt die **Uploads** über denselben Transport: kleine Dateien als
`content_base64` (bis `MCP_FILE_BASE64_MAX_BYTES`), größere über eine einmalige
signierte Upload-URL auf `/api/mcp/files/upload`, deren Body-Feld und
Dateiname/MIME-Typ in der Signatur stehen. Aufgenommen sind
`customer.identity_document_upload`, `ea.document.create`,
`ea.document.create_with_ocr`, `ea.document.ocr`, `ea.document.intake_classify`,
`ea.document.signed_upload`, `ea.document.monthly_signed_upload`,
`invoice.extract_offer` und `photo.upload`. Die Portal-Validierung (MIME, Größe, Pflichtfelder)
bleibt unverändert; die Upload-URL verfällt nach Ablauf oder nach genau einer
Verwendung. Weitere EA-Routen folgen in Welle 6.

Welle 6 vervollständigt die **lesenden** Buchhaltungsfunktionen und die
alltäglichen Schreibwege: Übersicht, Analytics, Zahlungsabgleich, Jahre,
Referenztabellen, Einstellungen (lesen), Anlagegüter (Liste, Vergleichsrechner,
Plan, Gruppen), Reisen, Stunden, Wareneingang und Signaturen (lesen),
Belegliste und -positionen sowie PDF-/Export-Downloads über den Datei-Transport.
Schreibend kommen Monatsanlage ohne Abschluss, CSV-Import, Rechnungskorrektur,
Leistungstausch, interne Ausgabe, Stunden, Wareneingang, externe
Signatur-Einträge, Belegpositionen/-gruppen/-berichtigungen sowie Anlagegüter
(anlegen, ändern, Jahreswechsel, AfA-Wechsel, Verzeichniswechsel,
Abschreibung buchen, Ausscheiden/Rücknahme, Belegzuordnung, Gruppen) und Reisen
(anlegen, Belegzuordnung) hinzu. Umsatzsteuer-, Reisekosten- und
Einkommensteuer-Rechner sind read-only. Endgültige Löschungen bleiben
ausgeschlossen; nur die in `TRASH_DOMAINS` vorgesehenen Soft-Deletes sind
erreichbar.
Ergänzend erschließt Welle 6 die übrigen Management-Oberflächen:
Vertragsliste, Fotografen-Zuordnung an Galerien und Galeriegruppen,
Bestellstatus (mit den bestehenden Mollie-Prüfungen), Kollektivrechnung,
Kontaktbogen-PDFs einzeln und als Sammlung, Model-Registrierungseinladungen
(Liste), Wasserzeichen-Deckkraft, MCP-Nutzungsstatistik und
Download-Protokolle.
Ausgeschlossen bleiben weiterhin die D-140-Mensch-Aktionen: Monatsabschluss,
`sign-all`, Zahlungen/Checkout/Payouts, Versand und Benachrichtigungs-Mails.
Endgültige Löschungen, DSGVO-Hard-Deletes, FTP-Zugangsdaten und -Zertifikate
sowie die Token-Verwaltung bleiben Mensch-Aktionen. Die Verwaltung von
Vertragswiderrufen (`index`, `show`, `update`, `refund`,
`resendConfirmation`) bleibt ein interner Admin-Workflow außerhalb von MCP;
insbesondere können über MCP keine Erstattungen ausgelöst werden.

Die Vollständigkeit ist maschinell geprüft:
`backend/tests/Feature/Mcp/McpCatalogCompletenessTest.php` verlangt für jede
`api/management/*`-Aktion entweder ein Registry-Tool oder einen benannten
Ausschlussgrund und schlägt fehl, sobald eine Route unklassifiziert bleibt,
ein Tool auf keine Route zeigt oder ein Ausschluss durch ein neues Tool
überholt ist. Alias-Routen auf denselben Controller gelten als abgedeckt.

Die Vertrags- und Textbaustein-Tools tragen durchgängig die Capability
`super_admin`, weil ihre Handler-Routen sämtlich im `super_admin`-Block von
`backend/routes/api.php` liegen; ein reiner Admin sieht sie weder in
`tools/list` noch erreicht er sie über `tools/call`.

Jede Vertragsantwort aus dem Management — auch die der Entwurf-Endpunkte —
enthält `portal_url` in der Form
`<frontend_url>/admin-contracts?contract=<id>`. Sie führt den Menschen in die
bestehende Editor-UI, in der er den Vertrag prüft und die Aktion ausführt; das
MCP-Tool selbst führt sie nicht aus.

Die Signer-Tools erzeugen bzw. lesen den persönlichen Signaturlink einer Partei.
Sie versenden keine Mail (D-140); der Link ist ein Bearer-Credential und
erscheint weder in `mcp_tool_calls` noch in Logs. `contract.signer.add` nimmt
zusätzlich die optionale Zustellart `delivery` (`email`/`link`) entgegen und
speichert sie am Unterzeichner; ohne Angabe gilt E-Mail bei vorhandener
Adresse, sonst Link. Über MCP wird die Einladungsmail nie gequeued, auch nicht
bei `delivery=email`; die Antwort enthält `delivery`, `sign_link` und
`mail_sent: false`. Der Versand bleibt eine Portal-Aktion. Die Parteirolle
vergibt das Portal: `contract.signer.add` erzeugt einen `Kunde`,
`contract.signer.add_self` die Fotografen-Partei des angemeldeten Benutzers mit
`Fotograf` (`delivery=link`, ohne beim Anlegen gequeuede Einladungsmail). Die
automatisch bei `contract.create_draft` angelegte Ersteller-Partei behält
`delivery=email`. Mitgesendete `roles` bzw. `available_roles` sind
Altwerte und werden ignoriert. `contract.create_draft` legt bei direkten
Verträgen den Ersteller implizit als Unterzeichner mit `Fotograf` an und
liefert `creator_sign_link`; Vorlagen erhalten keine Unterzeichner, weil deren
Scope erst je Instanz entsteht.

Der „Vertragsparteien“-Block wird serverseitig aus den Signer-Zeilen erzeugt;
`terms_html` soll keine manuelle Parteienliste enthalten. `contract.signer.add`
kopiert die Firmen-/Adressfelder des gleichmarkigen CRM-Kunden einmalig in den
Signer. Der PDF-Download rendert den Block aus den Live-Signer-Feldern bzw. dem
nach Abschluss eingefrorenen Parteien-Snapshot; ein Rendern liest keine CRM-
Daten nach.

Ein Vertragstext lässt sich mehrstufig aufbauen: `contract.create_draft` legt
den Entwurf an, `contract.templates.list` und `text_snippet.list` bzw.
`text_snippet.get` liefern Vorlagen und Bausteine der eigenen Marke,
`contract.draft.append` hängt HTML und Bausteine in der angegebenen Reihenfolge
an, und `contract.draft.patch` ersetzt einen eindeutigen Suchtext oder hängt
HTML an. Bei `replace` wird ausschließlich der eingefügte Text sanitisiert; das
bestehende Dokument bleibt außerhalb der ersetzten Stelle byte-genau erhalten.
Alle Schreibschritte bleiben auf derselben Entwurf-Zeile: kein
`content_version`-Bump, kein Lifecycle-Übergang, kein Versand. Für den
Abschluss erzeugt MCP ausschließlich einen `contract_close`-Entwurf mit
`payload.contract_id` und einer `confirmation_url`
(`/admin-contracts?closeDraft=<id>`); die UI schließt erst den genannten
Vertrag und markiert danach genau diesen Entwurf als ausgeführt. Ist der
Zielvertrag beim Öffnen des Links bereits geschlossen, behauptet die UI keine
Handlung dieser Sitzung: sie zeigt innerhalb von `<main>` einen Hinweis mit
genau einer expliziten Aktion „Entwurf als ausgeführt markieren". Nur dieser
Klick markiert den Entwurf; bei einem Fehler bleibt der Parameter erhalten und
der Hinweis bietet den erneuten Versuch an. D-140 bleibt damit unangetastet:
MCP sendet nie.

Die Workflow-Tools adressieren die kanonischen Basen
`/api/management/workflow/projects` und `/api/management/workflow/photo-jobs`;
Projekt-Board und Foto-Board teilen sich einen Datensatz, die Sichtbarkeit
regelt `WorkflowBoardScopeService` (Super-Admin sieht alle, andere Rollen nur
eigene oder zugewiesene Einträge). Die Handoff-Tools sind Super-Admins
vorbehalten. Die `delete`-Tools schreiben `deleted_at` und `deleted_by` statt zu
zerstören; `trash.restore` stellt über `POST /api/management/trash/{domain}/{id}/restore`
wieder her. `domain` ist eine der zehn ersten Wellen: `workflow_project`,
`workflow_photo_job`, `action_draft`, `ea_invoice_preparation`, `ea_entry`,
`gallery_group`, `product`, `text_snippet`, `coupon`, `lightroom_catalog`; die
Registry führt sie als explizite Allowlist, damit kein beliebiger Pfad gebaut
werden kann. Einstellungen sind über MCP lesbar (Welle 2a) und mit
`super_admin` auch schreibbar (Welle 2b, inklusive Bankdaten). Ausgeschlossen
bleiben weiterhin Hard-Deletes, Test-Mail, Mollie-Diagnose und alle
D-140-Aktionen. Datei-Uploads laufen über den Datei-Transport aus Welle 5b
(base64 bis zur Inline-Grenze, sonst einmalige signierte URL).

`ea.document.create`, `ea.document.create_with_ocr`, `ea.document.ocr`,
`ea.document.intake_classify`, `ea.document.signed_upload`,
`ea.document.monthly_signed_upload` und `invoice.extract_offer` übertragen die
Datei über den Datei-Transport; `ea.document.ocr` prüft einen bereits
gespeicherten Beleg und braucht keine Datei. Die vorbereitete Buchhaltung läuft
über `ea.invoice_preparation.create`. Die beiden PDF-Tools rendern Rechnung
bzw. Angebot direkt und geben die Bytes als MCP-Embedded-Resource
(`mimeType: application/pdf`, Basis64-Blob) zurück, mit Dateiname und Größe in
`structuredContent`. Ein Super-Admin kann das PDF so an einen anderen MCP
weitergeben, der es an eine E-Mail anhängt; es wird weder persistiert noch
gebucht oder versendet.

Buchungen (`ea.entry.create`, `ea.entry.update`) und `ea.invoice_preparation.mark_paid`
sind erlaubt; `mark-paid` bucht ohne Mail und ohne Monatsabschluss. Kundensichtbare
Artefakte dürfen erzeugt werden, solange keine Benachrichtigung hinausgeht:
`invite.link.create` gibt einen Galerie-Einladungslink zurück, `quote.link.create`
einen Angebotslink, `contract.open` einen Join-Link, die PDF-Tools ein Dokument.
`contract.close` bleibt dagegen Mensch-Operation: `ContractCloseService` ruft
`ContractClosedMailDispatcher` und queues `ContractClosedMail`.

**Mensch**-Operationen ohne Permission-ID sind alle Versandpfade und alle
Benachrichtigungen: jede `/send`-Route, `/invites/send`, `/send-quote`,
`/galleries/{id}/send-custom-email`, Org-/Model-Invite-Mailpfade,
Aktivierungsmails, Vertrags-`close`, ferner
`ea.document.manual_invoice_takeover`, Monatsabschluss, `sign-all`, Zahlungen,
Checkout und Payouts. Kein Tool erreicht `/org-invites`, `/model-invites` oder
`/month/close`, und kein Tool löscht eine Einladung. Ein Token kann diese
Operationen auch nicht über einen anderen Tool-Namen oder einen direkten
API-Aufruf ausführen.

## 6. Entwurf statt Ausführung

- Die Grenze ist die Benachrichtigung durch das Portal (D-140), nicht die
  spätere Sichtbarkeit für einen Kunden. Ein Lesen oder eine Metadatenänderung
  darf kundensichtbar sein; ein Versand darf es nicht.
- Verträge besitzen `status: "draft"`; `create`/`update` bleiben im Entwurf,
  `open` erzeugt einen Join-Link ohne Mail. `close` bucht und queues
  `ContractClosedMail` und ist deshalb Mensch-Operation.
- Unterzeichner-Einladungen sind dasselbe Muster: `contract.signer.add` legt
  die Partei an und speichert die Zustellart (`email`/`link`), versendet aber
  nie die Einladungsmail. Die Antwort nennt `delivery`, `sign_link` und
  `mail_sent: false`; der Versand bleibt im Portal (D-140).
- Die vorbereitete Rechnung (`ea_invoice_preparations`) ist die buchhalterische
  Entsprechung: sichtbar und bearbeitbar, aber ohne Buchung, bis `mark-paid`
  über MCP bucht — weiterhin ohne Mail und ohne Monatsabschluss.
- Ein `action_draft` speichert nicht den Text einer generischen E-Mail, sondern
  den vorbefüllten Payload einer konkreten Geschäftsaktion. Alle fünf Aktionen
  sind `quote`, `invite`, `gallery_mail`, `collective_invoice` und
  `contract_close`; `payload` ist JSON, `summary` optional. Die Registry
  führt die Action-Typen als explizite Allowlist. Es gibt keinen
  E-Mail-Entwurf, keine `kind`-Auswahl und keine `send`-Route über MCP.
  `quote` akzeptiert `order_id` (Pflicht), `subject`, `body`, `context`,
  `custom_price_cents` (ganze Cent, 1 bis 100.000.000) und `rights_text`
  (Text oder `null`, höchstens 2000 Zeichen, gleiche HTML-Allowlist wie
  `body`); der Preis wird nur an der Anzeigegrenze als deutscher Euro-Text
  dargestellt. `collective_invoice` akzeptiert `org_id` (Pflicht), `subject`,
  `body` und `context`; die Generation kennt keine Zeitraum-Parameter, daher
  gibt es keine erfundenen `period_from`/`period_to`-Felder. Unbekannte
  Payload-Felder werden mit 422 abgelehnt; dieselben Felder gelten für
  `action.draft.create` und `action.draft.update`, wo sie in der
  Tool-Beschreibung und im Handler-Metadatenfeld `payload_fields` dokumentiert
  sind.
- `POST /api/management/action-drafts` legt den Entwurf an, `GET` und `PUT`
  lesen und ändern ihn, `GET …/preview` zeigt ihn, `DELETE` soft-deletet ihn.
  `action.draft.create`, `action.draft.get` und `action.draft.preview` liefern
  eine `confirmation_url` in `result`: Angebot `/admin-orders?draft=<id>`,
  Galeriemail `/galleries/<slug>?mailDraft=<id>`, Einladung
  `/galleries/<slug>?inviteDraft=<id>`, `/orgs/<id>?inviteDraft=<id>` oder
  `/admin-models?inviteDraft=<id>`, Sammelrechnung
  `/orgs/<id>?collectiveInvoiceDraft=<id>`, Vertragsabschluss
  `/admin-contracts?closeDraft=<id>`.
- Die `confirmation_url` ist die menschliche Prüffläche: Sie öffnet die
  **bestehende Aktions-UI**, in der der Nutzer den vorbefüllten Vorgang prüft
  und ausführt. Eine Liste der Entwürfe ist Teil dieses UI-Vertrags. Kein
  MCP-Tool sendet, veröffentlicht oder führt einen Entwurf aus.
- Der Bestätigungslink öffnet die **Fachseite selbst**, auf der der Entwurf
  vorbefüllt wird: `?draft=` öffnet `/admin-orders` und füllt Pauschalpreis
  (Cent → deutscher Euro-Text nur für die Eingabeanzeige), Nachricht aus `body`
  und Nutzungsrechte aus `rights_text` in das bestehende Angebotsdialogfenster;
  `?collectiveInvoiceDraft=` öffnet `/orgs/<id>` und zeigt `subject`/`body` als
  Kontext im bestehenden Bestätigungsdialog der Sammelrechnung. Galerie-Mail,
  Einladung und Vertragsabschluss bleiben auf ihren bisherigen Fachseiten.
  Damit konsumieren fünf Aktionen ihren Parameter in der eigenen Aktions-UI;
  die Entwurfsdetailseite bleibt unter `/aktionen/<id>` direkt erreichbar, und
  der generische Fallback im Backend gilt weiterhin für Entwürfe ohne Ziel.
- Vorbefüllung und Abschluss-Callback gelten nur für die passende Aktionsfläche.
  Ein fremder `?draft=`/`?collectiveInvoiceDraft=` in der URL darf ein manuell
  geöffnetes Dialogfenster weder befüllen noch dessen Aktion als Ausführung des
  Entwurfs markieren; ein fremder Preis-Entwurf mit unbekannter `order_id` oder
  ein Sammelrechnungs-Entwurf mit fremder `org_id` zeigt eine sichtbare Meldung
  mit `role="alert"` und lässt den Parameter unangetastet. Der Entwurf wird
  ausschließlich nach der **erfolgreichen** fachlichen Aktion per
  `complete` abgeschlossen. Wird ein aktives Prefill-Dialogfenster ohne
  Abschluss geschlossen, bleibt der Entwurf unangetastet; die UI meldet „Der
  Entwurf wurde nicht ausgeführt." und entfernt nur den URL-Parameter.
- `invite.link.create` erzeugt einen Einladungslink ohne Mail; Versand und
  Widerruf der Einladung bleiben Mensch-Aktionen. Ein Einladungsentwurf ist
  eine zusätzliche Option, kein Ersatz für den Link.
- Die PDF-Tools `manual_invoice_create` und `manual_offer_create` rendern das
  Dokument serverseitig und geben es als Base64-Blob zurück. Es wird nicht
  persistiert, gebucht oder versendet; der Versand bleibt eine Portalaktion.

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

`GET /api/mcp/tokens`, `GET /api/mcp/catalog` und `DELETE /api/mcp/tokens/{id}`
(Liste, Katalog, Widerruf) akzeptieren auch ein Bearer-Credential. `POST
/api/mcp/tokens` (Erzeugung), `PUT /api/mcp/tokens/{id}` (Änderung) und `POST
/api/mcp/tokens/{id}/secret` (Offenlegung) sind **browser-session-only**: ein
Bearer darf keine unabhängige Nachfolge-Credential erzeugen oder ein Secret
zurücklesen, sonst könnte ein geleaktes Bearer-Token eine MCP-Zugangskette
aufbauen, die seinen eigenen Widerruf überlebt. Jeder `Authorization`-Header auf
diesen drei Routen wird abgelehnt; da Laravels Middleware-Priorität `auth:api`
vor `BrowserSessionOnly` ausführt, wird ein gültiger Bearer von
`BrowserSessionOnly` mit 403 und einer deutschen Meldung auf die
Browser-Sitzung verwiesen, während ein fehlerhafter oder ungültiger Bearer
bereits unauthentifiziert (401) ist und nie auf das Browser-Cookie zurückfällt.
Die Prüfung ist reine Header-Präsenz, unabhängig von der Gültigkeit des
Bearers; in beiden Fällen wird kein MCP-Zugang ausgestellt, geändert oder
offengelegt. Der Widerruf bleibt per Bearer möglich.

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
`auth:api`, `management` und `super_admin`. Antwort: `{days, user_id, totals,
per_user, per_token, per_tool, daily, rows}` mit Aufrufzahlen, Statusanteilen,
`last_used_at` und Tageszahlen aus `mcp_tool_calls`. Alle Aggregate sind auf die
aktive Marke begrenzt (§8.2). Der optionale Filter `user_id` ist eine
UUID-Existenzprüfung in `users` der aktuellen Marke; bei 422 bleibt die Antwort
ohne Daten. `rows`
ist die Frontend-Tabelle mit genau `{user_id, user_name, user_email, token_id,
token_name, usage_count, last_used_at, top_tool}`, gruppiert nach Nutzer und
Token, nach Aufrufzahl sortiert und auf 100 Zeilen begrenzt. `per_user` bleibt
die markenweite Übersicht mit `user_name`/`user_email`, damit die
Nutzerauswahl auch bei aktivem Filter vollständig bleibt. IPs erscheinen
ausschließlich als Anzahl (`unique_ips`), nie zeilenweise; Secrets und
Argumente kommen nicht vor. `days` ist auf 1–365 begrenzt.

### 7.1 Berechtigungsauswahl in Anlegen und Bearbeiten

Beide Formulare nutzen dieselbe Auswahl: eine Checkbox „Alle Berechtigungen“ und eine Checkbox pro Anzeigegruppe. Die obere Checkbox schaltet genau die Permission-IDs des Katalogs, die Gruppen-Checkbox genau die IDs ihrer Gruppe; andere Auswahlen bleiben unangetastet. Eine Teilauswahl wird als `indeterminate` angezeigt. Zähler sind reine Anzeige: oben `X von Y Berechtigungen · A von B Tools aktiv`, pro Gruppe `a/b Tools`. Permissions zählen nach eindeutigen bekannten IDs, Tools nach den eindeutigen Tool-Namen aus `permission.tools`; unbekannte und doppelte IDs zählen nicht. Die Zähler sind keine Berechtigungsprüfung: `mcpScopesWithinCatalog` und `filterMcpScopes` bleiben vor dem Speichern wirksam, und die Bulk-Auswahl verwendet ausschließlich IDs aus dem Katalog.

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

### 8.2 Auswertung nach ausführendem Nutzer (Issue #328)

- Die Super-Admin-Auswertung liest ausschließlich `mcp_tool_calls` der **aktiven
  Marke** (`BrandRegistry::currentId()`), und zwar in `totals`, `per_user`,
  `per_token`, `per_tool`, `daily` und `rows` einschließlich der
  Top-Tool-Unterabfrage. Ein Super-Admin fremder Marken sieht deren Aufrufe
  nicht. Altzeilen mit `brand = null` bleiben bewusst außen vor: sie lassen sich
  nicht einer Marke zuordnen, und eine stillschweigende Aufnahme würde fremde
  Aufrufe sichtbar machen. Sichtbarkeit entsteht nur durch ausdrücklichen
  Backfill.
- `user_id` ist ein optionaler, UUID-validierter Filter mit einer auf die aktive
  Marke eingeschränkten `exists:users,id`-Prüfung; ein unbekannter Wert oder ein
  Nutzer einer fremden Marke ist 422, kein leeres Ergebnis mit anderer Bedeutung. Ist er gesetzt, spiegeln `totals`, `per_token`,
  `per_tool`, `daily` und `rows` genau diesen Nutzer wider. `per_user` bleibt
  die markenweite Übersicht, damit das Auswahlfeld beim Drilldown alle Nutzer
  behält; die Antwort spiegelt den aktiven Filter als `user_id` wider.
- Die UI bietet eine Nutzerauswahl (Name und E-Mail aus `per_user`), den
  unveränderten Zeitraum und einen Drilldown: Klick auf einen Nutzer setzt
  denselben Filter und zeigt dessen Zugänge (Token-Namen), Top-Tools und letzte
  Aktivität; „Filter zurücksetzen" stellt die Gesamtübersicht wieder her.
- Der CSV-Export wird clientseitig aus genau den bereits geladenen Tabellenzeilen
  gebaut (`;`-getrennt, ISO-Zeitstempel, Dateiname `mcp-nutzung-<days>-tage-<Datum>.csv`).
  Erlaubt sind nur Nutzer-Name, E-Mail, Token-Name, Tool, Zeitpunkt und Zähler;
  führende Formelzeichen werden entschärft. `ip_address`, Token-Secrets/-Hash,
  Tool-Argumente und alle nicht geladenen Felder kommen nicht vor — der Export
  führt keine zweite Abfrage aus.
- Abgrenzung: Das ist keine neue Audit-Infrastruktur, sondern die Auswertung
  bereits vorhandener, nutzerverknüpfter `mcp_tool_calls`-Zeilen. Ein künftiges
  portalweites Audit-Log muss die dortige Identität (`user_id`, `token_id`,
  Marke, Zeitpunkt) wiederverwenden; es gibt keine Super-Admin-Sammelidentität
  und keine zweite, parallele Nutzerdimension.

## 9. Einrichtung (DE)

Der Einstieg ist die tief verlinkbare **MCP-Einrichtung** unter
`/mcp?setup=1` (Seitenleiste „MCP-Einrichtung", Umschaltung zu „Zugänge
verwalten" unter `/mcp`). `portal-mcp setup` gibt genau diese URL aus; ein
optionales `?token=<id>` wählt einen bestehenden aktiven Zugang vor. Weder der
Basis-Deep-Link noch ein anderer Teil der Browser-URL enthält das Secret — es
liegt ausschließlich im Komponentenzustand und wird nie in SWR, Cache, Log oder
Analytics geschrieben. Alle Aktionen nutzen die bestehende
Selbstverwaltungs-API (§7); es gibt keine zweite Berechtigungs- oder
Admin-Schnittstelle für die CLI.

1. **Zugang anlegen:** In **MCP-Einrichtung** einen Namen vergeben, eine
   Laufzeit aus den Presets (kein Ablauf, 7, 30, 90, 365 Tage) wählen und genau
   die Berechtigungen aus dem live Katalog auswählen (Gruppen-/Alle-Schalter,
   Anzeigezähler). Die optionale IP-Beschränkung sollte für Cloud-MCP-Clients
   leer gelassen werden; der Editor warnt vor aktiven Listen (§3). Erst danach
   „Zugang erstellen" auslösen.
2. **Secret-URL einmalig übernehmen:** Nach dem Anlegen erscheint die URL
   ausschließlich in dieser Ansicht, standardmäßig maskiert, mit Schalter zum
   Anzeigen und Kopierbutton. Sie enthält das Secret und ist wie ein Passwort zu
   behandeln: nicht in Chats, Tickets oder Repositorys einfügen. Für einen
   bestehenden aktiven Zugang wählt „URL anzeigen" denselben Wert über den
   ausdrücklichen, auditierten `POST /api/mcp/tokens/{id}/secret`
   (`Cache-Control: no-store`); die Offenlegung dreht das Secret nicht. Die
   Kopierbausteine sind ebenfalls standardmäßig maskiert und jeweils mit eigenem
   Kopierbutton und Statusrückmeldung versehen:
   - **MCP-URL:** `https://host/api/mcp/<secret>`
   - **CLI-Login-Befehl:** `portal-mcp login --url 'https://host/api/mcp/<secret>'`
     (das Secret liegt im Argument und kann in Prozessliste oder Shell-Historie
     sichtbar werden; bevorzugt sind `--secret-stdin` und `PORTAL_MCP_SECRET`,
     letzteres auch als Umgebungsvariable). Die native Companion-CLI
     (`docs/cli/portal-mcp.md`, Installation über GitHub Releases) speichert
     Basis-URL und Secret atomisch mit POSIX-Modus `0600` in einem
     `0700`-Verzeichnis (unter Windows erbt die Datei die ACL des
     Benutzerprofils) und sendet das Secret ausschließlich als Pfadsegment oder
     `Authorization: Bearer`, nie in der Query. `portal-mcp status` zeigt die
     Basis-URL und die Anzahl freigegebener Tools ohne das Secret;
     `portal-mcp tools` listet die Tools, `portal-mcp call <tool> [--arg
     key=value ...]` ruft ein einzelnes Tool auf und `portal-mcp setup` gibt
     `/mcp?setup=1` aus. Ein `confirmation_url` wird nur ausgegeben, nicht
     ausgeführt.
   - **MCP-Client-Konfiguration:** `{"type":"remote","url":"https://host/api/mcp/<secret>"}`
     oder die Bearer-Variante
     `{"type":"remote","url":"https://host/api/mcp","headers":{"Authorization":"Bearer <secret>"}}`
3. **Client verbinden:** In ChatGPT **Einstellungen → Connectors → Custom MCP
   server hinzufügen** die MCP-URL einfügen, den Hinweis zu Drittanbieter-Servern
   bestätigen und den Connector aktivieren. In Claude **Einstellungen →
   Connectors → Add custom connector** (Remote-MCP) dieselbe URL oder die
   Bearer-Variante eintragen. Tools, die das Portal als schreibend markiert,
   fragen vor der Ausführung nach Bestätigung.
4. **Berechtigungen nachträglich einschränken:** In der Sektion
   „Berechtigungen ändern" der Setup-Seite den Zugang auswählen, Scopes ändern
   und speichern (`PUT /api/mcp/tokens/{id}`). Das Secret wird dabei **nicht**
   rotiert: die kopierte MCP-URL bleibt gültig, bestehende Verbindungen
   funktionieren innerhalb der neu gewählten Berechtigungen weiter.
5. **Widerruf:** Den Zugang unter `/mcp` („Zugänge verwalten") widerrufen.
   Bestehende Client-Verbindungen verlieren damit sofort ihre Berechtigung; eine
   neue Verbindung ist nötig.
### 9.1 Companion-CLI `portal-mcp` (#535)

Die Companion-CLI ist ein native, in Blood `0.0.22` implementierte Laufzeit-
Client für den Remote-MCP-Endpunkt; Releases werden für `macos-arm64`,
`linux-x64`, `linux-arm64` und `windows-x64` (experimentell) gebaut. Sie nutzt
dieselbe POST-/JSON-RPC-Schnittstelle und dasselbe Secret wie jeder andere
MCP-Client, validiert Tool-Namen und Argument-Schlüssel gegen das aus
`McpToolRegistry::TOOLS` erzeugte Manifest `cli/portal-mcp/catalog.json` und
bildet stabile Exit-Codes ab (`0` ok, `1` allgemein/Transport, `2` Nutzung,
`3` verweigert/`-32601`/`-32602`/401/403, `4` Tool-/Serverfehler/`isError`/5xx).

Die **Verwaltungsgrenze bleibt die Browser-Sitzung**: Erzeugen, Ändern und
Offenlegen von Tokens laufen ausschließlich über `/mcp?setup=1` bzw.
`POST /api/mcp/tokens`, `PUT /api/mcp/tokens/{id}` und `POST
/api/mcp/tokens/{id}/secret` mit `BrowserSessionOnly`, CSRF und Audit. Das
Laufzeit-Credential der CLI darf keine Nachfolge-Credentials erzeugen oder
Secrets zurücklesen; die CLI bietet keinen Admin-Login-Flow, der diese Grenze
umgeht. Alle Auth-, Token-, Scope- und Rollenprüfungen bleiben serverseitig.

**Akzeptiertes Risiko (Owner-Entscheidung, Blood):** Blood `0.0.22` ist
Pre-Alpha ohne Kompatibilitätsgarantie vor 1.0; `std.crypto` und `pkg/tls` sind
ausdrücklich nicht auditiert. TLS wird serverseitig terminiert, die
Krypto-/TLS-Implementierung von Blood ist nicht als auditierte
Sicherheitsgrenze zu behandeln, und die CLI ist keine Authentifizierungs- oder
Autorisierungsinstanz. Secrets erscheinen nie in Query-Strings, Logs oder
Fehlermeldungen (Redaktion von Literal-Secret, Query, `Bearer` und
`/api/mcp/<secret>`).

## 10. Nachweise

- Backend Feature-Tests: Token-Erzeugung, verschlüsselte Kopie statt Klartext,
  erneute Offenlegung nur für den Owner (fremde ID → 404, `no-store`, Audit ohne
  Secret), Hash bleibt Auth-Lookup, Widerruf/Ablauf, Rollen-Obergrenze,
  `tools/list` entspricht Scopes, **direkter `tools/call` ohne Scope wird
  abgelehnt**, Markenisolation, Audit ohne Secret. Unit-Tests für Registry,
  Permission-Schnitt, `encrypted`-Cast und Schlüsselrotation.
- Backend Feature-Tests für `2026-07-28`: `server/discover` mit
  `supportedVersions` (inklusive `2026-07-28`), `_meta.serverInfo`,
  `cacheScope: "private"` und ohne `protocolVersion`; `tools/list` mit `ttlMs`
  und `cacheScope: "private"`; `tools/call` nur mit `resultType`; Abweichungen
  bei `MCP-Protocol-Version` und `Mcp-Method` → HTTP 400 / `-32020`;
  Legacy-`initialize` ohne moderne Header; parameterlose Tools mit
  `inputSchema.properties: {}`.
- Tool-Tests: Happy-Path und Rollenablehnung für Workflow-, PDF- und
  Buchhaltungs-Tools; PDF-Antwort mit `application/pdf`-Blob ohne Persistenz.
- `backend/tests/Feature/Mcp/McpWave1CatalogBasicsTest.php` beweist, dass alle
  Katalog-Basics-Tools (Coupon-Anlegen/-Lesen/-Ändern/-Prüfen, Galerie- und
  Gruppen-Coupons, Einladungsumbenennung, Papierkorb- und Entwurfsliste,
  `gallery_group.get`, `search.locations`, `photo.context`) mit `status: ok`
  ihre Handler erreichen, fremde Marken bei Coupon-Änderung und
  Einladungsumbenennung unerreichbar bleiben, fehlende Scopes und Capabilities
  abgelehnt werden und keine Mail versendet wird.
- `backend/tests/Feature/Mcp/McpWave1CatalogCommerceTest.php` beweist, dass die
  Wave-1b-Tools (Produkte, Textbausteine, Lightroom-Kataloge, Bestellungen,
   Angebots-Dekodierung, Vertragsinstanzen) mit `status: ok` ihre Handler
   erreichen: Cent-Beträge bleiben ganzzahlig, Script-Inhalte werden entfernt,
   Kataloge bleiben pro Nutzer eindeutig und fremde Nutzer sehen sie nicht,
   Bestellungen bleiben selbst- bzw. markenbezogen, und fremde Marken sind bei
   Produktänderung und Vertragsinstanzen unerreichbar; fehlende Scopes und
   Capabilities werden abgelehnt und es wird keine Mail versendet.
- `backend/tests/Feature/Mcp/McpWave2SettingsReadTest.php` beweist, dass alle
  zehn Wave-2a-Lesetools ihre Handler mit `status: ok` erreichen: öffentliche
  Einstellungen enthalten keine Bank-/Firmendaten, die Preisliste bleibt eine
  öffentliche Staffel, `license-terms` verlangt `super_admin`, Management-
  Reads und Statistiken bleiben im eigenen Rollenbereich (`brand_settings`
  listet die konfigurierten Marken, heute nur `rp`), Cent-Beträge bleiben
  ganzzahlig, und fehlende Scopes bzw. niedrigere Rollen werden mit `-32601`
  abgelehnt.
- `backend/tests/Feature/Mcp/McpWave2SettingsWriteTest.php` beweist, dass alle
  elf Wave-2b-Tools ihre Handler mit `status: ok` erreichen und die erwarteten
  Zeilen persistieren: Cent-Beträge bleiben ganzzahlig, der Markenname kommt
  aus der Route, die Bankdaten-Runde funktioniert ohne dass Werte in
  `mcp_tool_calls` oder im Log auftauchen, Fehler enthalten keine Bankwerte,
  fehlende Scopes und niedrigere Rollen werden mit `-32601` abgelehnt und es
  wird keine Mail versendet.
- `backend/tests/Feature/Mcp/McpWave3InvitesRolesOrdersTest.php` beweist, dass
  `invite.list` den rohen Token nur aus eigenen Galerien liefert (fremde Marke
  und Client abgelehnt), `role.list` und `user.update` Super-Admins vorbehalten
  sind (Rollenwechsel persistiert, fremder Nutzer abgelehnt) und `order.status`
  selbstbezogen eigene Bestellungen liefert, auch bezahlt ohne Mollie-Zugang;
  fehlende Scopes und niedrigere Rollen ergeben `-32601`, es wird keine Mail
  versendet.
- `backend/tests/Feature/Mcp/McpWave4OrganizationsCustomersTest.php` beweist,
  dass alle neun Wave-4a-Tools (`org.list`, `org.get`, `org.create`,
  `org.update`, `org.sync_users`, `org.sync_groups`, `customer.list`,
  `customer.create`, `customer.update`) ihre Handler mit `status: ok` erreichen
  und Änderungen persistieren, fremde Marken weder les- noch schreibbar sind,
  fehlende Scopes und niedrigere Rollen `-32601` ergeben, Hard-Delete-,
  Mail- und Ausweis-Transportpfade nicht registriert sind und keine Mail
  versendet wird.
- `backend/tests/Feature/Mcp/McpWave4ModelToolsTest.php` beweist, dass alle
  fünf Wave-4b-Tools (`model.list`, `model.set_primary_photo`,
  `model.access_link_create`, `model.access_link_revoke`,
  `model.contact_sheet_share`) ihre Handler mit `status: ok` erreichen und
  Änderungen persistieren, fremde Marken weder les- noch schreibbar sind,
  der Profil-Link und der Contact-Sheet-Link weder in `mcp_tool_calls` noch in
  Logs landen, `model.access_link_revoke` die Foto-Datei unangetastet lässt,
  fehlende Scopes und niedrigere Rollen `-32601` ergeben, Binär-, Hard-Delete-
  und Mail-Pfade nicht registriert sind und keine Mail versendet wird.
- `backend/tests/Feature/Mcp/McpFileTransportTest.php` beweist den
  Welle-5-Dateitransport: ein kleines Ergebnis kommt als Base64-Resource mit
  korrektem Dateinamen/MIME-Typ, ein großes als `transport: "url"` mit
  signierter URL ohne MCP-Secret und ohne Dateibytes. Die URL funktioniert
  genau einmal, wird nach Ablauf mit 403 abgelehnt, und nach Token-Widerruf
  oder Rollenverlust mit 410; alle elf Download-Tools sind registriert und
  versenden keine Mail. Für Uploads prüft derselbe Test den Inline-Weg
  (`content_base64` landet entschlüsselt im Portal-Speicher) und den
  URL-Weg (`transport: "upload_url"`, genau eine Verwendung, zweiter POST
  410); ein zu kleiner `size_bytes` ohne Inhalt ist `-32602`.
- Backend Feature-Tests für die Usage-Auswertung: nur Super-Admin, Markengrenze
  in allen Aggregaten inklusive Top-Tool, `user_id`-Filter, 422 bei ungültiger
  ID, Antwort ohne Roh-IP und Argumente.
- Frontend Unit-Tests für Ableitungslogik (Obergrenze, nur Änderung innerhalb
  der Obergrenze), Offenlegung, `secret_available`, Nutzerfilter/Drilldown und
  CSV-PII-Grenze der Usage-Ansicht.
- Playwright: `frontend/tests/e2e/client/mcp-access.spec.ts`,
  `frontend/tests/e2e/client/mcp-setup.spec.ts` und
  `frontend/tests/e2e/admin/management-action-draft-prefill.spec.ts` mit
  `{ tag: ['@feature:mcp'] }`, Main-scoped Dialoge; die Deep-Links nutzen
  `page.goto()` als begründete Ausnahme. `mcp-setup.spec.ts` beweist Anlegen,
  maskiertes Kopieren von URL/CLI-Befehl/Client-Konfiguration, `?token=`-Vorauswahl,
  auditierten Reveal und Scope-Änderung ohne Secret-Rotation (Vergleich der
  offengelegten URL vor und nach `PUT`). Die Suite läuft in der CI; auf diesem
  Host wird sie nicht lokal ausgeführt.
- Frontend Unit-Tests: `frontend/src/logic/__tests__/mcpSetup.test.ts` (Copy-Bausteine,
  Deep-Link ohne Secret, `?token=`-Parsing, Maskierung, TTL-/Scope-Helfer) und
  `frontend/src/ui/__tests__/McpSetupView.test.tsx` (Setup-Ansicht, Erzeugnis,
  auditierter Reveal, Kopierrückmeldung, Hinweis zur Scope-Änderung ohne Rotation).
- Companion-CLI (#535): `blood check`, `blood test`, `blood lint` und `blood build portal_mcp.main -o <tmp>/portal-mcp` in `cli/portal-mcp/` mit `--version`/`--help`-Smoke; CI-Job `cli` und Release-Workflow `.github/workflows/cli-release.yml`; Doku `docs/cli/portal-mcp.md`.
- Vollständige Parität über alle `/api`-Routen, CLI und Rollen (#537): `backend/tests/Feature/Mcp/McpFullRouteParityTest.php` prüft bidirektional jede funktionale `api/*`-Route (Verb + normalisierte `{param}`-URI) gegen `McpToolRegistry::TOOLS` oder eine namentlich und mit D-139/D-140-Grund versehene Ausschlussklasse: Nicht-Capability-Routen (Auth/Bootstrap, öffentliche Lizenz-/Health-/Sitemap-/Medienpfade, Self-Service-Token-API §7, signierte Datei-URLs, MCP-Transport, Webhooks, local/test-Fixtures, Legacy-Aliase bereits abgedeckter Controller-Aktionen und Token-geschützte Erfassung/Übernahme eigener Vertragsparteienangaben) und Mensch-Aktionen/verbotene Nebenwirkungen (Versand, Entwurfsausführung, Monatsabschluss, `sign-all`, Checkout/Payout/Erstattung, Hard-Delete, FTP/Passwort, KI-Generierung). Veraltete Ausschlüsse, unklassifizierte Routen und Tools ohne Route lassen den Test fehlschlagen; representative verbotene Operationen fehlen in `tools/list` und werden bei direktem `tools/call` mit erzwungenen Scopes einheitlich mit `-32601` abgelehnt.
- `backend/tests/Feature/Mcp/McpCliCatalogParityTest.php` vergleicht `cli/portal-mcp/catalog.json` und das eingebettete `catalog.blood` vollständig feldgleich (sortierte Tool-Namen, Permission-IDs, `required`, `properties` samt Typen) mit `McpToolRegistry::TOOLS`; `portal-mcp call <tool>` deckt damit jedes deklarierte Tool ab. Der Befehlsvertrag (`login`, `logout`, `status`, `tools`, `call <tool>`, `setup`, `--version`, `--help`, `--url`, `--secret-stdin`, `--arg`) muss zwischen `docs/cli/portal-mcp.md` und `cli/portal-mcp/main.blood` übereinstimmen; Token-Admin-Befehle auf dem Laufzeit-Credential und DB-Kurzwege sind ausgeschlossen. Die Setup-Seite `frontend/src/logic/mcpSetup.ts` muss dieselben Login-Kommandos und `/mcp?setup=1` ausgeben.
- `backend/tests/Feature/Mcp/McpSurfaceRestrictionParityTest.php` prüft die Rollen- und Restriktionskette UI ↔ CLI ↔ MCP über echte HTTP-/JSON-RPC-Anfragen: eingeengte UI-Token-Scopes mit CLI-artigem Secret-URL-Login erlauben genau `live Rollenobergrenze ∩ Token-Scopes` (sonst `-32601`); das Laufzeit-Credential kann keine Tokens erzeugen, ändern oder offenlegen, während die Bearer-Befugnisse für Katalog, Liste und Widerruf unverändert bleiben; Scope-Einengung und Live-Rollenreduktion wirken sofort ohne Secret-Rotation; Marken-/Mandantenisolation und die Ablehnung von Browser-Cookies als MCP-Credential bleiben intakt; Entwurfsflüsse liefern `confirmation_url` ohne Versand, und ein eingepflanzter Versandpfad wird durch den Laufzeit-Riegel im echten `tools/call` gestoppt (vollständige Riegel-Matrix in `McpOutboundSendBlockTest`).
- Gates: `pnpm lint:fix && pnpm build`, `php artisan test`, `ratchet check`.

## Related

- [D-139](01-access-tokens-and-tool-permissions.md#d-139-mcp-zugänge-sind-widerrufbare-capability-tokens-mit-rollen-obergrenze)
- [Roles & Access Management](../auth/01-roles-and-access.md)
- [Roles & RBAC](../auth/03-roles-and-rbac.md)
- [Per-User Settings Pattern](../infrastructure/26-per-user-settings.md)
- [EAR API contract](../ea/06-api-contracts.md)

## Owner Decisions

### D-139: MCP-Zugänge sind widerrufbare Capability-Tokens mit Rollen-Obergrenze

Jeder authentifizierte Nutzer kann eigene MCP-Zugänge anlegen. Ein Zugang ist
ein langes, serverseitig gehashtes Opaque-Token. Es wird als Pfadsegment einer
URL (`/mcp/<secret>`) oder alternativ als `Authorization: Bearer` übergeben und
**nie** als Query-Parameter — die MCP-Auth-Spezifikation verbietet Tokens in der
Query, und im Gegensatz zur Query erscheint das Pfadsegment nicht in
Referrer-Headers. Zugriffslogs müssen den Pfad maskieren. Das Token ist
jederzeit widerrufbar und bleibt an den ausstellenden Nutzer gebunden. Der
Nutzer kann die Rechte eines bestehenden Tokens jederzeit innerhalb seiner
Rollen-Obergrenze ändern — hinzufügen wie entfernen; die Obergrenze bleibt hart.

Die URL ist **mehrfach kopierbar**: Eine ausdrückliche, selbstbediente und
auditierte Offenlegung gibt sie erneut zurück. Dafür wird eine verschlüsselte
Kopie unter `APP_KEY` gespeichert; die Authentifizierung bleibt ausschließlich
hashbasiert. Wer eine gültige Browser-Session des Ausstellers hat, kann den
Zugang offenbaren — die Session ist die Autoritätsgrenze. Widerruf und Ablauf
beenden auch die Offenlegung. In Kauf genommen wird, dass ein Datenbank-Dump
zusammen mit `APP_KEY` die Secrets enthält; dafür sind sie nicht dauerhaft
verloren, wenn ein Client neu konfiguriert werden muss.

Zur Erkennung von Missbrauch speichert der Zugang Nutzungszähler, Zeitpunkt
und Tool des letzten Aufrufs sowie die IP. Wiederholte ungültige Credentials
werden pro IP kurz gesperrt (Fail2ban); ein Token wird dafür **nie**
automatisch gelöscht oder widerrufen — sonst könnte ein Angreifer durch bloßes
Raten fremder Secrets einen legitimen Zugang lahmlegen. Zusätzlich gelten
Rate-Limits pro Token und global. Optional kann ein Zugang eine IPv4/IPv6-
Allowlist tragen; sie ist standardmäßig leer, weil Cloud-Clients wie ChatGPT
dynamische Egress-IPs nutzen und eine gesetzte Liste sie sofort blockieren
würde.

Die Rechte eines Tokens sind die **Schnittmenge** aus der Obergrenze der live
Rollen des Nutzers und den für dieses Token einzeln opt-in gewählten
Operationen. Der Nutzer kann Rechte nur innerhalb dieser Obergrenze ändern,
nie darüber hinaus; Rollen werden wie überall im Portal bei jeder Anfrage live
über `AuthorizationService` gelesen
(D-78), nie aus gespeicherten Claims. Eine Rollenänderung wirkt damit sofort
auf alle Tokens des Nutzers. Es gibt keine globale Super-Admin-Allowliste, die
über die Rollenobergrenze hinausgeht, und kein Token kann Rechte ausüben, die
der Nutzer selbst nicht hat. Der Super-Admin unterscheidet sich nur durch seine
Rollenobergrenze, nicht durch eine Sonderregel für MCP.

Die Grenze des Katalogs verläuft bei der **Benachrichtigung durch das Portal**,
nicht bei der bloßen Sichtbarkeit für Kunden; sie wird in
[D-140](01-access-tokens-and-tool-permissions.md#d-140-die-mcp-grenze-ist-die-portal-benachrichtigung-nicht-die-kunden-sichtbarkeit)
normiert. Lesen und Metadaten-Änderungen bleiben erlaubt, auch wenn ein Kunde
die Änderung später sieht. Buchungen und `mark-paid` sind erlaubt; der
Monatsabschluss bleibt manuell. Die ausdrückliche Form ist „Entwurf statt
Ausführung": Wo eine Benachrichtigung nötig ist, erzeugt das MCP nur einen
persistierten Entwurf mit dem Payload der Geschäftsaktion, den ein Mensch in der
bestehenden Portal-UI prüft und ausführt.

Im Katalog sind auch Projektverwaltung und Fotoaufträge (Kanban-Boards)
enthalten: Anlegen, Ändern, Verschieben, Handoff für Super-Admins und
Soft-Delete mit Wiederherstellung. Einstellungen und Bankdaten sind für
Super-Admins les- und schreibbar; das ersetzt die frühere pauschale Aussage,
Einstellungen seien kein Teil des MCP. Versand, Hard-Deletes und die übrigen
D-140-Mensch-Aktionen bleiben ausgeschlossen; Datei-Uploads laufen über den
Datei-Transport. Eine manuelle Rechnung
oder ein manuelles Angebot darf als PDF erzeugt und zurückgegeben werden; das
PDF wird nicht persistiert, gebucht oder versendet — ein anderer Zugang kann
es an eine E-Mail anhängen.

Diese Entscheidung ist keine Wiederbelebung des Service-to-Service-Vertrags
aus [D-71](../ea/06-api-contracts.md#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract)
und [D-72](../auth/01-roles-and-access.md#d-72-no-service-to-service-scope-tokens-for-the-ku-online-client):
Sie gilt ausschließlich für selbst verwaltete, widerrufbare Zugänge der eigenen
Nutzer zum eigenen Portal, nicht für eine externe Server-zu-Server-Integration.
Vertrag: [`features/mcp/01-access-tokens-and-tool-permissions.md`](01-access-tokens-and-tool-permissions.md).
Jeder Tool-Aufruf erfolgt im Namen des ausstellenden Nutzers; die Audit-Zeilen tragen dessen `user_id`, und über Tools angelegte Datensätze gehören ihm.
Issue [#326](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/326).

### D-140: Die MCP-Grenze ist die Portal-Benachrichtigung, nicht die Kunden-Sichtbarkeit

Über MCP dürfen kundensichtbare Artefakte und Links erzeugt werden — Einladungslink, Angebotslink, Vertrags-Join-Link, generiertes PDF — solange das Portal dabei keine Benachrichtigung verschickt. Verboten ist jede Operation, die eine Nachricht an einen Kunden sendet oder einen Versandpfad erreicht: E-Mail, In-App-Benachrichtigung, Einladungs-, Angebots-, Rechnungs-, Vertrags- und Aktivierungsversand, `send`-Routen und Vertrags-`close` mit Mail. Lesen und Metadaten-Änderungen (etwa Foto lesen und Foto-Metadaten setzen) sind auch dann erlaubt, wenn ein Kunde die Änderung später sieht. Wo eine Benachrichtigung nötig ist, erzeugt MCP ausschließlich einen persistierten Entwurf einer Geschäftsaktion mit deren Payload (`action_drafts`, `action` in `quote|invite|gallery_mail|collective_invoice|contract_close`); die Entwurfstools liefern eine `confirmation_url` auf die jeweilige bestehende Aktions-UI, und dieser Link ist die Fläche, auf der ein Mensch den Vorgang lädt, prüft und ausführt. Eine Liste der Entwürfe ist Teil des UI-Vertrags. Kein MCP-Tool sendet, veröffentlicht oder führt einen Entwurf aus; einen generischen E-Mail-Entwurf oder eine `send`-Route über MCP gibt es nicht. Invite-Links dürfen erzeugt, aber nicht versendet oder gelöscht werden; Einladungsentwürfe sind zusätzlich erlaubt, ohne Live-Token oder Mail. Buchungen und `mark-paid` sind erlaubt; der Monatsabschluss bleibt manuell. Löschen über MCP ist ausschließlich Soft-Delete mit Wiederherstellung über den Papierkorb; kein Tool erreicht eine endgültige Löschung. Der Versand ist zusätzlich **zentral** gesperrt: Katalog-Review plus Laufzeit-Riegel auf Mail, Notification und Queue binden ein künftiges Tool nicht nur durch Prüfung, sondern durch die Laufzeit. Der Riegel greift auf den Laravel-Versandereignissen (`MessageSending`, `NotificationSending`, `JobQueueing` für `SendQueuedMailable`/`SendQueuedNotifications`); seine Grenzen sind Teil des Vertrags: Versand, der erst **nach dem Commit** eingereiht wird (`ShouldQueueAfterCommit`), feuert `JobQueueing` außerhalb des Tool-Aufrufs, und ein künftiger Pfad, der einen Transport oder Provider direkt anspricht, erzeugt keines dieser Ereignisse. Beide Fälle bleiben durch den Katalog-Review gebunden und dürfen nicht als „durch die Laufzeit unmöglich" gelten. Präzisiert [D-139](01-access-tokens-and-tool-permissions.md#d-139-mcp-zugänge-sind-widerrufbare-capability-tokens-mit-rollen-obergrenze); Vertrag: [`features/mcp/01-access-tokens-and-tool-permissions.md`](01-access-tokens-and-tool-permissions.md). Issues [#329](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/329), [#332](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/332), [#333](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/333).
