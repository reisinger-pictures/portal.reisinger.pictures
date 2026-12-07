# AGENTS.md — Deployment

Modulregeln für das Prod-Deploy auf `reisinger.pictures`. Die repository-weiten Regeln in der Wurzel und `backend/AGENTS.md` gelten zusätzlich.

## Abhängigkeiten gehören zu JEDEM Deploy

`sync.sh` überträgt kein `vendor/`, und ein Restart installiert keine Pakete. Bei jedem Deploy — auch ohne `composer.lock`-Änderung und bei reinem Frontend-Deploy — gilt verbindlich und in dieser Reihenfolge:

```bash
./sync.sh
ssh root@reisinger.pictures 'cd /opt/stacks/portal-reisinger-pictures && \
  docker compose -f compose.yaml run --rm composer_init'
ssh root@reisinger.pictures 'docker compose -f /opt/stacks/portal-reisinger-pictures/compose.yaml restart backend'
```

- `composer_init` läuft als `1002:82`, installiert aus dem Lockfile und ist wiederholbar (`Nothing to install, update or remove`). Nie `composer update` und nie ein manuelles `composer require` auf dem Host.
- Dieselbe Reihenfolge gilt nach einem Recreate oder wenn der Website-Baum auf dem Host ersetzt wurde.

## Nachweis vor dem Abschluss

- `docker exec portal_backend php -r 'require "vendor/autoload.php"; echo Composer\InstalledVersions::getPrettyVersion("<paket>"), PHP_EOL;'` nennt für die vom Deploy betroffenen Pakete die aus `composer.lock` erwartete Version.
- `curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up` liefert `200`.
- Bei Änderungen an Signatur- oder Upload-Pfaden: eine real signierte PDF im Container mit exakt derselben Prüfung wie `EaPdfSignatureService::verifyStandalone()` validieren, nicht nur lokal.
- `sync.sh` allein ist kein Deploy-Nachweis; es überträgt nur Dateien.
