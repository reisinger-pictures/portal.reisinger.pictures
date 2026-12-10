# Soft-Delete und Papierkorb

Vertrag für „Löschen heißt wiederherstellbar" (#329, #330, #331) und für die
bewusst ausgenommenen Domänen. Ein Löschpfad, der nicht hier steht, hat keinen
Papierkorb-Eintrag.

## 1. Abgedeckte Entitäten

| Domäne (API) | Modell | Track |
| --- | --- | --- |
| `workflow_project` | `WorkflowItem` | `project` |
| `workflow_photo_job` | `WorkflowItem` | `photo` |
| `action_draft` | `ActionDraft` | — |
| `ea_invoice_preparation` | `EaInvoicePreparation` | — |
| `ea_entry` | `EaEntry` | — |
| `gallery_group` | `GalleryGroup` | — |
| `product` | `Product` | — |
| `text_snippet` | `TextSnippet` | — |
| `coupon` | `Coupon` | — |
| `lightroom_catalog` | `LightroomCatalog` | — |

Genau diese neun Modelle tragen `App\Models\Concerns\SoftDeletable`. Ein
`workflow_item` erscheint über zwei Domänen im Papierkorb, weil es zwei
Status-Tracks hat; `track` benennt die betroffene Spur.

## 2. Bewusst ausgenommene Domänen

Jede Tabelle außerhalb von §1 ist **nicht** weich löschend: Nutzer, Galerien,
Fotos, Aufträge, Verträge, Dokumente, Marken-Konfiguration und die
EAR-Stammdaten haben keinen Papierkorb-Eintrag. Ein Löschpfad dort ist ein
harter Löschpfad oder existiert nicht; ein Wiederherstellen ist für diese
Domänen bewusst nicht vorgesehen. `TrashService::isDomain()` lehnt eine
unbekannte Domäne ab, statt sie stillschweigend zu akzeptieren.

## 3. Lebenszyklus

- `deleteBy(User $actor)` setzt `deleted_by` und danach `deleted_at`. Beide
  Spalten kamen mit V098 (additiv, nullable, UUID-FK `users` mit
  `nullOnDelete`).
- `restoreBy(User $actor)` räumt **beide** Spalten ab und läuft über den
  normalen Eloquent-Restore, damit Modell-Events und der Scout-Reindex
  ausgelöst werden. Die gespeicherte Zuschreibung wird bewusst gelöscht: eine
  wiederhergestellte Zeile sieht wie eine gewöhnliche Zeile aus.
- Weder Löschen noch Wiederherstellen versendet Mail oder wiederholt einen
  zerstörenden Seiteneffekt.

## 4. Aufbewahrung und endgültige Löschung

`app:purge-soft-deleted {--days=30} {--dry-run}` entfernt weich gelöschte
Zeilen endgültig, sobald die Aufbewahrungsfrist abgelaufen ist; der Scheduler
ruft ihn täglich um 03:30 mit `withoutOverlapping()` und `onOneServer()`.
29 Tage sind kein Purge, 31 Tage sind ein Purge, `--dry-run` lässt alle Daten
stehen. Der Purge ruft nie `delete()` erneut auf, sondern erzwingt die
endgültige Löschung pro Zeile über `forceDelete()` samt der bestehenden
Cleanup-Hooks (Dateien, Suchindex, Buchungen, Kaskaden; unter anderem
`DB::afterCommit`-Pfade in den Modell-Hooks). Der Lauf selbst klammert keine
Transaktion um alle Zeilen. Ein Fehler pro Zeile wird
gefangen, protokolliert und führt zu Exit 1 (fail-closed); das Log enthält
Domäne, Modell, ID, den ausführenden Nutzer der Löschung und die
Fehlermeldung — aber **keine Zeileninhalte** (kein Name, keine Adresse, kein
Betrag).

## 5. Wiederherstellungs-Grenzen

Ein Eintrag ist nicht deshalb wiederherstellbar, weil er löschbar war. Der
Restore prüft Domänen-Invarianten und antwortet mit `409`, statt eine
inkonsistente Zeile zu erzeugen:

| Domäne | Verweigerung |
| --- | --- |
| `action_draft` | Der Entwurf wurde bereits ausgeführt (Status nicht mehr `draft`). |
| `ea_invoice_preparation` | Die Vorbereitung ist bezahlt (`paid_at` gesetzt) oder der Monat ist abgeschlossen/signiert. |
| `ea_entry` | Der Monat ist abgeschlossen oder signiert. |
| `coupon` | Der Coupon wurde bereits verwendet (`used_count > 0`) oder der Code ist in dieser Marke erneut vergeben. |
| `gallery_group` | Die Wiederherstellung würde einen Zyklus in der Gruppenhierarchie erzeugen. |
| `workflow_project` / `workflow_photo_job` | Der Eintrag hat auf dieser Spur keinen Status mehr. |

## 6. Marken- und Eigentümergrenze

Der Papierkorb liest ausschließlich Zeilen der aktuellen Marke
(`brand = BrandRegistry::currentId()`). `lightroom_catalog` ist bewusst
markenlos und grenzt stattdessen über `user_id` des aufrufenden Nutzers ab.
Eine Wiederherstellung außerhalb dieser Grenze ist ein `404`, kein Datenleck.

## 7. Oberflächen

- Portal-UI: `/papierkorb` listet Domäne, Label, `deleted_at` und den
  ausführenden Nutzer; pro Zeile gibt es genau eine Wiederherstellen-Aktion.
  Der sichtbare Hinweis lautet: „Einträge werden 30 Tage nach dem Löschen
  automatisch endgültig entfernt. Bis dahin kannst du sie wiederherstellen.“
- API: `GET /api/management/trash`, `POST /api/management/trash/{domain}/{id}/restore`.
- MCP: Löschen ist ausschließlich Soft-Delete; kein Tool erreicht eine
  endgültige Löschung ([MCP-Vertrag](../mcp/01-access-tokens-and-tool-permissions.md), D-140).

## 8. Belege

- `backend/app/Models/Concerns/SoftDeletable.php` — `deleteBy`/`restoreBy`.
- `backend/app/Services/TrashService.php` — Domänenliste, Marken-/Eigentümergrenze, Restore-Grenzen.
- `backend/app/Console/Commands/PurgeSoftDeleted.php`, `backend/routes/console.php` — Aufbewahrungslauf.
- `backend/tests/Feature/Trash/PurgeSoftDeletedTest.php` — 29/31 Tage, `--dry-run`, Fail-closed, Marken-Scan, PII-freies Log.
