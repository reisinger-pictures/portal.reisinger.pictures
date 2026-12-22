# portal.reisinger.pictures

Moderne, zustandslose SaaS-Plattform für Fotografen zur Bildauswahl und Auslieferung mit integriertem E-Commerce und B2B-Mandantenverwaltung.

 - 🌟 **[Feature-Übersicht (Für Fotografen & Kunden ansehen)](features/README.md)**
 - 📖 **[Technische Dokumentation & Konzepte ansehen (Für Entwickler)](features/tech/README.md)**

[`Features.md`](Features.md) ist eine ältere Übersichtsseite; die kanonischen
Einstiegspunkte für die aktuelle Dokumentation sind
[`features/README.md`](features/README.md) und
[`features/tech/README.md`](features/tech/README.md).

## 🚀 Hybrides Login-Verfahren

Das Portal unterscheidet strikt zwischen zwei Nutzertypen:

1. **Fotografen & Admins:** Loggen sich über die Sidebar mit E-Mail und Passwort ein, um das System zu verwalten.
2. **Kunden (Gäste):** Erhalten einen individuellen **Magic Link** (`/invite/{token}`). Beim ersten Aufruf identifizieren sie sich (optional) und erhalten danach ein JWT für den direkten Zugriff.

## Lokales Setup (Quickstart mit IntelliJ / PhpStorm)

Die verfügbaren Run-Configs findest du im **Run & Debug** Tab. Es gibt keine
kombinierte Config „Start Alles“: Der Backend-Dienst, die Docker-Services und
der Vite-Server werden bewusst separat gestartet.

### 1. Der reguläre Start
1. Starte **`🐳 [Run] Start Docker (Dev)`**. Das startet den lokalen
   PostgreSQL-16-Service auf Port `5432` (Container `portal_local_db`) und den
   Meilisearch-Service auf Port `7700`. Kein Mailpit — das ist ein optionaler
   nativer Dienst (siehe unten).
2. Starte das Backend über deine lokale PHP-Umgebung (PHP 8.5+ via Homebrew):
   `cd backend && php artisan serve` (läuft auf `http://localhost:8000`).
3. Starte **`⚡ [Run] Frontend: Start Frontend`**. Der Vite-Dev-Server läuft danach
   auf **http://localhost:4321**.

Mailpit ist ein optionaler, nativer Homebrew-Dienst und wird von keinem der
beiden Docker-Run-Configs automatisch gestartet. Starte ihn bei Bedarf mit
`brew services start mailpit` (SMTP `1025`, UI/API `8025`).

### 2. Einmaliges Setup (beim ersten Mal oder nach Pulls)
1. Kopiere `backend/.env.example` nach `backend/.env` und trage die benötigten
   Werte lokal ein. **Vor `composer setup` oder dem ersten Seed muss mindestens
   `ADMIN_EMAIL` gesetzt sein.** Generiere
   außerdem `JWT_SECRET` und `FILE_ENCRYPTION_KEY` nach den Hinweisen im Template.
   Die Datei bleibt untracked; echte Secrets gehören nicht ins Repository.
   Für den lokalen Foto-Speicher aus dem Template zuerst
   `mkdir -p /tmp/portal-reisinger-photos` ausführen. Der Template-Wert
   `PHOTO_STORAGE_PATH=/tmp/portal-reisinger-photos` ist ein absoluter,
   beschreibbarer Local-Dev-Pfad; `/var/www/photos` bleibt ausschließlich der
   Container-/Deployment-Pfad in `backend/.env.ci` und der Produktions-Compose.
2. Installiere die Backend-Abhängigkeiten bei einem frischen Checkout mit
   `composer install` im Verzeichnis `backend`. Der Host braucht dafür neben
   PHP 8.5+ die Erweiterungen `ext-gd` und `ext-zip` — beide sind in
   `backend/composer.json` als Plattformvoraussetzung deklariert, ein
   `composer install` bricht ohne sie mit exit 2 ab. `composer setup` ist nur ein
   Automationsschritt: Es kopiert eine fehlende `.env` nicht interaktiv, erzeugt
   keine Admin-Zugangsdaten und ruft anschließend `migrate --force --seed` auf.
