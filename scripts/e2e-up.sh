#!/usr/bin/env bash
# ==========================================================================
# e2e-up.sh — Isolierter lokaler E2E-Backend (eigene PostgreSQL-DB + Port 8001)
# --------------------------------------------------------------------------
# Startet einen SEPARATEN Backend-Prozess für lokale Playwright-E2E-Tests,
# damit die lokale Dev-Instanz (portal.test)
# von E2E-Tests unberührt bleibt.
#
# Ablauf (idempotent):
#   0. PHP-Version gegen backend/composer.json prüfen (scripts/check-php-version.sh)
#   0b. Reset-Sperre erwerben (scripts/e2e-lock.sh) — hält bis zum Prozessende
#   1. Test-Services starten  (docker-compose.test.yml: PostgreSQL 5433, Meili 7701 + SFTPGo Admin-API 18081)
#   2. backend/.env.e2e generieren (aus backend/.env, Secrets werden übernommen)
#   3. Eigene PostgreSQL-DB migrieren + seeden (env=e2e)
#   4. Deterministische E2E-Location-Fixtures laden + Scout-Index aktualisieren
#   5. php artisan serve auf http://127.0.0.1:8001 (env=e2e, --no-reload)
#
# Schritt 3 zerstört fremden Zustand (`migrate:fresh`), und Port 8001 wie DB
# `portal_test_db` sind pro Maschine geteilt — auch zwischen Worktrees. Schritt
# 0b ist deshalb Pflicht, nicht Komfort: ein zweiter Starter bricht ab, statt
# die DB mitten im Lauf des ersten zurückzusetzen.
#
# Mail: natives Homebrew-Mailpit (127.0.0.1:1025 SMTP / 8025 API), KEIN Container.
#
# Frontend (separat, Proxy auf den E2E-Backend):
#   VITE_API_PROXY=http://127.0.0.1:8001 VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA pnpm dev
#
# E2E-Tests (Mailpit-API auf nativer Instanz 8025 — Default des MailpitHelper):
#   pnpm test:e2e
# ==========================================================================
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND="$ROOT/backend"
E2E_ENV="$BACKEND/.env.e2e"
PORT="${E2E_PORT:-8001}"
readonly E2E_DB_CONNECTION=pgsql
# Overridable for hosts where the test services run in a container network
# (this Linux host uses Docker-in-Docker, so published ports live on `dind`).
readonly E2E_DB_HOST="${E2E_DB_HOST:-127.0.0.1}"
# Likewise overridable: a host whose test PostgreSQL publishes a different
# host port (this Linux/DinD host runs it on 5432) must not be forced onto 5433.
readonly E2E_DB_PORT="${E2E_DB_PORT:-5433}"
readonly E2E_DB_DATABASE="${E2E_DB_DATABASE:-portal_test_db}"
readonly E2E_DB_USERNAME=portal_user
readonly E2E_DB_PASSWORD=admin
readonly E2E_POSTGRES_READY_TIMEOUT_SECONDS="${E2E_POSTGRES_READY_TIMEOUT_SECONDS:-60}"
export DB_CONNECTION="$E2E_DB_CONNECTION"
export DB_HOST="$E2E_DB_HOST"
export DB_PORT="$E2E_DB_PORT"
export DB_DATABASE="$E2E_DB_DATABASE"
export DB_USERNAME="$E2E_DB_USERNAME"
export DB_PASSWORD="$E2E_DB_PASSWORD"
readonly E2E_CHECKOUT_NEW_ACCOUNT_HOURS=0
readonly E2E_CHECKOUT_LIMIT=1000
readonly E2E_TURNSTILE_SITE_KEY="1x00000000000000000000AA"
readonly E2E_TURNSTILE_SECRET="1x0000000000000000000000000000000AA"
readonly E2E_TURNSTILE_USER_THRESHOLD=3
readonly E2E_TURNSTILE_IP_THRESHOLD=1000
readonly E2E_MEILISEARCH_HEALTH_URL="${E2E_MEILISEARCH_HEALTH_URL:-http://127.0.0.1:7701/health}"
readonly E2E_MEILISEARCH_READY_TIMEOUT_SECONDS="${E2E_MEILISEARCH_READY_TIMEOUT_SECONDS:-60}"
readonly E2E_MEILISEARCH_REQUEST_TIMEOUT_SECONDS="${E2E_MEILISEARCH_REQUEST_TIMEOUT_SECONDS:-2}"
readonly E2E_MEILISEARCH_READY_POLL_SECONDS="${E2E_MEILISEARCH_READY_POLL_SECONDS:-1}"
# SFTPGo Admin API for the camera-account provisioning path. The slug change is
# fail-closed, so a spec that renames an ftp_slug needs a reachable service; the
# admin endpoint alone is enough (the portal never speaks FTP itself). See
# docker-compose.test.yml for the container and the admin bootstrap.
readonly E2E_SFTPGO_BASE_URL="${E2E_SFTPGO_BASE_URL:-http://127.0.0.1:18081}"
readonly E2E_SFTPGO_HEALTH_URL="${E2E_SFTPGO_HEALTH_URL:-${E2E_SFTPGO_BASE_URL}/healthz}"
readonly E2E_SFTPGO_ADMIN_USERNAME="${E2E_SFTPGO_ADMIN_USERNAME:-e2e}"
readonly E2E_SFTPGO_ADMIN_PASSWORD="${E2E_SFTPGO_ADMIN_PASSWORD:-e2e-sftpgo-admin-2026}"
# Das Secret der FTP-Ereigniskette (D-36) im Test-Stack. Ein Dummy: es muss nur
# mit dem in der Ereignisaktion uebereinstimmen, die `ftp:provision-events` im
# laufenden Test-SFTPGo anlegt.
readonly E2E_FTP_EVENT_SECRET="${E2E_FTP_EVENT_SECRET:-e2e-local-dummy-event-secret-2026}"
readonly E2E_SFTPGO_READY_TIMEOUT_SECONDS="${E2E_SFTPGO_READY_TIMEOUT_SECONDS:-60}"

