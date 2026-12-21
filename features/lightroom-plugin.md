# Lightroom Plugin — admin.lrplugin

**Stand:** 2026-12-21
**Version:** 1.1.2 (retired keychain password entry discarded; plugin login via API token, token management in the portal profile)
**Brand:** RP-only (portal.reisinger.pictures)

## Übersicht

Das Lightroom Plugin erlaubt Fotografen, direkt aus Adobe Lightroom Classic heraus Galerien auf dem Reisinger Foto Portal zu verwalten, Bilder hochzuladen und Bewertungen zu synchronisieren.

## Architektur

```
admin.lrplugin/
├── Info.lua                 — Plugin-Metadaten, VERSION, MenuItems
├── Api.lua                  — API-Client (Login, Call, Upload, Retry)
├── ManagerCore.lua          — Haupt-Logik (Login, Galerie-Baum, Upload, Sync)
├── SelectionManager.lua     — Einstieg Bewertungs-Galerien (mode=selection)
├── DeliveryManager.lua      — Einstieg Delivery-Galerien (mode=delivery)
├── GalleryDialog.lua        — Galerie Create/Edit-Modal
├── MetaGalleryDialog.lua    — Meta-Galerie Create/Edit-Modal
├── InviteDialog.lua         — Einladungs-Links verwalten
├── RatingStatusDialog.lua   — Bewertungs-Status + Sync (neu in 1.1.1)
├── Utils.lua                — slugify, flattenGroups, flattenGalleries
├── PluginInfoProvider.lua   — Plugin-Settings-Tab (URL, Login)
└── json.lua                 — JSON-Parser (Lightroom 8+ kompatibel)
└── tests/                  — Lua-/Static-Regressions-Harness (ohne Lightroom-Runtime)
```

## Unterstützte Features

### Galerien verwalten

| Feature | Status | Endpunkt |
|---------|--------|----------|
| Galerie-Baum laden (filter_type=selection\|delivery) | ✅ | `GET /api/management/galleries` |
| Galerie anlegen (selection/delivery) | ✅ | `POST /api/management/galleries` |
| Galerie bearbeiten (alle Felder) | ✅ | `PUT /api/management/galleries/{id}` |
| Galerie löschen | ✅ | `DELETE /api/management/galleries/{id}` |
| Meta-Galerie anlegen/bearbeiten/löschen | ✅ | gallery-groups CRUD |
| Einladungs-Links generieren (mass/personal) | ✅ | `POST /api/management/galleries/{id}/invites` |
| Einladungs-Links widerrufen | ✅ | `DELETE /api/management/invites/{id}` |
| Org-Zuordnung (org_ids) | 🔲 *nicht im Plugin* | — |

### Upload

| Feature | Status | Details |
|---------|--------|---------|
| JPEG-Export (Q80, sRGB) | ✅ | Inklusive |
| Selection: max 3000px long edge | ✅ | |
| Delivery: Full Size | ✅ | |
| lr_uUID im Upload | ✅ | Backend ersetzt via UUID |
| replace=1 Flag | ✅ 1.1.1 | Immer gesendet |
| Retry bei 5xx/Curl-Fehlern | ✅ 1.1.1 | 1× nach 2s Sleep |
| Temp-/Rendition-Cleanup | ✅ 1.1.1 + hardening | Nur frisch gerenderte, erfolgreich hochgeladene Pfade werden gelöscht; keine pauschale Verzeichnis-Löschung |
| Abbruch-/Fehlerstatus | ✅ hardening | Fehlgeschlagenes oder abgebrochenes `waitForRender` wird nie als frischer Upload akzeptiert |
| Log-Datei (upload_log.txt) | ✅ | Im run-spezifischen Temp-Ordner |

### Long-running manager sessions

Authenticated calls from the manager and its gallery, group, invite and rating dialogs use one bounded session holder. A `401` triggers at most one renewal: the stored API token is re-validated through `Api.login`; a `401`/`403` is terminal, transport errors stay retryable. A failed or exhausted renewal is surfaced as an expired-session message. The PAT stays in the in-memory session holder while the plugin runs; only the at-rest copy lives in the OS keychain. Uploads keep the same bound and remain idempotent through `replace=1`.

### Group hierarchy safety

