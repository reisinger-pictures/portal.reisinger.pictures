# AGENTS.md — Deployment
Modulregeln für das Prod-Deploy auf `reisinger.pictures`; Wurzel-`AGENTS.md`, `backend/AGENTS.md` und [`../docs/agents/deployment.md`](../docs/agents/deployment.md) gelten zusätzlich. Vor jedem Deploy zusätzlich [`README.md`](README.md) (einzige Prod-Deploy-Anleitung) + [`../features/infrastructure/01-deployment.md`](../features/infrastructure/01-deployment.md) lesen.

## Produktion ist image-only
`deploy/compose.yaml` ist die einzige Compose-Quelle. Jeder Dienst läuft ein veröffentlichtes Image; nichts wird auf dem Host gebaut oder als Dateibaum kopiert.
* **Bau:** `.github/workflows/images.yml` (Push auf `main` unter den Image-Pfaden oder manuell) baut `portal-backend`, `portal-frontend` und `portal-ftp-events` gemeinsam als **unveränderliche** `:<git-sha>`-Tags. Es wird bewusst kein `:latest` veröffentlicht, damit Watchtower das Portal nicht außerhalb des Deploy-Agenten bewegen kann; alle drei Images werden immer zusammen gebaut, damit jeder Deploy-Tag für jeden Dienst existiert. Provenance und SBOM hängen an jedem Artefakt.
* **Ausrollen:** `.github/workflows/deploy.yml` (`workflow_dispatch`, Pflicht-Input `image_tag`, Environment `production`) ruft den Deploy-Agenten per GitHub-Actions-OIDC (Audience `deploy-vps`, kein SSH-Key) auf: POST `$DEPLOY_URL/v1/deploy` mit `{stack, image_tag}`. Der Agent schreibt `deploy/compose.yaml` nach `/opt/stacks/reisinger-pictures_portal-reisinger-pictures/compose.yaml` und führt dort `docker compose -p reisinger-pictures_portal-reisinger-pictures -f compose.yaml pull` + `up -d --wait` mit `DEPLOY_IMAGE_TAG` aus dem Request aus. Der Stack-Name ist `<owner>_<repo>` mit zu Bindestrichen normalisierten Punkten (Compose-Projektnamen dürfen keine Punkte enthalten).
* **Host-`.env`:** bleibt unter `/opt/stacks/reisinger-pictures_portal-reisinger-pictures/.env` liegen (`root:root`, `0600`). Sie wird nie aus dem Repo erzeugt oder überschrieben und gehört ins geschützte Backup.
* **Backend-Image:** `deployment/Dockerfile.backend` backt den Backend-Code des Commits und das gelockte Produktions-`vendor/` in `portal-base:8.5`. Der Container mountet nur veränderliche Daten (`storage`, `bootstrap/cache`, Fotos, FTP-Inbox), läuft weiter als `1002:82`, und sein Start führt Migrationen / `app:seed-if-fresh` / `admin:update` fail-closed aus.
* **ftp-events:** `deployment/Dockerfile.ftp-events` backt die `Caddyfile.ftp-events` in ein Caddy-Image (`USER 1002:82`, kein Host-Mount).
* **Rollback:** vorherigen `image_tag` über `deploy.yml` erneut ausrollen; in der Compose wird nichts gepinnt. Auf dem Host: `DEPLOY_IMAGE_TAG=<sha> docker compose -p reisinger-pictures_portal-reisinger-pictures -f compose.yaml up -d --wait`.
* **Einmalige Stack-Migration** (alter Pfad und Volume-Namespace → neuer Projektname): Ablauf in [`README.md`](README.md); ohne sie sieht es wie Datenverlust aus.
* **Edge:** TLS, CSP/X-Frame-Options/HSTS/Referrer-Policy und Routing (`/api*` + `/up` → `portal_backend:9000`, sonst `portal_frontend:8080`) bleiben im externen `caddyfile`-Repo und sind Host-Arbeit, nicht Teil dieses Rollouts.

## Nachweis vor dem Abschluss
* `curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up` → `200`.
* `docker inspect --format '{{.Config.Image}} {{.State.Health.Status}}' portal_backend` nennt den ausgerollten `:<git-sha>`-Tag und `healthy`.
* `docker exec portal_backend php -r 'require "vendor/autoload.php"; echo Composer\InstalledVersions::getPrettyVersion("<paket>"), PHP_EOL;'` nennt für betroffene Pakete die `composer.lock`-Version (das `vendor/` kommt aus dem Image).
* Bei Signatur-/Upload-Änderungen: real signierte PDF im Container exakt wie `EaPdfSignatureService::verifyStandalone()` prüfen, nicht nur lokal.
* Ein grüner `images.yml`-Lauf allein ist kein Deploy-Nachweis; erst der grüne `deploy.yml`-Lauf plus Health-/Request-Prüfung belegt die neue Version.