# Reset-Sperre (Schritt 0b). Der Pfad leitet sich aus DB-Port und DB-Name ab und
# liegt im Temp-Verzeichnis des Benutzers, NICHT im Repo: die geteilte Ressource
# ist die DB auf 5433, nicht der Checkout — ein Lock im Repo würde einen zweiten
# Worktree desselben Benutzers nicht sehen. (macOS-TMPDIR ist pro Benutzer; ein
# zweiter Benutzer auf derselben Maschine ist kein unterstützter Aufbau — die
# Test-Container laufen als der aufrufende Benutzer auf denselben Ports.)
E2E_LOCK_ROOT="${E2E_LOCK_ROOT:-${TMPDIR:-/tmp}}"
E2E_LOCK_ROOT="${E2E_LOCK_ROOT%/}"
readonly E2E_LOCK_FILE="${E2E_LOCK_FILE:-${E2E_LOCK_ROOT}/portal-e2e-${E2E_DB_PORT}-${E2E_DB_DATABASE}.lock}"
# 0 = sofort mit klarer Meldung abbrechen. >0 lässt bis zu N Sekunden warten (der
# Halter hält die Sperre aber typischerweise über den ganzen Serve-Lauf, ein
# Warten hilft also nur bei sehr kurzen Restläufen).
readonly E2E_LOCK_WAIT_SECONDS="${E2E_LOCK_WAIT_SECONDS:-0}"

log()  { printf '[e2e-up] %s\n' "$*"; }
fail() { printf '[e2e-up] FEHLER: %s\n' "$*" >&2; exit 1; }

# --- 0. PHP-Version prüfen ----------------------------------------------------
# Vor allem anderen, weil der Fehler sonst an einer Stelle auftaucht, an der
# niemand nach PHP sucht: composer bricht in vendor/composer/autoload_real.php
# ab, sobald eine Zeile `php artisan` läuft. Gemessen am 2026-09-28 starte
# dieses Skript mit zu alter PHP nicht — es stirbt erst in Schritt 3, und der
# Playwright-Lauf meldet daraufhin_connection_refused für Specs, die völlig
# in Ordnung sind. Siehe scripts/check-php-version.sh.
"$ROOT/scripts/check-php-version.sh" || fail "PHP-Voraussetzung nicht erfuellt (siehe Meldung oben)."