`Utils.flattenGroupChoices()` rejects malformed cycles with a visited set. When editing a meta-gallery, the edited group and its complete descendant subtree are removed from the parent choices; root choices and unrelated child groups remain available. The gallery group picker uses the same cycle-safe flattening without excluding its current valid group.

### Regression harness

The plugin has no Lua runtime in the repository container. Run `admin.lrplugin/tests/run.sh` from the repository root. It uses `tests/regression.lua` when `lua` is available; otherwise it runs the no-dependency `tests/static_regression.py` structural Lua check plus the malformed group-tree fixture assertions.

### Selection-Workflow (Rating Sync)

| Feature | Status | Details |
|---------|--------|---------|
| Bewertungs-Export laden | ✅ | `GET /api/management/galleries/{id}/export` |
| Rating in LR-Metadata schreiben | ✅ | `photo:setRawMetadata("rating", avg_rating)` |
| Pick-Flag bei Ø≥4 Sterne | ✅ 1.1.1 | `setRawMetadata("pick", 1)` |
| Kommentare in LR-Instructions | ✅ | `setRawMetadata("instructions", all_comments)` |
| Sync-Optionen wählbar (Rating/Pick/Comments) | ✅ 1.1.1 | Checkboxen im Dialog |
| Rating-Status anzeigen (wer hat bewertet) | ✅ 1.1.1 | `GET rating-status` + Export-Tabelle |
| Personen-Übersicht (Name, E-Mail, Fortschritt) | ✅ 1.1.1 | |
| Bilder-Übersicht (Ø Sterne, Kommentare) | ✅ 1.1.1 | |

### Branding

| Feature | Status |
|---------|--------|
| RP (portal.reisinger.pictures) | ✅ |
| SRP (buy.reisinger.pictures) | ❌ *entfernt in 1.1.1* |

## Authentifizierung

