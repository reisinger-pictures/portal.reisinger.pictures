# AGENTS.md — Deployment

Modulregeln für das Prod-Deploy auf `reisinger.pictures`. Die repository-weiten
Regeln in der Wurzel und `backend/AGENTS.md` gelten zusätzlich.

## Abhängigkeiten gehören zu JEDEM Deploy

`sync.sh` überträgt kein `vendor/`, und ein `restart` von `portal_backend`
installiert keine Pakete. Ein Sync mit neuem Code kann therefore gegen einen
veralteten Website-Baum laufen, selbst wenn `composer.lock` in diesem Deploy
unverändert ist — der Drift kann aus einem früheren Deploy stammen. Ein
fehlendes Paket wird im Anwendungscode oft abgefangen und erscheint dann als
fachlicher Fehler statt als Startfehler.

**Pflicht, bedingungslos und idempotent — bei jedem Deploy, auch ohne
`composer.lock`-Änderung und auch bei einem reinen Frontend-Deploy:**

```bash
./sync.sh
ssh root@reisinger.pictures 'cd /opt/stacks/portal-reisinger-pictures && \
  docker compose -f compose.yaml run --rm composer_init'
ssh root@reisinger.pictures 'docker compose -f /opt/stacks/portal-reisinger-pictures/compose.yaml restart backend'
```

Reihenfolge ist verbindlich: `sync.sh` bringt die aktuelle `composer.lock` auf
den Host, `composer_init` installiert genau diesen Stand in den gemounteten
Website-Baum, danach erst startet der Backend-Prozess mit dem neuen Code.
`composer_init` läuft als `1002:82` und installiert aus dem Lockfile; nie
`composer update`, nie ein manuelles `composer require` auf dem Host.

Selbe Reihenfolge gilt nach einem Recreate oder wenn der Website-Baum auf dem
Host ersetzt wurde. Die Installation ist wiederholbar: ohne Änderung meldet sie
`Nothing to install, update or remove`. Abweichungen davon sind ein Deploy-
Fehler, kein hinnehmbarer Zustand.

## Nachweis vor dem Abschluss

- `docker exec portal_backend php -r 'require "vendor/autoload.php"; echo Composer\InstalledVersions::getPrettyVersion("<paket>"), PHP_EOL;'` muss für die vom Deploy betroffenen Pakete die aus `composer.lock` erwartete Version nennen.
- `curl -sS -o /dev/null -w '%{http_code}\n' https://portal.reisinger.pictures/up` muss `200` liefern.
- Bei Änderungen an Signatur- oder Upload-Pfaden: eine real signierte PDF mit exakt derselben Prüfung wie `EaPdfSignatureService::verifyStandalone()` im Container validieren, nicht nur lokal.
- `sync.sh` allein ist kein Deploy-Nachweis; er überträgt nur Dateien.