# --- 0b. Reset-Sperre über den gesamten Lauf --------------------------------
# Die eine Stelle, die fremden Zustand zerstört, ist der Reset in Schritt 3
# (`migrate:fresh --seed`). Port und DB sind pro Maschine geteilt, also auch
# zwischen Worktrees: ohne Sperre setzt ein zweiter Starter die E2E-DB mitten im
# Lauf des ersten zurück, und der erste scheitert danach an Sessions, Datensätzen
# und Suchindex, die es nicht mehr gibt.
#
# Die Sperre wird hier erworben und erst freigegeben, wenn dieser Prozess endet:
# `exec php artisan serve` am Skriptende behält die PID, also deckt sie Services,
# Reset, Fixtures/Scout und den gesamten Serve-Lauf ab — nicht nur den einen
# Artisan-Befehl. Permanenter Halter ist damit der Backend-Prozess, den
# Playwright startet und beendet. Mechanik, PID-Probe und Exit-Codes stehen in
# scripts/e2e-lock.sh; ohne `--wait` bricht der zweite Starter sofort ab.
log "Prüfe die E2E-Reset-Sperre (${E2E_LOCK_FILE}) ..."
if ! bash "$ROOT/scripts/e2e-lock.sh" acquire --pid "$$" --lock "$E2E_LOCK_FILE" --wait "$E2E_LOCK_WAIT_SECONDS"; then
    fail "E2E-Reset-Sperre nicht erhalten — ein anderer Lauf hält die E2E-DB ${E2E_DB_DATABASE} (Details oben)."
fi
# Greift nur für Abbrüche VOR dem abschließenden `exec` (Fehler in Schritt 1-5).
# Danach hält die PID des Servers die Sperre; ein beendeter Server wird beim
# nächsten Start über die tote PID als verwaist erkannt und übernommen.
trap 'bash "$ROOT/scripts/e2e-lock.sh" release --pid "$$" --lock "$E2E_LOCK_FILE" || true' EXIT

# --- 1. Test-Services (PostgreSQL 5433 + Meili 7701) ------------------------
# Projektname bewusst NICHT gesetzt: docker-compose.test.yml definiert fixe
# container_name (portal_db_test, portal_search_test) — ein einziger Compose-Projektname
# (Default) verhindert Container-Name-Conflicts zwischen "Start Docker (Test)"
# und diesem Skript.
# E2E_SKIP_DOCKER_SERVICES=1 überspringt ausschließlich den Compose-Start aus
# Schritt 1. Die Readiness-Checks laufen in beiden Fällen gegen PostgreSQL auf
# 5433 und Meilisearch auf 7701; nativ gestartete Dienste sind ein gültiger
# Ersatz. Default "0" = bisheriges Verhalten (Docker).
readonly E2E_SKIP_DOCKER_SERVICES="${E2E_SKIP_DOCKER_SERVICES:-0}"

if [ "$E2E_SKIP_DOCKER_SERVICES" = "1" ]; then
    log "E2E_SKIP_DOCKER_SERVICES=1: ueberspringe docker compose (erwartet nativ laufendes PostgreSQL auf ${E2E_DB_HOST}:${E2E_DB_PORT} und Meilisearch auf ${E2E_MEILISEARCH_HEALTH_URL}) ..."
else
    log "Starte Test-Services (docker-compose.test.yml) ..."
    docker compose -f "$ROOT/docker-compose.test.yml" up -d
fi

log "Warte auf PostgreSQL (bounded readiness check) ..."
postgres_ready=0
for _ in $(seq 1 "$E2E_POSTGRES_READY_TIMEOUT_SECONDS"); do
    if php -r '
        $dsn = "pgsql:host=".getenv("DB_HOST").";port=".getenv("DB_PORT").";dbname=".getenv("DB_DATABASE");
        try {
            new PDO($dsn, getenv("DB_USERNAME"), getenv("DB_PASSWORD"));
            exit(0);
        } catch (Throwable $e) {
            exit(1);
        }
    ' >/dev/null 2>&1; then
        postgres_ready=1
        break
    fi
    sleep 1
done
if [ "$postgres_ready" != "1" ]; then
    log "PostgreSQL readiness diagnostics:"
    if [ "$E2E_SKIP_DOCKER_SERVICES" != "1" ]; then
        docker compose -f "$ROOT/docker-compose.test.yml" ps postgres || true
        docker compose -f "$ROOT/docker-compose.test.yml" logs --no-color --tail 50 postgres || true
    fi
    fail "PostgreSQL did not become ready on ${E2E_DB_HOST}:${E2E_DB_PORT} within ${E2E_POSTGRES_READY_TIMEOUT_SECONDS}s; aborting E2E setup."
fi