Das Plugin meldet sich mit einem **Personal Access Token** (Sanctum Bearer) an.
Der Token wird im Portal unter „Mein Profil → API-Tokens“ erzeugt (#484), im
Plugin-Dialog eingegeben und im Betriebssystem-Schlüsselbund gespeichert. Der
frühere Passwort-Login (`POST /api/auth/login`) und die JWT-Cookies existieren
nicht mehr; das opake Browser-Session-Cookie (`rp_session`) ist bewusst kein
Plugin-Credential. Ein `401` bedeutet widerrufenen/abgelaufenen Token und wird
als termineller Sitzungsfehler gemeldet. Der Einstellungsdialog bietet „Token
entfernen": Da `LrPasswords` kein Delete kennt, wird der Keychain-Eintrag mit
einem reservierten Marker überschrieben; die eigentliche Widerrufung des Tokens
erfolgt im Portal unter „Mein Profil → API-Tokens".

Der Keychain-Eintrag ist an den API-Ursprung gebunden: Produktion
(`https://portal.reisinger.pictures`) nutzt den historischen Schlüssel
`portalApiToken`, jede andere Herkunft (z. B. `http://localhost:4321` bei
`useLocal`) besitzt einen eigenen Eintrag `portalApiToken:<origin>`. Dadurch
wird ein Produktions-Token nie an einen anderen Ursprung gelesen oder gesendet,
und ein lokaler Login überschreibt den Produktions-Token nicht. Ein
bestehender, noch nicht migrierter `portalApiToken`-Eintrag aus einer älteren
Plugin-Version wird nach dem Upgrade einmalig verworfen, weil sein Ursprung
nicht retroaktiv bestimmbar ist (alte lokale Logins lagen unter demselben
Schlüssel); der Nutzer meldet sich dafür einmal neu an. Ein persistenter
Marker verhindert ein zweites Verwerfen – danach gehört der historische
Schlüssel wieder ausschließlich Produktion. Ursprungsbezogene Einträge
(`portalApiToken:<origin>`) bleiben davon unberührt. Der Marker wird erst
gesetzt, nachdem das Verwerfen nachweislich gelungen ist (oder nichts zu
verwerfen war). Schlägt der Keychain-Zugriff fehl (Lesen wirft, Überschreiben
liefert `false` oder wirft), wird kein Credential aus dem mehrdeutigen Eintrag
akzeptiert: Für den Rest des Prozesses ist der Produktions-Schlüssel auf einen
eigenen Fail-Closed-Schlüssel umgeleitet, der mehrdeutige Eintrag wird weder
gelesen noch überschrieben. Nach einem Neustart wird die Migration erneut
versucht; ist der Keychain weiterhin defekt, muss der Nutzer ihn zuerst
reparieren und das Plugin neu starten.

Der frühere Klartext-Passwort-Eintrag `portalPassword` wird nicht mehr gelesen.
Da `LrPasswords` nicht löschen kann, überschreibt das Plugin ihn beim ersten
Start nach dem Upgrade einmalig mit demselben Forget-Marker wie beim „Token
entfernen"; ein fehlgeschlagener Schreibzugriff wird beim nächsten Start
wiederholt.

Jede Credential-Operation arbeitet mit genau einem Ursprungs-Snapshot, der am
Anfang der Operation festgehalten wird (Manager-Aufruf, Einstellungs-Aktion,
Session). Ein `useLocal`-Wechsel während einer laufenden Operation – etwa
während `LrHttp` liefert – verschiebt niemals ein Credential auf den anderen
Ursprung: Keychain-Lesen/-Schreiben/-Löschen, Token-Validierung,
Session-Erzeugung, Rollenprüfung und Uploads verwenden weiter den Snapshot,
und ein Refresh-Callback erhält den Session-Ursprung explizit, statt die
Einstellung neu zu synchronisieren. Der Standard-Refresh versieht seine
Validierungs-Anfrage mit einem Retry-Gate, das eine inzwischen verworfene
Session nicht erneut sendet; ein eigener Callback erhält Ursprung und
Retry-Gate als Argumente (`refresh(origin, canRetry)`) und muss das Gate an
seine Transport-Anfragen weiterreichen. Weicht der aktuelle Ursprung
vom
Session-Ursprung ab, wird die Session verworfen (JWT gelöscht, abgelaufen),
statt sie auf den anderen Ursprung zu übertragen. Ein während des Tippens
erfasster Token gehört zu dem Ursprung, der beim Tippen ausgewählt war; nach
einem Wechsel wird er verworfen und muss erneut eingegeben werden.

## Backend-Endpunkte (Plugin-Nutzung)

| Methode | URI | Plugin-Nutzung |
|---------|-----|----------------|
| GET | `/api/auth/me` | Role-Check (is_photographer/is_admin) |
| GET | `/api/management/galleries?filter_type=selection\|delivery` | Galeriebaum |
| POST | `/api/management/galleries` | Galerie anlegen |
| PUT | `/api/management/galleries/{id}` | Galerie updaten |
| DELETE | `/api/management/galleries/{id}` | Galerie löschen |
| POST | `/api/management/gallery-groups` | Meta-Galerie anlegen |
| PUT | `/api/management/gallery-groups/{id}` | Meta-Galerie updaten |
| DELETE | `/api/management/gallery-groups/{id}` | Meta-Galerie löschen |
| POST | `/api/management/upload` | Bild-Upload (multipart) |
| GET | `/api/management/galleries/{id}/export` | Bewertungen exportieren |
| GET | `/api/management/galleries/{id}/rating-status` | Bewertungs-Status |
| POST | `/api/management/galleries/{id}/invites` | Einladung generieren |
| GET | `/api/management/galleries/{id}/invites` | Einladungen auflisten |
| DELETE | `/api/management/invites/{id}` | Einladung löschen |

## Version History

| Version | Date | Changes |
|---------|------|---------|
| 1.0.0 | — | Initial release |
| 1.1.0 | — | Meta-Galerien, Einladungen, Delivery, SRP |
| 1.1.1 | 2026-07-18 | Brand-Konsolidierung (RP-only), Upload-Robustheit (replace=1, Retry, Temp-Cleanup), Rating-Status-Dialog, Pick-Flag bei Ø≥4 |
| 1.1.1 hardening | 2026-09-24 | Failed/cancelled renditions fail closed, fresh-path-only cleanup, bounded token renewal, cycle-safe group choices; static regression harness |
| 1.1.2 | 2026-12-21 | The retired `portalPassword` keychain entry is overwritten once with the forget sentinel (LrPasswords cannot delete); API-token storage documentation |