3. Führe **`⚙️ [Setup] Backend: Init (Cache)`** aus. Diese Config führt nur
   `php artisan optimize:clear` aus; sie erstellt weder `.env` noch Keys.
4. Generiere die lokale Anwendungskennung mit `php artisan key:generate` und das
   JWT-Secret mit **`⚙️ [Setup] Backend: JWT Secret generieren`**.
5. Führe **`⚙️ [Setup] Backend: DB Migration (Update)`** aus. Die Config verwendet
   `php artisan migrate --seed`; der Seed ist für den Bootstrap-Admin erforderlich.

*(Für die aktuelle RP-Konfiguration ist keine separate
`portal-srp.test`-Domain mehr Teil des Brand-Setups.)*

### 3. Wartung & Herunterfahren
* **Index aktualisieren:** Wenn du Probleme mit der Suche hast, führe
  **`🔧 [Wartung] Meilisearch Sync & Import`** aus.
* **Feierabend:** Nutze **`🛑 [Core] Stop Docker (Dev)`**, um die lokalen
  Docker-Services herunterzufahren. Für die Test-Services gibt es separat
  **`🛑 [Core] Stop Docker (Test)`**.
* **Achtung:** **`🧨 [Gefahr] DB Reset & Seed`** löscht deine gesamte lokale
  PostgreSQL-Datenbank (Volume `db_data_local`, Datenbank `portal_db`)
  unwiderruflich und baut sie mit `migrate:fresh --seed` neu auf.

### Deployment-Sync (optional)

Der Run-Config **`🚀 [Deploy] Sync Only`** führt `sync.sh` aus. Das Script
verwendet `set -euo pipefail`: Der Backend-Sync (inklusive
`rsync-backend-exclude.txt`) muss erfolgreich abgeschlossen sein, bevor der
Erfolg ausgegeben wird. Ein fehlgeschlagener `rsync`-Aufruf beendet den
Vorgang mit einem Fehlerstatus. Das Frontend wird seit #501 nicht mehr
gesynct – es kommt als Image aus der CI (siehe `deployment/README.md`).
Der Transport ist `rsync` über `ssh root@reisinger.pictures` (seit 2026-09-26;
zuvor `rclone` über ein SFTP-Remote). `./sync.sh --dry-run` zeigt den
Änderungsumfang ohne Schreibzugriff. Nach einem Backend-Deploy ist zusätzlich
`docker restart portal_backend` nötig (OPcache, siehe
`features/infrastructure/01-deployment.md` §11).
Der Sync ersetzt weder Migration noch Seed und ist kein Ersatz für den
fail-closed Deployment-Start.

### macOS: exiftool & ImageMagick für PHP

Das Backend ruft per Symfony `Process` zwei externe CLI-Tools auf: **`exiftool`** (EXIF-Metadaten, MIME-Validierung) und **ImageMagick (`magick`/`convert`)**. Beide müssen im `PATH` des Webserver-Prozesses liegen — aber sie werden an **verschiedenen** Stellen gebraucht, und diese Datei hat das früher falsch zusammengezogen.

**Die Skalierung der Thumbnails läuft nicht über ImageMagick.** Thumbnails erzeugt `ImageProcessor::generateThumbnail()` über die PHP-Erweiterung **GD** (`backend/app/Services/ImageProcessor.php:147`). ImageMagick benutzt **ausschließlich** das Artisan-Kommando `app:downscale-editorial`, das redaktionelle Master-Dateien auf 2560px verkleinert. Dass `ImageController` mit der Thumbnail-Erzeugung nichts zu tun hat, ist keine Vermutung, sondern nachprüfbar: `grep -n "ImageProcessor" backend/app/Http/Controllers/ImageController.php` liefert **keine** Zeile.

`grep -rn "new Process(\[" backend/app` trennt die Werkzeuge, und die Datei trennt gleichzeitig, **wo** sie laufen — nur zwei der sechs Aufrufe liegen auf dem Ingest-Pfad:

| `Process`-Aufruf | Werkzeug | Wo | Upload-relevant? |
|---|---|---|---|
| `ImageController.php:52` | `exiftool -MIMEType` | Ingest, MIME-Gate | **ja** |
| `PhotoProcessingService.php:80` | `exiftool -json` | Ingest, Metadaten — `processImage()`, aufgerufen von `ImageController.php:73` und `FtpController.php:262` | **ja** |
| `ImageProcessor.php:298` | `exiftool -all= -Orientation=1` (Metadaten-Strip; früher `-TagsFromFile -All:All`, das EXIF/GPS in abgeleitete JPEGs kopierte) | `scaleImage()` → `PhotoDownloadController.php:346,623,1020` | nein — Download/Auslieferung |
| `ImageProcessor.php:444` | `exiftool -all= -Orientation=1` (Metadaten-Strip, s. o.) | `applyCenteredWatermark()` → `PhotoDownloadController.php:723`, `FileDeliveryController.php:332` | nein — Auslieferung |
| `DownscaleEditorialMasterFiles.php:34`, `:39` | `magick`, sonst `convert` | Kommando `app:downscale-editorial` | nein |

**Problem auf macOS:** Wenn PHP als GUI-Daemon via `launchd` betriebt wird (z. B. Herd), erben GUI-Prozesse beim Systemstart nur `/usr/local/bin` und die Systempfade aus `/etc/paths` — **nicht** die Shell-Config (`~/.zshrc`). Homebrew installiert die Tools unter `/opt/homebrew/bin` (Apple Silicon) bzw. `/usr/local/bin` (Intel). Auf Intel-Macs sind die Tools somit automatisch erreichbar, auf Apple Silicon jedoch **nicht**.

**Lösung (einmalig, Apple Silicon):** Lege Symlinks im systemweiten `PATH` an, den auch `launchd`/PHP-FPM lesen:

```bash
sudo ln -s /opt/homebrew/bin/exiftool /usr/local/bin/exiftool
sudo ln -s /opt/homebrew/bin/magick /usr/local/bin/magick
sudo ln -s /opt/homebrew/bin/convert /usr/local/bin/convert
```

**Die drei Symlinks sind nicht gleichwertig — nur der erste behebt Upload-Fehler:**

- **`exiftool` ist der Upload-Fix.** Ohne ihn schlagen Bild-Uploads mit `422 "Die hochgeladene Datei ist kein gültiges oder lesbares Bild."` fehl: der serverseitige MIME-Check läuft ins Leere (`ImageController.php:55` → `if (! $process->isSuccessful() || ! str_contains($process->getOutput(), 'image/')) {`, Fehlerantwort `:56`).
- **`magick`/`convert` sind es nicht.** Sie werden nur von `php artisan app:downscale-editorial` gebraucht — und das läuft **täglich um 04:00** (`backend/routes/console.php:22` → `Schedule::command('app:downscale-editorial')->dailyAt('04:00')->withoutOverlapping()->onOneServer();`). Fehlen die Binaries, schlägt dieses Kommando still fehl und protokolliert `Log::error("Downscale failed for photo …")` (`DownscaleEditorialMasterFiles.php:52`); der Upload-Pfad bemerkt es nicht, weil er GD benutzt. Die Symlinks bleiben also nötig — aber aus **diesem** Grund, nicht wegen der Uploads.

Danach den PHP-Prozess neu starten, damit er die Tools findet.

### Login-Daten (Lokal)
- **Dashboard:** Der Web-Login läuft ausschließlich über SSO. `ADMIN_EMAIL` aus
  `backend/.env` benennt nur den Bootstrap-Admin, den Seeder und `admin:update`
  anlegen; `admin@example.com` steht nur als Beispiel im Template bzw. in
  expliziten E2E-Fixtures. Es gibt kein Admin-Passwort und keinen Passwort-Login.
- **Datenbank:** PostgreSQL 16 aus `docker-compose.local.yml` (Container `portal_local_db`, `127.0.0.1:5432`, Datenbank `portal_db`, Zugang wie in `backend/.env.example`); Einrichtung via `php artisan migrate:fresh --seed`. Lokal läuft damit dieselbe Engine wie in Produktion (D-64); eine SQLite-Datei ist als lokale Dev-Datenbank zulässig, aber nicht der abgebildete Stand. Produktion läuft seit dem Cutover auf PostgreSQL; der alte MariaDB-Container und das `db_data`-Volume wurden am 2026-11-23 nach Messung des Host-Gates entfernt (siehe D-64).