log "Warte auf Meilisearch (bounded readiness check) ..."
if ! MEILISEARCH_HEALTH_URL="$E2E_MEILISEARCH_HEALTH_URL" \
    MEILISEARCH_READY_TIMEOUT_SECONDS="$E2E_MEILISEARCH_READY_TIMEOUT_SECONDS" \
    MEILISEARCH_REQUEST_TIMEOUT_SECONDS="$E2E_MEILISEARCH_REQUEST_TIMEOUT_SECONDS" \
    MEILISEARCH_READY_POLL_SECONDS="$E2E_MEILISEARCH_READY_POLL_SECONDS" \
    bash "$ROOT/scripts/wait-for-meilisearch.sh"; then
    log "Meilisearch readiness diagnostics:"
    if [ "$E2E_SKIP_DOCKER_SERVICES" != "1" ]; then
        docker compose -f "$ROOT/docker-compose.test.yml" ps search || true
        docker compose -f "$ROOT/docker-compose.test.yml" logs --no-color --tail 50 search || true
    fi
    fail "Meilisearch did not become ready within ${E2E_MEILISEARCH_READY_TIMEOUT_SECONDS}s; aborting E2E setup."
fi

# SFTPGo readiness is part of the E2E contract, not an optional extra: the
# profile slug-change specs exercise real provisioning, and a service that is
# merely "starting" would make those specs fail with a misleading toast. The
# check is bounded and bounded-fails, same as the Meilisearch check.
log "Warte auf SFTPGo Admin-API (bounded readiness check) ..."
sftpgo_ready=0
for _ in $(seq 1 "$E2E_SFTPGO_READY_TIMEOUT_SECONDS"); do
    if curl -sf -o /dev/null "$E2E_SFTPGO_HEALTH_URL"; then
        sftpgo_ready=1
        break
    fi
    sleep 1
done
if [ "$sftpgo_ready" != "1" ]; then
    log "SFTPGo readiness diagnostics:"
    docker compose -f "$ROOT/docker-compose.test.yml" ps sftpgo || true
    docker compose -f "$ROOT/docker-compose.test.yml" logs --no-color --tail 50 sftpgo || true
    fail "SFTPGo did not become ready within ${E2E_SFTPGO_READY_TIMEOUT_SECONDS}s; aborting E2E setup."
fi

# --- 2. .env.e2e aus .env ableiten (Safe-Patching mit Validierung) ---------
[ -f "$BACKEND/.env" ] || fail "backend/.env fehlt — bitte zuerst lokal einrichten (README Quickstart)."

log "Generiere $E2E_ENV aus backend/.env ..."
cp "$BACKEND/.env" "$E2E_ENV"

set_env() { # key value
    local key="$1" value="$2"
    if grep -qE "^${key}=" "$E2E_ENV"; then
        sed -i.bak -E "s|^${key}=.*|${key}=${value}|" "$E2E_ENV" && rm -f "$E2E_ENV.bak"
    else
        printf '%s=%s\n' "$key" "$value" >> "$E2E_ENV"
    fi
    grep -qE "^${key}=${value}$" "$E2E_ENV" || fail "Konnte ${key} nicht in ${E2E_ENV} setzen."
}

set_env APP_ENV "local"
set_env APP_URL "http://localhost:${PORT}"
# The screenshot/UI-review harness serves the SPA on 4322 by default; links in
# mails and confirmation URLs must point at the port actually in use.
set_env FRONTEND_URL "${E2E_FRONTEND_URL:-http://localhost:4321}"
set_env DB_CONNECTION "$E2E_DB_CONNECTION"
set_env DB_HOST "$E2E_DB_HOST"
set_env DB_PORT "$E2E_DB_PORT"
set_env DB_DATABASE "$E2E_DB_DATABASE"
set_env DB_USERNAME "$E2E_DB_USERNAME"
set_env DB_PASSWORD "$E2E_DB_PASSWORD"
set_env ADMIN_EMAIL "admin@example.com"
set_env ADMIN_PASSWORD "admin"
set_env MEILISEARCH_HOST "${E2E_MEILISEARCH_HOST:-http://127.0.0.1:7701}"
set_env MEILISEARCH_KEY "test_meili_secret"
set_env SCOUT_PREFIX "e2e_"
set_env MAIL_HOST "${E2E_MAIL_HOST:-127.0.0.1}"
# The database cache/session stores must use the isolated PostgreSQL database.
# A local `.env` may point them at sqlite (this host does), which the isolated
# run does not have; CI already runs them on the primary connection.
set_env DB_CACHE_CONNECTION "$E2E_DB_CONNECTION"
set_env DB_CACHE_LOCK_CONNECTION "$E2E_DB_CONNECTION"
set_env SESSION_CONNECTION "$E2E_DB_CONNECTION"
set_env QUEUE_CONNECTION "sync"
set_env MAIL_PORT "1025"
set_env MAIL_SCHEME "smtp"
set_env MAIL_REQUIRE_TLS "false"
set_env MAIL_FROM_ADDRESS "test@reisinger.pictures"
set_env AUTH_THROTTLE_LIMIT "1000"
set_env MODEL_REGISTRATION_THROTTLE_LIMIT "1000"

