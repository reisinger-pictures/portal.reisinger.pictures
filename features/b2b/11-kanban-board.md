# Kanban-Board (Projekte & Bildbearbeitung) — verbindlicher Vertrag

Status: SOLL (Target State)
Stand: 2026-12-07

Dieses Dokument ist die verbindliche Referenz für das vereinheitlichte
Workflow-Modell. Die vorherige Fassung mit zwei Entitäten ist als
[superseded](11-kanban-board.legacy.md) markiert und beschreibt nur noch die
Altdaten, die in Issue #323 übernommen werden. Umsetzung und offene Punkte:
Issue #322; Owner-Entscheidungen
[D-137](../owner-decisions.md#d-137-einheitlicher-workflow-eine-entität-zwei-status-tracks)
für das Modell und
[D-138](../owner-decisions.md#d-138-getrennte-positionsspalten-und-cleanup-aller-gesetzten-tracks)
für Positionsspalten und Cleanup (Issue #324).

## 1. Überblick

Es gibt **eine Entität** `workflow_items` mit **zwei optionalen
Status-Tracks**: `project_status` (kaufmännisch) und `photo_status`
(Produktion). Mindestens ein Track ist immer gesetzt. `null` bedeutet: die
Karte erscheint in diesem Board nicht; ein Item darf in beiden Boards
gleichzeitig sichtbar sein.

Ein reiner Foto-Auftrag ohne Projekt ist zulässig und bleibt zulässig. Ein
reines Projekt ohne Foto-Track ist technisch möglich (direktes Anlegen im
Projekte-Board), aber fachlich die Ausnahme: normalerweise entsteht der
Foto-Auftrag über den Handoff aus dem Projekt (§5). Das wird dokumentiert und
**nicht** durch einen Guard erzwungen.

Die zwei Boards bleiben bestehen und sind zwei gefilterte Views auf dieselbe
Entität. Es gibt keine dritte Ansicht und keine gemischte Spalte. Drag &
Drop, Tabs, Rollen und Wegfall-/Hinzufügen-Dialoge bleiben unverändert; die
Spaltenlisten folgen den Enums und enthalten die neuen Zustände aus §4.

## 2. Rollen, Sichtbarkeit und Gates

| Board | Zugriff | Sichtbarkeit |
|---|---|---|
| Projekte | `admin`, `super_admin` | Super-Admin: alle; Admin: eigene oder zugewiesene |
| Bildbearbeitung | `photographer`, `super_admin` | Super-Admin: alle; Fotograf: eigene oder zugewiesene |

`owner_id` wird beim Anlegen aus dem aktuellen User gesetzt und ist nicht
client-wählbar; `assignee_id` ist optional. Positionsoperationen sind immer
 owner-scoped: die Zuweisung eines fremden Items erlaubt keine Umnummerierung
 fremder Spalten. Die Brand-Isolation gilt unverändert; nur der explizit
 vertrauenswürdige Null-Brand-Super-Admin darf brandsübergreifend arbeiten.
Die Frontend-Berechtigung `canAccessProjectsBoard` ist
`isAdmin || isSuperAdmin` und damit mit dem Backend-Gate identisch.

## 3. Datenmodell

`workflow_items` und `workflow_events` sind die Schreibbasis; es gibt
**keinen Daten-Backfill** aus den Alttabellen. `projects`, `photo_jobs` und
`workflow_logs` bleiben physisch liegen, damit die Produktionsübernahme in
#323 nachgelesen werden kann. Ein späteres Ticket entfernt sie erst nach
erfolgreicher Übernahme. Migrationsnummern und die Frontier stehen nur in
[AD-2](../tech/07-architectural-decisions.md#ad-2).

`workflow_items`:
- `id` UUID (Primärschlüssel), `brand` (indexiert, nullable), `owner_id`,
  `assignee_id` (nullable), `project_status` (nullable), `photo_status`
  (nullable), die zwei unabhängigen Positionsspalten `project_position` und
  `photo_position` (jeweils unsigned integer, Default 0), Timestamps. Die
  geteilte Spalte `position` entfällt; die Indizes sind
  `(brand, project_status, project_position)`,
  `(brand, photo_status, photo_position)`,
  `(owner_id, project_status, project_position)` und
  `(owner_id, photo_status, photo_position)`.
- Jede Positionsspalte ist pro Owner und Status dicht `0..n-1`. Ein Move in
  einem Track reindexiert nur die Positionsspalte dieses Tracks; die Position
  des anderen Tracks bleibt unverändert. Die Board-Antworten behalten bewusst
  den Schlüssel `position` mit dem Wert der jeweiligen Track-Spalte, damit das
  Frontend unverändert bleibt.
- Projekt-Domäne: `client_name`, `email`, `phone`, `package`, `price_cents`
  (ganze Cent, integer), `payment_status`.
- Foto-Domäne: `title`, `lightroom_catalog` (weiterhin String, kein FK),
  `total_count`, `selected_count`, `target_gallery_id` (nullable).
- `notes` ist gemeinsam und wird in beiden Views angezeigt.

`workflow_events`: `id`, `track` (`project`|`photo`), `item_id` (UUID,
**bewusst ohne FK**, damit Ereignisse nach hartem Löschen erhalten bleiben),
`from_status` und `to_status` (nullable), `user_id` (nullable), Timestamps.
`workflow_logs` bleibt historischer Bestand und wird von neuen Schreibpfaden
nicht mehr beschrieben.

## 4. Statuswerte

`ProjectStatus`: `anfrage`, `angebot`, `beauftragt`, `rechnung`, `bezahlt`,
`veröffentlicht`, `abgeschlossen`, `storniert`. `anfrage` ist der Initialwert.
`bezahlt` ist **kein Endstatus** mehr und löst keinen Cleanup aus; die
kaufmännische Wahrheit bleibt `payment_status`. Es gibt keinen State
`blogbeitrag` — der redaktionelle Lebenszyklus ist eine Notiz/Checkliste
zwischen `bezahlt` und `veröffentlicht` und keine Board-Spalte. Der
Portfolio-Value ist `veröffentlicht` (nicht `portfolio_veroeffentlicht`).

`PhotoJobStatus`: `nicht_importiert`, `importiert`, `culling`, `bearbeitung`,
`exportiert`, `abgebrochen`. `nicht_importiert` ist der Initialwert. Es gibt
keine neuen States `freigabe`, `geliefert` oder `nachbesserung`.

Die Enum-Konstanten sind die einzige Quelle der Wahrheit für Board-Spalten
und erlaubte Statuswerte. Ein unbekannter Wert wird beim Schreiben mit 422
abgewiesen; ein bereits persistierter Legacy-Wert bleibt lesbar.

## 5. Cross-Track-Regeln und Chronik

- `project_status = storniert` ⇒ `photo_status = null`.
- `photo_status = abgebrochen` ⇒ `project_status = null`.
- `project_status = abgeschlossen` deaktiviert den Foto-Track: vorhandenes
  `photo_status` wird gelöscht, weitere Foto-Statuswechsel werden mit 422
  abgewiesen.
- `DELETE` entfernt die Zeile aus beiden Boards. Die Ereignisse bleiben in
  `workflow_events` erhalten.
- Nach jeder Mutation muss mindestens ein Track gesetzt sein.

Jeder Statuswechsel schreibt **genau ein** `workflow_events`-Ereignis mit
korrektem `track`. Das explizite Setzen und das implizite Leeren des anderen
Tracks sind je ein Ereignis. Ein Positions-only Move schreibt keins. Die
Chronik wird im Detail-Dialog der jeweiligen Karte angezeigt, nicht als
eigene Board-Ansicht; sie enthält nur die Ereignisse des eigenen Tracks.

Der Handoff ist die Äquivalenz zum alten Projekt-zu-Foto-Übergang und erzeugt
den Foto-Track aus dem Projekt: Ein Super-Admin setzt `photo_status` auf
`nicht_importiert` **desselben Items**. Ein zweites Item entsteht nicht; ein
bereits gesetzter Foto-Track führt zu 422 `already_handed_off`. Ein reines
Projekt ohne Foto-Track bleibt direkt im Projekte-Board möglich, ist aber
fachlich die Ausnahme und wird nicht durch einen Guard erzwungen.

Der umgekehrte Handoff hängt den Projekt-Track an einen bestehenden
Foto-Auftrag: Nur ein Super-Admin setzt `project_status` auf `anfrage`
**desselben Items**, optional auf einen anderen gültigen Projektstatus.
Für Status außer `storniert` und `abgeschlossen` bleibt `photo_status`
unverändert; für diese beiden Werte gelten die Cross-Track-Regeln aus §5, der
Foto-Track wird also geleert und ein zweites Ereignis mit `track=photo`
geschrieben, sodass das Item das Foto-Board verlässt. Ein bereits gesetzter
Projekt-Track führt zu 422 `already_handed_off`. Auch dieser Handoff erzeugt
kein zweites Item und schreibt für den Projekt-Track genau ein Ereignis mit
`track=project`, `from_status=null` und `to_status` dem gesetzten
Projektstatus (Standard `anfrage`) — zusätzlich zu dem Foto-Ereignis, wenn der
Status den Foto-Track leert.

## 6. API-Vertrag

Alle Routen liegen in der Gruppe `auth:api` + `management` unter
`/api/management`:

| Board | Kanonische Basis | Alias (eine Version) |
|---|---|---|
| Projekte | `/workflow/projects` | `/projects` |
| Fotoaufträge | `/workflow/photo-jobs` | `/photo-jobs` |

Beide Basis-Pfade unterstützen `GET` (Liste), `POST` (Anlegen),
`PUT /{id}` (Update), `PATCH /{id}/move` mit `{status, position}`,
`DELETE /{id}` und `POST /{id}/handoff` (Projekte → Foto bzw. Foto →
Projekt; nur Super-Admin). Die Handoff-Antwort ist bei der Projekte-Basis
`photo_job`, bei der Foto-Basis `project`. Die Antwortschlüssel der Listen
bleiben `projects` bzw. `photo_jobs`. Die alte Route-Kennung bleibt für
Bookmarks erhalten; die neuen Pfade tragen `api.management.workflow.*`.
Die Handoff-Namen sind `api.management.workflow.projects.handoff` bzw.
`api.management.workflow.photo-jobs.handoff`, die Aliase
`api.management.projects.handoff` bzw. `api.management.photo-jobs.handoff`.

### Feldmaskierung (Sicherheitsgrenze)

Die Antworten sind explizite Allow-Listen, niemals ein vollständiges Model.

- Projekte-Response: `id`, `status`, `position`, `owner`, `assignee`,
  `created_at`, `other_track_status`, `notes`, `client_name`, `email`,
  `phone`, `package`, `price_cents`, `payment_status`, `events` (nur
  `track=project`). Keine Foto-Domänenfelder.
- Foto-Response: `id`, `status`, `position`, `owner`, `assignee`,
  `created_at`, `other_track_status`, `notes`, `title`,
  `lightroom_catalog`, `lightroom_catalog_is_mine`, `total_count`,
  `selected_count`, `target_gallery_id`, `events` (nur `track=photo`).
  **Nie** `client_name`, `email`, `phone`, `package`, `price_cents` oder
  `payment_status`. `other_track_status` ist ausschließlich der Statuswert
  des anderen Tracks, ohne Domänendaten.

`lightroom_catalog_is_mine` bleibt eine Anzeige-Convenience, keine
Serversecrecy: der Rohwert gehört zum Form-Roundtrip und liegt im Payload.
Die UI blendet fremde Kataloge für Fotografen aus; Super-Admins sehen sie.
Kataloge werden weiterhin pro User verwaltet
(`features/infrastructure/26-per-user-settings.md`).

## 7. Frontend

`useProjectsBoard` und `useProductionBoard` lesen und schreiben die kanonischen
`/workflow/*`-Endpunkte. Die Boards unverändert zu halten heißt: gleiche
Karten, gleicher DnD-Adapter (`@atlaskit/pragmatic-drag-and-drop`), gleicher
Status-Select-Fallback auf Mobile und für Nicht-Super-Admins, gleiche Tabs,
gleiche Rollen-Gates. Neu sind nur die Spalten für die neuen Statuswerte,
das Badge für den anderen Track (`other_track_status`) und der Chronik-
Abschnitt im Detail-Dialog.

## 8. Auto-Cleanup

`app:cleanup-board-items` (täglich 06:00) löscht hart nach Grace
`BOARD_CLEANUP_GRACE_DAYS` (Standard 7 Tage), markenweit, mit Log pro Item.
Gelöscht wird nur, wenn **alle gesetzten Tracks** Finalzustände sind
(Projekte `abgeschlossen|storniert`, Fotos `exportiert|abgebrochen`;
`bezahlt` bleibt kein Kandidat). Die vier Fälle:

- nur `photo_status = exportiert|abgebrochen` (Projekt-Track `null`) →
  löschen;
- nur `project_status = abgeschlossen|storniert` (Foto-Track `null`) →
  löschen;
- beide Tracks gesetzt und beide final → löschen;
- beide Tracks gesetzt, aber nur einer final → **nicht** löschen.

Nach jeder Löschung wird die Positionsspalte **jedes gesetzten Tracks** —
`project_position` bzw. `photo_position` — unter dem Board-Lock auf `0..n-1`
reindexiert. Ein Item, das in beiden Tracks qualifiziert, wird nur einmal
gelöscht. `workflow_events` bleiben auch nach dem Löschen erhalten. Die
`updated_at`-Semantik (position-only Move zählt als Board-Aktivität, Reindex
per `saveQuietly`) bleibt unverändert.

## 9. Verifikationsgrenze

Dieses Dokument definiert den SOLL-Vertrag, nicht den Abschlussstatus der
Implementierung. Ein grüner Teil-Lauf (zum Beispiel `@smoke`) ist keine
Aussage, dass alle Board-Pfade oder Rollen verifiziert sind; insbesondere
beweist sie weder die getrennte Reindexierung der beiden Track-Spalten noch
die Cleanup-Regel „alle gesetzten Tracks final". Die Board-Specs laufen wegen
ihres gemeinsamen dirty Zustands serial; das ist eine
Test-isolationseigenschaft, keine Abhängigkeit zwischen Tests. Die
vollständige Auswahl steht in `features/e2e-test-strategy.md`.
