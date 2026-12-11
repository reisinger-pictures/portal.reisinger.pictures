# Kanban-Board (Projekte & Bildbearbeitung) — verbindlicher Vertrag

Status: SOLL (Target State)
Stand: 2026-12-07

Dieses Dokument ist die verbindliche Referenz für das vereinheitlichte
Workflow-Modell. Die vorherige Fassung mit zwei Entitäten ist als
[superseded](11-kanban-board.legacy.md) markiert und beschreibt nur noch die
Altdaten, die in Issue #323 übernommen werden. Umsetzung und offene Punkte:
Issue #322; Owner-Entscheidungen
[D-137](11-kanban-board.md#d-137-einheitlicher-workflow-eine-entität-zwei-status-tracks)
für das Modell und
[D-138](11-kanban-board.md#d-138-getrennte-positionsspalten-und-cleanup-aller-gesetzten-tracks)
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
- Gemeinsam: `name` (nullable, `string(255)`) als einzige Namensquelle beider
  Views; `client_name` und `title` bleiben nur als historische Spalten und
  akzeptierte Schreib-Aliase liegen (siehe §6 „Namensfeld“).
- Projekt-Domäne: `email`, `phone`, `package`, `price_cents`
  (ganze Cent, integer), `payment_status`.
- Foto-Domäne: `lightroom_catalog` (weiterhin String, kein FK),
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

#### Namensfeld

Beide Boards lesen und schreiben **denselben Wert** `name` des
`workflow_items`-Datensatzes. `client_name` (Projekte) und `title`
(Bildbearbeitung) sind retired Spalten: Sie bleiben in Bestandszeilen liegen
und werden von allen Lesepfaden ignoriert. Die Schreibpfade akzeptieren sie
weiterhin als Aliase, bilden sie aber ausschließlich auf `name` ab; kein
Schreibpfad ändert die Altspalten. Ist `name` und ein Alias im selben Request
enthalten, gewinnt `name`. Beide Anlege-Pfade verlangen einen nichtleeren
Namen (`required|string|max:255`), beide Update-Pfade erlauben das Auslassen
(`sometimes|string|max:255`). Karten, Detail-Dialoge und Formulare nutzen
ausschließlich `name`; die Beschriftung bleibt je Board „Kundenname“ bzw.
„Titel“. Ein Datensatz ohne gesetzten Namen zeigt erfundenen Ersatznamen
weder auf einer Karte noch in einem Löschdialog. Handoffs und Statuswechsel
sind namensneutral: sie ändern den Namen weder noch leiten sie ihn aus einer
Altspalte ab. Bestandsnamen wurden einmalig aus `client_name` (bevorzugt)
oder `title` in `name` übernommen; dabei zählt nur ein echter Wert, also weder
leer noch ausschließlich aus Leerzeichen bestehend, und der übernommene Name
wird von umgebenden Leerzeichen befreit. Zeilen ohne echten Alt-Namen bleiben
ohne Namen.

### Feldmaskierung (Sicherheitsgrenze)

Die Antworten sind explizite Allow-Listen, niemals ein vollständiges Model.

- Projekte-Response: `id`, `status`, `position`, `owner`, `assignee`,
  `created_at`, `other_track_status`, `notes`, `name`, `email`,
  `phone`, `package`, `price_cents`, `payment_status`, `events` (nur
  `track=project`). Keine Foto-Domänenfelder.
- Foto-Response: `id`, `status`, `position`, `owner`, `assignee`,
  `created_at`, `other_track_status`, `notes`, `name`,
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

### 7.1 Eingabeart, Tastatur und Touch-Ziele

- **Drag & Drop nur mit feinem Zeiger:** Das Projekte-Board aktiviert DnD
  zusätzlich zur Breite nur bei `(pointer: fine)` (`useIsPointerFine`). Ein
  Tablet ≥768 px mit grobem Zeiger scrollt seine Spalte per Wisch; die
  Karte trägt dann kein `touch-none`. Der Status-Select bleibt der Fallback.
- **Reihenfolge per Tastatur:** Der Status-Select hängt immer ans Spaltenende.
  Deshalb trägt jede Karte je einen „nach oben/unten"-Button, die die Position
  innerhalb der Spalte um eins verschieben (`move(id, status, position)`);
  an den Enden sind sie deaktiviert.
- **Touch-Ziele:** Karten- und Baum-Aktionen (Löschen, Details, Handoff,
  Spalten-`+`, Struktur-Buttons) sind mindestens 44 px hoch (`min-h-11`), und
  jedes Icon-only-Control trägt einen deutschen `aria-label` mit dem
  Objektnamen; `title`/`data-tip` allein ist kein Accessible Name.
- **Board-Tabs** sind `<button type="button" aria-pressed>` — als `<a>` ohne
  `href` waren sie nicht fokussierbar.
- **Angebots-Import:** Ein abgelegtes Angebots-PDF öffnet das Formular in der
  Spalte `angebot` und befüllt Kundenname und E-Mail; das Overlay erscheint
  nur bei einem `Files`-Drag (kein internes Karten-Drag), die Extraktion ist
  als `role="status"`-Text angesagt. Die Geheimnis-Warnung zum Extern-Link
  steht vor dem Erzeugen des Links.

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

## 10. Board-Projekt ↔ Bestellung (PB-15)

Zwei Gegenstände heißen „Projekt“ und waren in der Oberfläche nicht zu
unterscheiden; dieser Abschnitt legt die Begriffe und die Verknüpfung
zwischen dem kaufmännischen Board-Vorgang und dem Portal-Kauf fest
(Issue #420):

- **Board-Projekt** ist ein `workflow_items`-Eintrag mit gesetztem
  Projekt-Track (`project_status`), geführt im Projekte-Board (§1, §6).
  Ein Eintrag nur mit Foto-Track ist ein Foto-Auftrag, kein Board-Projekt.
- **EA-Projekt** ist der Projektstamm der EA-Buchhaltung (`ea_projects`),
  über `ea_project_id` an EA-Buchungen gebunden. Es hat mit dem Board
  nichts zu tun; die Semantik von `ea_project_id` bleibt unverändert.
- Die Oberfläche kennzeichnet die beiden Begriffe an den betroffenen
  Stellen ausdrücklich: die Verknüpfung an einer Bestellung heißt
  „Board-Projekt“, das Zuordnungsfeld in den EA-Buchungsdialogen
  (Anlegen und Bearbeiten) heißt „EA-Projekt“. Das bloße Wort „Projekt“
  bezeichnet in diesen Dialogen keinen der beiden Gegenstände mehr.
  Die kanonischen Definitionen stehen im
  [Glossar](../tech/10-terminology.md).

### Verknüpfung

- `orders.workflow_project_id` ist eine nullable UUID-Fremdschlüsselspalte
  auf `workflow_items` mit `nullOnDelete` und einem Index auf der Spalte.
  Schema, Backfill (keiner: Bestandsbestellungen bleiben unverknüpft) und
  Rollback (`down()` leer) stehen in
  [AD-2](../tech/07-architectural-decisions.md#ad-2); diese Datei führt
  selbst keine Migrationsnummer.
- Verknüpfbar ist nur ein Board-Projekt derselben Marke wie die
  Bestellung (eine markenlose Bestellung verknüpft nur mit einem
  markenlosen Eintrag). Eintrag muss existieren, nicht weich gelöscht
  sein und den Projekt-Track gesetzt haben. Unbekannte, fremdmarkige,
  nur fotografische und weich gelöschte IDs antworten einheitlich mit
  422 und der deutschen Meldung „Das angegebene Board-Projekt existiert
  nicht oder gehört zu einer anderen Marke.“ — der Endpunkt ist damit
  kein Existenz-Orakel über Markengrenzen hinweg.
- `PUT /api/management/orders/{id}/workflow-project` mit
  `{workflow_project_id}` (Schlüssel muss vorhanden sein, Wert UUID oder
  `null` zum Lösen) steht unter demselben Management-Gate wie die
  Bestellliste. Die Bestellung wird markenscharf gesucht wie beim
  Statuswechsel (fremde Bestellung: 404; reservierter Null-Brand-Aktor:
  403). Die Antwort ist `{success, order}` mit dem `OrderResource` nach
  dem Laden der Relation.
- Das `OrderResource` führt `workflow_project_id` und ein geschachteltes
  `workflow_project` (`id`, `name`) nur, wenn die Relation geladen wurde
  (Management-Bestellliste und Verknüpfungsantwort). Die
  kundenbezogene Bestellliste lädt die Relation nie und bleibt
  unverändert; die interne Verknüpfung gelangt nicht in Kundenantworten.
- Hartes Löschen eines Board-Projekts löst die Verknüpfung per
  Fremdschlüssel auf (`nullOnDelete`). Weiches Löschen (Papierkorb)
  lässt die Spalte stehen; die Relation löst dann zu `null` auf und der
  Name ist nicht verfügbar, bis das Projekt wiederhergestellt oder die
  Verknüpfung gelöst wird.
- Die Bestellansicht zeigt je Bestellung ein Select „Board-Projekt“ mit
  den für den Akteur sichtbaren Board-Projekten; den Namen eines
  verknüpften Projekts zeigt sie zusätzlich, solange das Projekt lebt,
  aber nicht in der Liste steht. Nach weichem Löschen löst die
  Relation zu `null` auf und das Select fällt auf die ID zurück, bis die
  Verknüpfung gelöst oder das Projekt wiederhergestellt wird. Die
  Board-Karte zeigt keine Zahl verknüpfter Bestellungen — das
  Projekte-Payload bleibt die Allow-Liste aus §6, eine Zählung ist kein
  Teil dieser Entscheidung.
- Manuelle Angebote und Rechnungen (`type=offer|invoice`) bleiben
  transiente PDF-Dokumente: ein Angebot speichert nichts, eine manuelle
  Rechnung nur die Nummernreservierung. Das PDF kennt kein
  Betreff-/Projektfeld; es wird daher keine Verknüpfung vorgetäuscht.
  Die Verknüpfung gilt ausschließlich für persistierte Bestellungen.

## Owner Decisions

### D-137: Einheitlicher Workflow: eine Entität, zwei Status-Tracks

Die zwei Boards werden zu zwei gefilterten Views auf **eine** Entität
`workflow_items`: `project_status` und `photo_status` sind beide nullable,
mindestens einer ist gesetzt, `null` blendet die Karte im jeweiligen Board
aus. Es gibt keine dritte Ansicht, keine gemischte Spalte und kein zweites
Schreibpfad-Paar; Boards, Drag & Drop, Tabs und Rollen bleiben unverändert.
`storniert` löscht den Foto-Track, `abgebrochen` den Projekt-Track,
`abgeschlossen` deaktiviert den Foto-Track und `DELETE` entfernt die Zeile aus
beiden Boards; die Ereignisse bleiben in `workflow_events` erhalten. Jeder
Statuswechsel schreibt genau ein Ereignis mit korrektem `track`, die Chronik
erscheint im Detail-Dialog der Karte. `veröffentlicht` ist der Portfolio-Value
(nicht `portfolio_veroeffentlicht`); ein State `blogbeitrag` gibt es nicht,
der redaktionelle Lebenszyklus bleibt eine Notiz/Checkliste. `bezahlt` ist
kein Endstatus und löst keinen Cleanup mehr aus; Finalzustände sind
`abgeschlossen|storniert` bzw. `exportiert|abgebrochen`.

Track-scoped DTOs sind die Sicherheitsgrenze: der Foto-Endpoint liefert nie
`client_name`, `email`, `phone`, `package`, `price_cents` oder
`payment_status`, der Projekte-Endpoint keine Foto-Domänenfelder. Der
gemeinsame Name erscheint in beiden DTOs ausschließlich als `name`. Die
Frontend-Berechtigung `canAccessProjectsBoard` wird auf
`isAdmin || isSuperAdmin` korrigiert und entspricht damit dem Backend-Gate
(Projekte Admin + Super-Admin, Fotos Fotograf + Super-Admin). Die alten
Routen `/api/management/projects` und `/api/management/photo-jobs` bleiben
für eine Version als Aliase der kanonischen `/api/management/workflow/*`-
Pfade erhalten. V094 ist schema-only und ohne Backfill; `projects`,
`photo_jobs` und `workflow_logs` bleiben physisch liegen und werden erst
nach der verifizierten Produktionsübernahme in Issue
[#323](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/323)
in einem eigenen Change entfernt. Vertrag:
[`features/b2b/11-kanban-board.md`](11-kanban-board.md). Issue
[#322](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/322).

Die Aussage zum Löschen bei einem finalen Track ist durch
[D-138](11-kanban-board.md#d-138-getrennte-positionsspalten-und-cleanup-aller-gesetzten-tracks)
**superseded**: ein einzelner finaler Track löst den Cleanup nicht mehr aus;
gelöscht wird nur, wenn alle gesetzten Tracks final sind. Die Finalzustände
und die Cross-Track-Regeln selbst bleiben unverändert.

### D-138: Getrennte Positionsspalten und Cleanup aller gesetzten Tracks

`workflow_items` bekommt mit V095 die zwei unabhängigen Positionsspalten
`project_position` und `photo_position` (jeweils unsigned integer, Default 0);
die geteilte Spalte `position` samt ihren Indizes entfällt. V094 ist nicht
deployt und es gibt keine Produktionszeilen, daher gibt es keinen Backfill.
Die Board-Antworten behalten bewusst den Schlüssel `position`, jetzt als Wert
der jeweiligen Track-Spalte; das Frontend bleibt unverändert.

Der Auto-Cleanup löscht ein Item hart nur, wenn **alle gesetzten Tracks**
Finalzustände sind — Grace 7 Tage, markenweit, hart, Reindex je Track mit
dessen eigener Positionsspalte, Ereignisse bleiben in `workflow_events`, und
`bezahlt` bleibt kein Finalzustand. Konkret: nur der Foto-Track final
(`photo_status` in `exportiert|abgebrochen`, Projekt-Track `null`) → löschen;
nur der Projekt-Track final (`project_status` in `abgeschlossen|storniert`,
Foto-Track `null`) → löschen; beide Tracks gesetzt und beide final → löschen;
beide Tracks gesetzt, aber nur einer final → **nicht** löschen.

Ein reiner Foto-Auftrag ohne Projekt ist zulässig und bleibt zulässig. Ein
reines Projekt ohne Foto-Track ist technisch möglich (direktes Anlegen im
Projekte-Board), aber fachlich die Ausnahme: normalerweise entsteht der
Foto-Auftrag über den Handoff aus dem Projekt. Das wird dokumentiert und
**nicht** durch einen Guard erzwungen. Ein Item darf weiterhin in beiden
Boards gleichzeitig sichtbar sein; `null` bedeutet „in diesem Board nicht
sichtbar", und mindestens ein Track ist gesetzt.

Diese Entscheidung präzisiert
[D-137](11-kanban-board.md#d-137-einheitlicher-workflow-eine-entität-zwei-status-tracks) bei
Positionsspalte und Cleanup. Vertrag:
[`features/b2b/11-kanban-board.md`](11-kanban-board.md). Issue
[#322](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/322),
[#324](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/324).

### D-141: Board-Projekt ↔ Bestellung und die Begriffe „Board-Projekt“ / „EA-Projekt“

Owner-Entscheidung vom 2026-12-11 (Issue #420). Eine Bestellung verweist
mit der nullable Spalte `orders.workflow_project_id` auf genau ein
Board-Projekt — einen `workflow_items`-Eintrag mit gesetztem
Projekt-Track — oder auf keines. Verknüpfbar ist nur, wer unter dem
Management-Gate steht, und nur innerhalb derselben Marke wie die
Bestellung; unbekannte, fremdmarkige, nur fotografische und weich
gelöschte Projekte antworten mit derselben deutschen 422-Meldung.
`null` löst die Verknüpfung; hartes Löschen des Projekts löst sie per
Fremdschlüssel auf. Die Felder erscheinen nur in Management-Antworten,
nie in der kundenbezogenen Bestellliste. Manuelle Angebots- und
Rechnungs-PDFs bleiben transient und werden nicht verknüpft; die
Board-Karte erhält keine Bestellzählung.

Begrifflich ist das Board-Projekt strikt vom EA-Projekt
(`ea_projects`, `ea_entries.ea_project_id`) getrennt. Die Oberfläche
nennt die Bestell-Verknüpfung „Board-Projekt“ und das Zuordnungsfeld der
EA-Buchungsdialoge „EA-Projekt“; das unqualifizierte Wort „Projekt“
bezeichnet dort keinen der beiden Gegenstände. Vertrag: §10. Issue
[#420](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/420).