# Camera-account provisioning (SFTPGo Admin API). The profile slug-change specs
# exercise the real provisioning path instead of only its fail-closed refusal,
# so the isolated backend points at the test SFTPGo started above. Credentials
# name the admin that docker-compose.test.yml creates; no API key is used so the
# JWT fallback (config/services.php) is the exercised path.
set_env SFTPGO_BASE_URL "$E2E_SFTPGO_BASE_URL"
set_env SFTPGO_API_KEY ""
set_env SFTPGO_ADMIN_USERNAME "$E2E_SFTPGO_ADMIN_USERNAME"
set_env SFTPGO_ADMIN_PASSWORD "$E2E_SFTPGO_ADMIN_PASSWORD"
# `FtpCredentialService::homeDirectoryFor()` derives the camera home from the
# ftp_inbox disk root and refuses anything that is not absolute. The repository
# default (`FTP_STORAGE_PATH=ftp`) is relative, which would make provisioning
# fail after a successful SFTPGo call — a 500 that looks like a service problem.
set_env FTP_STORAGE_PATH "/tmp/portal-e2e-ftp"

# Kamera-Verbindungsdaten. Ohne Host und Ports ist
# `FtpConnectionDetails::isConfigured()` false, und das Inbox rendert statt der
# Tabelle den Hinweis „nicht verfügbar" — der Slug-Wechsel, den die Specs
# pruefen, waere dann unsichtbar. `.invalid` ist nach RFC 2606 reserviert, damit
# nichts aus einem vergessenen Stub heraus erreicht werden kann.
set_env FTP_PUBLIC_HOST "camera.e2e.invalid"
set_env SFTPGO_SFTP_PORT "2222"
set_env SFTPGO_FTPS_PORT "989"

# D-36: die Upload-Ereigniskette im laufenden Test-SFTPGo. Das Secret ist ein
# lokaler Dummy — der Endpunkt vergleicht es nur mit dem, das die Ereignisaktion
# traegt. Die Event-URL zeigt aus der Sicht des SFTPGo-Containers auf den Host:
# das Backend lauscht auf 127.0.0.1 und ist unter diesem Namen von aussen nicht
# erreichbar, `host.docker.internal` dagegen schon.
set_env FTP_EVENT_SECRET "$E2E_FTP_EVENT_SECRET"
set_env FTP_EVENT_URL "http://host.docker.internal:${PORT}/api/internal/ftp/upload-event"

# Checkout defense overrides for the isolated E2E backend. The account-age
# gate and dedicated checkout limiters stay test-only; the risk thresholds
# still allow the Turnstile checkout spec to exercise its third-attempt path.
set_env CHECKOUT_NEW_ACCOUNT_HOURS "$E2E_CHECKOUT_NEW_ACCOUNT_HOURS"
set_env CHECKOUT_THROTTLE_USER_PER_HOUR "$E2E_CHECKOUT_LIMIT"
set_env CHECKOUT_THROTTLE_IP_PER_HOUR "$E2E_CHECKOUT_LIMIT"
set_env CHECKOUT_THROTTLE_IP_PER_DAY "$E2E_CHECKOUT_LIMIT"
set_env TURNSTILE_SITE_KEY "$E2E_TURNSTILE_SITE_KEY"
set_env TURNSTILE_SECRET "$E2E_TURNSTILE_SECRET"
set_env TURNSTILE_ALLOWED_HOSTNAMES "localhost"
set_env TURNSTILE_USER_THRESHOLD_PER_HOUR "$E2E_TURNSTILE_USER_THRESHOLD"
set_env TURNSTILE_IP_THRESHOLD_PER_HOUR "$E2E_TURNSTILE_IP_THRESHOLD"
set_env TURNSTILE_ALLOW_DUMMY_TEST_KEYS "true"
set_env CI "true"

