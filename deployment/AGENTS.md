# AGENTS.md — Deployment
Modulregeln für das Prod-Deploy auf `reisinger.pictures`; Wurzel-`AGENTS.md`, `backend/AGENTS.md` und [`../docs/agents/deployment.md`](../docs/agents/deployment.md) gelten zusätzlich. Vor jedem Deploy/`sync.sh` (vom Repo-Root; Compose-Quelle `deployment/docker-compose.yml`) zusätzlich [`README.md`](README.md) (einzige Prod-Deploy-Anleitung) + [`../features/infrastructure/01-deployment.md`](../features/infrastructure/01-deployment.md) lesen.

## Abhängigkeiten gehören zu JEDEM Deploy
`sync.sh` überträgt kein `vendor/`, ein Restart installiert keine Pakete. Bei jedem Backend-Deploy — auch ohne `composer.lock`-Änderung — verbindlich in dieser Reihenfolge:
```bash
./sync.sh
ssh root@reisinger.pictures 'cd /opt/stacks/portal-reisinger-pictures && docker compose -f compose.yaml run --rm composer_init'
ssh root@reisinger.pictures 'docker compose -f /opt/stacks/portal-reisinger-pictures/compose.yaml restart backend'
```
* `composer_init` läuft als `1002:82`, aus dem Lockfile, wiederholbar (`Nothing to install, update or remove`). Nie `composer update`, nie manuelles `composer require` auf dem Host. Gleiche Reihenfolge nach Recreate/Host-Baum-Ersatz.

## Frontend: compose-only, kein Datei-Sync
Das Frontend ist seit #501 ein Image (`portal-frontend`), kein rsync-Ziel:
* Bau/Veröffentlichung: `.github/workflows/frontend-image.yml` auf `main` (`:latest` + `:<git-sha>`).
* Ausrollen: `./deployment/deploy.sh` (Compose-Deck inkl. `frontend`, zieht `:latest` per `pull_policy: always`). Kein `sync.sh`, kein Build auf dem Host, kein Container-Restart für statische Inhalte.
* Rollback: `portal-frontend:<git-sha>` in `deployment/docker-compose.yml` pinnen und erneut deployen.

## Nachweis vor dem Abschluss
* `docker exec portal_backend php -r 'require "vendor/autoload.php"; echo Composer\InstalledVersions::getPrettyVersion("<paket>"), PHP_EOL;'` nennt für betroffene Pakete die `composer.lock`-Version.
* `curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up` → `200`.
* Bei Signatur-/Upload-Änderungen: real signierte PDF im Container exakt wie `EaPdfSignatureService::verifyStandalone()` prüfen, nicht nur lokal.
* `sync.sh` allein ist kein Deploy-Nachweis; es überträgt nur Dateien.