### Mollie-Webhooks (Lokal Testen)
Neue Online-Zahlungen laufen über Mollies gehostete Checkout-Seite: das Portal
legt die Zahlung an, gibt die `checkout_url` zurück und der Browser wechselt
dorthin. Der Webhook bleibt trotzdem **Pflicht in jeder Umgebung** und muss eine
öffentliche HTTPS-URL sein:

- `MOLLIE_WEBHOOK_URL` in `backend/.env` auf eine öffentliche HTTPS-URL setzen,
  die auf den lokalen Backend-Port zeigt (z. B. ein Tunnel auf
  `http://127.0.0.1:8000`).
- `localhost` und reines `http://` werden abgelehnt: Mollie prüft die
  Erreichbarkeit beim Anlegen der Zahlung und antwortet mit HTTP 422; ohne
  gültige URL antwortet der Checkout mit **503** und legt keine Bestellung an.
- Ohne Tunnel werden die drei providerabhängigen E2E-Specs
  (`card-testing-quota-denied`, `quote-checkout`, `turnstile-checkout`)
  namentlich übersprungen. `card-testing-idempotency` ist davon unabhängig: die
  Spec prüft die Portal-Identität (Konflikt und Resume) und stubbt die Seite des
  Anbieters.

Variablen, Cutover und Betrieb: `deployment/README.md`, Abschnitt „Mollie (Live)",
und `features/infrastructure/30-mollie-payments.md#cutover-and-operations`.

Einen Stripe-Webhook gibt es nicht mehr: Route, Controller und Secret-Resolver
wurden mit dem Stripe-Ausbau entfernt, Altbestellungen werden also nicht mehr
über einen Webhook fortgeschrieben. Auch das Stripe-CLI ist global entfernt —
das ist kein Workflow mehr, weder lokal noch im Betrieb.

## Lokale E2E-Tests isoliert ausführen (eigene Backend-Instanz + eigene PostgreSQL-DB)

Für die Playwright-E2E-Suite gibt es lokal einen **isolierten E2E-Backend**
mit eigener PostgreSQL-DB (Container `portal_db_test`, Datenbank
`portal_test_db`, Port **5433**) auf Port **8001**. So bleiben die Daten der
Dev-Instanz (`portal.test` / Datenbank `portal_db`) unberührt:

1. **Backend starten:** Run-Config `🐘 [Run] Start E2E Backend (isoliert)` (oder `bash scripts/e2e-up.sh`) — startet die Test-Docker-Services aus `docker-compose.test.yml` (PostgreSQL 5433, Meili 7701, SFTPGo-Admin-API), generiert `backend/.env.e2e` aus deinem `.env`, migriert + seedet die E2E-DB, lädt die deterministischen Location-Fixtures in den Test-Suchindex und served auf `http://127.0.0.1:8001`.
2. **Frontend mit Proxy:** Run-Config `⚡ [Run] Frontend: Start Frontend (E2E Proxy)` (oder `VITE_API_PROXY=http://127.0.0.1:8001 pnpm dev`).
3. **Tests:** Run-Config `🧪 [Test] Frontend: Playwright (E2E isoliert)` (oder `pnpm test:e2e`).

*Hinweis: Die Dev-Instanz (`portal.test`) bleibt davon völlig unberührt — die E2E-Daten liegen ausschließlich in der E2E-PostgreSQL-DB und dem Test-Search-Container. Mails nutzen das native Homebrew-Mailpit (Ports 1025/8025) — kein Docker-Mailpit-Container.*

E2E-DB und Port 8001 sind pro Benutzer geteilt (jeder Worktree erreicht dieselben Container). Solange ein Lauf die DB hält, bricht ein zweiter Start mit einer Meldung ab, die die PID des Halters nennt (`E2E_LOCK_WAIT_SECONDS=<Sekunden>` wartet stattdessen) — er setzt die DB nicht mitten im laufenden Lauf zurück.

### Mailpit (lokal & Tests)
Das native **Homebrew-Mailpit** (`brew install mailpit`, Service via
`brew services start mailpit`) läuft lokal auf Port **1025** (SMTP) und **8025**
(HTTP-API/UI unter `http://localhost:8025`) und wird für lokale PHPUnit-/E2E-
Läufe genutzt. Die lokalen Compose-Dateien starten **keinen** Mailpit-
Container; der CI-Workflow bringt seinen Mailpit-Service separat als Job-
Service mit.