# --- 3. E2E-PostgreSQL-DB migrieren + seeden --------------------------------
# Läuft unter der Sperre aus Schritt 0b: solange ein anderer Lauf sie hält,
# kommt das Skript hier gar nicht erst an.
log "Migriere + seede E2E-PostgreSQL-DB ($E2E_DB_DATABASE, env=e2e) ..."
( cd "$BACKEND" && env APP_ENV=local CI=true php artisan migrate:fresh --seed --env=e2e )

# --- 4. Deterministische Location-Fixtures + Suchindex ----------------------
# Der Basiseeder bleibt offline. Nur die explizite E2E-DB erhält die kleine,
# versionierte Fixture; der Produktionsimport bleibt im woechentlichen Scheduler.
# Auch diese Schritte verändern den DB-Zustand und laufen deshalb unter
# derselben Sperre wie der Reset.
log "Lade E2E-Location-Fixtures und aktualisiere den Test-Suchindex ..."
(
  cd "$BACKEND"
  php artisan db:seed --class=E2ELocationSeeder --force --env=e2e
  php artisan scout:flush 'App\Models\Location' --env=e2e
  php artisan scout:sync-index-settings --env=e2e
  php artisan scout:import 'App\Models\Location' --env=e2e
)

# --- 4b. D-36: die Upload-Ereignisregel im laufenden Test-SFTPGo ------------
# Die Regel (Ereignisaktion + Ereignisregel) wird seit 2026-10-21 nicht mehr
# nur an der Quelle gelesen, sondern gegen ein laufendes SFTPGo geschrieben und
# von dort zurueckgelesen — die Payload-Form (Endpunkt, Secret-Header,
# JSON-Body, Timeout) ist damit am laufenden Dienst belegt, nicht nur im Code.
# Das Kommando ist idempotent: ein zweiter Lauf findet Aktion und Regel und
# schreibt sie mit demselben Inhalt zurueck.
log "Provisioniere die FTP-Ereignisregel im Test-SFTPGo ..."
( cd "$BACKEND" && php artisan ftp:provision-events --env=e2e )

# --- 5. Backend isoliert starten --------------------------------------------
log "Starte E2E-Backend auf http://127.0.0.1:${PORT} (STRG+C = Stopp)"
log "Frontend (separat):   VITE_API_PROXY=http://127.0.0.1:${PORT} VITE_TURNSTILE_SITE_KEY=${E2E_TURNSTILE_SITE_KEY} pnpm dev"
log "E2E-Tests:            pnpm test:e2e (Mailpit 8025 = Helper-Default)"
# `exec` ersetzt die Shell, die PID bleibt — und mit ihr die Sperre aus Schritt
# 0b. Sie endet erst, wenn dieser Serverprozess endet.
# Keep the isolated backend authoritative even if the invoking IDE exports
# production or CI values. The official dummy-key compatibility path is CI-only.
exec env \
    APP_ENV=local \
    CI=true \
    CHECKOUT_NEW_ACCOUNT_HOURS="$E2E_CHECKOUT_NEW_ACCOUNT_HOURS" \
    CHECKOUT_THROTTLE_USER_PER_HOUR="$E2E_CHECKOUT_LIMIT" \
    CHECKOUT_THROTTLE_IP_PER_HOUR="$E2E_CHECKOUT_LIMIT" \
    CHECKOUT_THROTTLE_IP_PER_DAY="$E2E_CHECKOUT_LIMIT" \
    TURNSTILE_SITE_KEY="$E2E_TURNSTILE_SITE_KEY" \
    TURNSTILE_SECRET="$E2E_TURNSTILE_SECRET" \
    TURNSTILE_ALLOWED_HOSTNAMES="localhost" \
    TURNSTILE_USER_THRESHOLD_PER_HOUR="$E2E_TURNSTILE_USER_THRESHOLD" \
    TURNSTILE_IP_THRESHOLD_PER_HOUR="$E2E_TURNSTILE_IP_THRESHOLD" \
    TURNSTILE_ALLOW_DUMMY_TEST_KEYS="true" \
    php "$BACKEND/artisan" serve --host=127.0.0.1 --port="$PORT" --env=e2e --no-reload
