#!/usr/bin/env bash
# Regression for the two Compose-v5 traps that took production down on
# 2026-09-26, plus the pin rules that belong to them.
#
# 1. `#` inside a folded `command: >` block. The folded scalar joins every line
#    into ONE line, and `sh` starts a comment at a `#` that appears mid-line. The
#    comment then swallows the rest of the line — the path loop, `migrate`,
#    `app:seed-if-fresh` and the final `exec`. Observed effect: the backend
#    never reached php-fpm and Docker restarted it in a loop while the log
#    stayed quiet.
#
# 2. `$` inside a folded `command: >` block. Whether `$$` is reduced to `$`
#    depends on the FIELD, not on how it was written. In the `healthcheck` it is
#    reduced (`Config.Healthcheck.Test` carries `"$(cat …)"`, measured on the
#    running container). In the `command:` block it is not reduced in any YAML
#    form: the author form `$$(id -u)` reached the shell as `$$` on 2026-09-26,
#    and Docker Compose v5.0.2 emits `$$(...)` for both source forms. The
#    container shell then expands `$$` to its PID, so
#        [ "$$(id -u)" -ne 1000 ]   becomes   [ "1(id -u)" -ne 1000 ]
#    which fails with `Illegal number`, and
#        "$${APP_ENV}"              becomes   "1234{APP_ENV}"
#    which fails every comparison. All 16 escapes of the identity and
#    environment guard were dead; the guard either refused a valid start or, in
#    the `test -z` case, silently passed without checking anything.
#    The guard therefore reads values via `printenv | grep` and `xargs -I{}`
#    instead of shell expansion, and must not use `${VAR}` at all: Compose would
#    resolve that at interpolation time and bake secrets into `docker inspect`.
#
# 3. A pinned `ipv4_address` on `portal_internal`. That network already exists
#    from the stack and its subnet is 172.21.0.0/16, so pinning 172.18.0.32
#    aborts the whole deploy with "no configured subnet contains IP address".
#    Only `webnet` may be pinned, because Caddy routes to that address.
#
# 4. The SFTPGo admin bootstrap must be mapped from the `SFTPGO_ADMIN_*` names
#    that .env.production and config/services.php already use. SFTPGo reads
#    `SFTPGO_DEFAULT_ADMIN_*`; a second, separately pasted value pair is how the
#    container ended up with an empty admin and a restart loop.
#
# 5. A one-shot init service that cannot delete files in a tree it does not own
#    exits 1; `depends_on: service_completed_successfully` then leaves the backend
#    in `Created`, so the site is down without a backend log line.
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
COMPOSE="$ROOT_DIR/deployment/docker-compose.yml"

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

[[ -f "$COMPOSE" ]] || fail "required file is missing: $COMPOSE"

assert_contains() {
    grep -Fq -- "$2" "$COMPOSE" || fail "$3"
}

# `assert_contains` greps the whole file, so it cannot tell "forwarded to the
# backend" from "forwarded to some service". When the owning service is the
# point, match an extracted service block instead. Whole-line match: a
# commented-out pin (`#      - KEY=…`) is not a forwarded key, and a substring
# match would accept it.
assert_block_contains() {
    grep -Fxq -- "$1" <<< "$2" || fail "$3"
}

# The backend service block and, inside it, the environment list. A key is only
# forwarded when it sits in that list: the same line under `volumes:` or in
# another service leaves the container without the value, so a file-wide or
# block-wide pin would accept a line that forwards nothing.
# The stop pattern must treat every service-level line as a boundary: an
# earlier `[a-z_]+` missed `ftp-events:`, so the block swallowed that service
# and any pin matched a line it did not own. Service keys sit at exactly two
# spaces; two-space lines inside a block are comments, which do not end it.
backend_service="$(awk '
    /^  backend:$/ { in_service = 1; next }
    in_service && /^  [^ #]/ { in_service = 0 }
    in_service { print }
' "$COMPOSE")"
backend_environment="$(awk '
    /^    environment:$/ { in_environment = 1; next }
    in_environment && /^    [a-z_]+:/ { in_environment = 0 }
    in_environment { print }
' <<< "$backend_service")"

# The sftpgo service's environment list, same rule: its bootstrap keys are only
# effective where the sftpgo container reads them.
sftpgo_service="$(awk '
    /^  sftpgo:$/ { in_service = 1; next }
    in_service && /^  [^ #]/ { in_service = 0 }
    in_service { print }
' "$COMPOSE")"
sftpgo_environment="$(awk '
    /^    environment:$/ { in_environment = 1; next }
    in_environment && /^    [a-z_]+:/ { in_environment = 0 }
    in_environment { print }
' <<< "$sftpgo_service")"

# The production Compose file has one database engine. A host .env without
# DB_HOST/DB_PORT must still reach the PostgreSQL service; the queue and cache
# connections follow the selected engine (pgsql).
assert_block_contains '      - DB_HOST=${DB_HOST:-db_pg}' "$backend_environment" \
    'a production .env without DB_HOST must default to the PostgreSQL service'
assert_block_contains '      - DB_PORT=${DB_PORT:-5432}' "$backend_environment" \
    'a production .env without DB_PORT must default to the PostgreSQL port'
assert_block_contains '      - DB_QUEUE_CONNECTION=${DB_QUEUE_CONNECTION:-${DB_CONNECTION:-pgsql}}' "$backend_environment" \
    'the queue database must default to the selected PostgreSQL engine'
assert_block_contains '      - DB_CACHE_CONNECTION=${DB_CACHE_CONNECTION:-${DB_CONNECTION:-pgsql}}' "$backend_environment" \
    'the cache database must default to the selected PostgreSQL engine'
assert_block_contains '      - DB_CACHE_LOCK_CONNECTION=${DB_CACHE_LOCK_CONNECTION:-${DB_CONNECTION:-pgsql}}' "$backend_environment" \
    'the cache-lock database must default to the selected PostgreSQL engine'

backend_dependencies() {
    awk '
        /^  backend:$/ { in_backend = 1; next }
        in_backend && /^  [^ #]/ { exit }
        in_backend && /^    depends_on:$/ { in_dependencies = 1; next }
        in_dependencies && /^    [a-z_]+:/ { in_dependencies = 0 }
        in_dependencies { print }
    ' "$COMPOSE"
}

DEPENDENCIES="$(backend_dependencies)"
if grep -Eq '^      (db|db_pg):$' <<< "$DEPENDENCIES"; then
    fail 'the backend must not wait for the unselected database engine; the entrypoint probes DB_CONNECTION directly'
fi
assert_contains "$COMPOSE" '      /usr/local/bin/portal-wait-for-selected-database || exit 1;' \
    'the backend must fail closed until the selected database accepts a Laravel query'
grep -Fq 'COPY wait-for-selected-database.sh /usr/local/bin/portal-wait-for-selected-database' \
    "$ROOT_DIR/deployment/Dockerfile" \
    || fail 'the selected-database readiness guard is not included in the production image'
[[ -x "$ROOT_DIR/deployment/wait-for-selected-database.sh" ]] \
    || fail 'the selected-database readiness helper is not executable'

# The backend `command:` block: from the folded scalar to the next service-level
# key. Everything in between is one shell string once Compose is done with it.
backend_command() {
    awk '
        /^    command: >$/ { inside = 1; next }
        inside && /^    [a-z_]+:/ { inside = 0 }
        inside { print }
    ' "$COMPOSE"
}

CMD_BLOCK="$(backend_command)"
[[ -n "$CMD_BLOCK" ]] || fail 'the backend command block could not be located in the compose file'
config_clear_line="$(grep -nF 'php artisan config:clear || exit 1;' <<< "$CMD_BLOCK" | cut -d: -f1)"
readiness_line="$(grep -nF '/usr/local/bin/portal-wait-for-selected-database || exit 1;' <<< "$CMD_BLOCK" | cut -d: -f1)"
[[ -n "$config_clear_line" && -n "$readiness_line" && "$config_clear_line" -lt "$readiness_line" ]] \
    || fail 'the Laravel config cache must be cleared before probing the DB_CONNECTION-selected engine'

# --- 1. no comment may survive into the folded command ----------------------
if grep -q '#' <<<"$CMD_BLOCK"; then
    fail 'a # inside the folded command: block comments out the rest of the joined line'
fi

# --- 2. no shell expansion may be used in the command -----------------------
for token in '$$' '$(' '${'; do
    if grep -qF -- "$token" <<<"$CMD_BLOCK"; then
        fail "the folded command: block uses $token, which Compose v5 corrupts (see the header of this gate)"
    fi
done
# A bare `$VAR` is interpolated exactly like `${VAR}` and would put the value in
# `docker inspect Cmd` just the same. The two `$`-anchored regexes in the block
# (`'^[A-Za-z0-9-]*$'`) end the `$` before a quote and are therefore no match.
if grep -qE '\$[A-Za-z_]' <<<"$CMD_BLOCK"; then
    fail 'the folded command: block uses a bare $VAR, which Compose interpolates into docker inspect Cmd'
fi

# Identity and path guards must read the environment without expansion.
# The uid and gid literals are pinned independently because they have to agree
# with the backend's `user:` — a stale gid literal makes the container refuse to
# start while every other assertion here stays green. D-1 (OPS-3, see
# features/infrastructure/19-ftp-upload-pipeline.md): the backend runs 1002:82,
# the uid of the website tree it writes, group webgroup.
for needed in 'id -u | grep -qx 1002' 'id -g | grep -qx 82' 'printenv APP_ENV' \
              'printenv APP_KEY' 'printenv JWT_SECRET' 'printenv FILE_ENCRYPTION_KEY' \
              'printenv ADMIN_EMAIL' 'printenv PHOTO_STORAGE_PATH' \
              'printenv AI_SESSION_HEADER' 'printenv AI_SESSION_PREFIX' \
              'printenv FTP_EVENT_SECRET'; do
    grep -qF -- "$needed" <<<"$CMD_BLOCK" \
        || fail "the fail-closed guard lost this check: $needed"
done

# composer_init must run as the website-tree owner. Otherwise Composer cannot
# delete/replace a package file, exits 1, and service_completed_successfully
# blocks the backend before it can emit a log line.
composer_init_service="$(awk '
    /^  composer_init:$/ { in_service = 1; next }
    in_service && /^  [^ #]/ { in_service = 0 }
    in_service { print }
' "$COMPOSE")"
assert_block_contains '    user: "1002:82"' "$composer_init_service" \
    'composer_init must run as 1002:82, the website-tree owner, or package replacement blocks backend startup'

# The backend must run as the tree owner, and no service may keep the old
# non-owner identity: 1000:82 was the precondition that forced the
# world-writable F666/D2777 sync modes (OPS-3). One identity in the compose
# file, and it is the one sync.sh chowns to.
assert_block_contains '    user: "1002:82"' "$backend_service" \
    'the backend must run as 1002:82, the uid of the tree it writes (D-1, OPS-3)'

# Registration hardening (D-92, issue #67) is gone with the registration
# endpoints: the five REGISTRATION_* keys were removed from the compose file and
# the inventory together with config/registration.php. Nothing may readd them
# without a code path that reads them.
if grep -qF 'user: "1000:82"' "$COMPOSE"; then
    fail 'a service still runs as 1000:82; that non-owner identity is what made the world-writable sync modes necessary'
fi
sync_tree_owner="$(sed -n 's/^TREE_OWNER="\${PORTAL_TREE_OWNER:-\([0-9]*:[0-9]*\)}"$/\1/p' "$ROOT_DIR/sync.sh")"
[[ -n "$sync_tree_owner" ]] \
    || fail 'sync.sh declares no TREE_OWNER default; the tree owner cannot be compared'
assert_block_contains "    user: \"${sync_tree_owner}\"" "$backend_service" \
    "the backend does not run as the tree owner sync.sh writes (${sync_tree_owner}) — that drift is the OPS-3 cause"

# Every name in the inventory must still be referenced by the compose file.
# The five REGISTRATION_* keys were once listed there since 117785c8 while the
# backend service forwarded none of them: the inventory said "referenced", the
# container never saw them, and nothing compared the two. This comparison is
# one-directional on purpose — the compose file also sets literals of its own
# (SFTPGO_*__BINDINGS__*, XDG_*, AUTH_THROTTLE_LIMIT, DOWNLOAD_THROTTLE and
# ZIP_DOWNLOAD_THROTTLE) that the host cannot override and that therefore do
# not belong in the inventory; the CHECKOUT_THROTTLE_* keys are overridable
# (`${…:-default}`) and are listed.
# Comment lines are stripped first: `# - KEY=${KEY}` references nothing, and a
# text search would accept exactly the defect this check exists for. The strip
# covers a `#` at the line start and after whitespace, so column-0 comments go
# too; it treats ` #` as a comment start even inside a value, and no value in
# this file contains that sequence.
compose_code="$(sed -E 's/(^|[[:space:]])#.*$//' "$COMPOSE" | grep -vE '^[[:space:]]*$')"
inventory_missing=''
while IFS= read -r name; do
    [[ -z "$name" || "$name" == '#'* ]] && continue
    grep -qE "\\\$\{${name}([:}])|^[[:space:]]+- ${name}=" <<< "$compose_code" || inventory_missing+=" ${name}"
done < "$ROOT_DIR/deployment/production-env.keys"
[[ -z "$inventory_missing" ]] \
    || fail "production-env.keys lists names the compose file no longer references:${inventory_missing}"

# 19-ftp 7.9 forbids rewriting /home/webadmin/websites to 1000:1000, so the
# ownership comparison must stay out; writability is the property that matters.
if grep -qF 'stat -c' <<<"$CMD_BLOCK"; then
    fail 'the command block still compares ownership, which 19-ftp 7.9 makes unsatisfiable'
fi

# The migration gate and the supervisor hand-off must all be reachable.
for step in 'validate-production-env || exit 1' 'ops:validate-production || exit 1' \
            'migrate --force' 'app:seed-if-fresh' 'admin:update' \
            'ftp:provision-folders --fix-permissions' 'ftp:provision-events || exit 1' \
            'scout:sync-index-settings' \
            'queue:restart' 'exec /usr/local/bin/portal-backend-supervisor'; do
    grep -qF -- "$step" <<<"$CMD_BLOCK" \
        || fail "the start sequence lost a step: $step"
done

# The seed must stay conditional. `DatabaseSeeder` writes its 28 declared
# `settings` keys with `upsert` on (key, brand) and is therefore authoritative
# for exactly those keys, while AGENTS.md §12 mandates `docker restart
# portal_backend` after every sync with PHP changes. An unconditional
# `db:seed --force` in the start sequence therefore rewrote 28 production keys
# on every mandated restart, without a human ever running the seed — discovered
# during a real deploy on 2026-09-28. Per section 13 of
# features/infrastructure/01-deployment.md (see also
# features/infrastructure/28-settings-key-meaning.md) the seed stays for a first
# install, but only a never-seeded database is seeded.
if grep -qF 'artisan db:seed' <<<"$CMD_BLOCK"; then
    fail 'the start sequence seeds unconditionally; it must call app:seed-if-fresh'
fi

# --- 3. a published port must have a listener behind it ----------------------
# The camera-facing port is the left half of `ports:`, the container port the
# right one. They are not the same number, and SFTPGo 2.7 does not use the
# conventional defaults: its SSH daemon listens on 2022 and its FTP daemon is
# disabled entirely (`Bindings:[{Port:0}]`). Publishing `2222:2222` therefore
# bound a host port that nothing answered on — the host sent a RST, the network
# was never at fault, and a scanner SYN in the tcpdump capture looked like a
# blocked port. Likewise `989:989` published a dead port until the FTP bindings
# were switched on.
#
# Rule: the container half of each publish must equal the port SFTPGo is told
# to bind. When the compose sets no binding env, the SFTPGo 2.7 defaults apply
# (SSH 2022, HTTP 8080, FTP disabled).
assert_block_contains '      - SFTPGO_FTPD__BINDINGS__0__PORT=989' "$sftpgo_environment" \
    'FTPS must actually be enabled; SFTPGo 2.7 ships the FTP daemon disabled'
# 0 = off, 1 = explicit (AUTH TLS), 2 = implicit (SFTPGo docs, ftpd package).
# A Canon camera sends AUTH TLS right after connecting and does not reliably
# support implicit FTPS (cam.start.canon, UG-06_Network_0060), so the binding
# must be explicit. The cleartext 220 greeting is that mode working, not a fault.
# Mode 1 is the default here, and the value is deliberately not spelled twice:
# the same variable feeds the sftpgo binding and the management API, so the UI
# cannot tell the photographer "explicit" while the daemon runs implicit
# (P1-M44). The default keeps the binding explicit when the host .env omits the
# variable, and the second assertion is what holds the two consumers together.
assert_block_contains '      - SFTPGO_FTPD__BINDINGS__0__TLS_MODE=${SFTPGO_FTPD_TLS_MODE:-1}' "$sftpgo_environment" \
    'the FTP binding must default to explicit TLS (mode 1); a Canon camera upgrades with AUTH TLS'
assert_block_contains '      - SFTPGO_FTPD_TLS_MODE=${SFTPGO_FTPD_TLS_MODE}' "$backend_environment" \
    'the backend must receive the same TLS mode the binding uses, or the UI can disagree with the daemon'
assert_contains "$COMPOSE" '      - "${SFTPGO_SFTP_PORT:-2222}:2022"' \
    'the SFTP publish must target the port SFTPGo 2.7 binds (2022), not 2222'

# SFTPGo 2.7 refuses to start the FTP server with TLS and no certificate
# ("to enable TLS you need to provide a certificate"), and unlike 19-ftp 7.9 it
# does not generate one. Without the certificate paths the container restart-loops
# with the FTP service silently absent, so both paths and the generating command
# are part of the contract.
# No TLS ceiling may be pinned. Go downgrades to whatever the client supports,
# so a TLS 1.2-only camera and a TLS 1.3 client both work against the same
# binding. A ceiling would only remove capability.
if grep -qE 'SFTPGO_FTPD__BINDINGS__0__(MAX|MIN)_TLS_VERSION=' "$COMPOSE"; then
    fail 'the FTPS binding pins a TLS version; Go already downgrades per client, a ceiling only removes capability'
fi
assert_block_contains '      - SFTPGO_FTPD__BINDINGS__0__CERTIFICATE_FILE=/var/lib/sftpgo/ftps/cert.pem' "$sftpgo_environment" \
    'FTPS needs a certificate path; SFTPGo 2.7 will not generate one'
assert_block_contains '      - SFTPGO_FTPD__BINDINGS__0__CERTIFICATE_KEY_FILE=/var/lib/sftpgo/ftps/key.pem' "$sftpgo_environment" \
    'the FTPS certificate needs its key path'
assert_contains "$COMPOSE" \
    '          mkdir -p /var/lib/sftpgo/ftps && openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj /CN=sftpgo -keyout /var/lib/sftpgo/ftps/key.pem -out /var/lib/sftpgo/ftps/cert.pem;' \
    'the sftpgo command must generate the self-signed certificate on first start, on one line'
# A folded scalar (>- or >) keeps the line break of any MORE INDENTED continuation
# line, which split the openssl call into `sh: -keyout: not found` and left
# SFTPGo unstarted. The script must therefore be a literal block.
assert_contains "$COMPOSE" '      - |' \
    'the sftpgo command must use a literal block; a folded scalar breaks the multi-line script'
assert_contains "$COMPOSE" '        exec sftpgo serve' \
    'the sftpgo command must hand over via `exec sftpgo serve`; bare `sftpgo` only prints help and exits 0'

# The sftpgo command carries the same two traps as the backend command, so it is
# held to the same rule: no shell expansion, no comment.
sftpgo_command="$(awk '
    /^    command:$/ { in_cmd = 1; next }
    in_cmd && /^    [a-z_]+:/ { in_cmd = 0 }
    in_cmd { print }
' "$COMPOSE")"
for token in '$$' '$(' '${' '#'; do
    if grep -qF -- "$token" <<<"$sftpgo_command"; then
        fail "the sftpgo command block uses $token, which Compose v5 corrupts or comments out the rest of the line"
    fi
done
if grep -qE '\$[A-Za-z_]' <<<"$sftpgo_command"; then
    fail 'the sftpgo command block uses a bare $VAR, which Compose interpolates into docker inspect Cmd'
fi

# --- 4. no pinned address on the internal network ---------------------------
# The backend may pin on webret (Caddy routes there). Anything else is a
# subnet assumption that aborts the deploy as soon as Docker has already
# created the network with a different pool.
if awk '
    /^    networks:$/ { in_networks = 1; next }
    in_networks && /^      portal_internal:$/ { pin = 1 }
    in_networks && pin && /ipv4_address/ { print; found = 1 }
    in_networks && /^      [a-z_]+:/ && !/portal_internal/ { pin = 0 }
    END { exit found ? 0 : 1 }
' "$COMPOSE" | grep -q .; then
    fail 'portal_internal must not pin an ipv4_address; Docker assigns it from the existing subnet'
fi

# --- 4. SFTPGo bootstrap comes from the .env.production names ---------------
assert_block_contains '      - SFTPGO_DEFAULT_ADMIN_USERNAME=${SFTPGO_ADMIN_USERNAME}' "$sftpgo_environment" \
    'the sftpgo admin username must be mapped from the .env.production name'
assert_block_contains '      - SFTPGO_DEFAULT_ADMIN_PASSWORD=${SFTPGO_ADMIN_PASSWORD}' "$sftpgo_environment" \
    'the sftpgo admin password must be mapped from the .env.production name'
assert_block_contains '      - SFTPGO_ADMIN_USERNAME=${SFTPGO_ADMIN_USERNAME:-}' "$backend_environment" \
    'the backend JWT fallback must read the same .env.production name'
assert_block_contains '      - SFTPGO_BASE_URL=${SFTPGO_BASE_URL:-http://sftpgo:8080}' "$backend_environment" \
    'the backend must reach the sftpgo admin API by service name'

# Production values stay in the host .env at the Compose project directory.
# Do not add env_file: it would introduce a second source of production values.
if grep -qE '^[[:space:]]*env_file:' "$COMPOSE"; then
    fail 'compose declares env_file; production values come from /opt/stacks/portal-reisinger-pictures/.env'
fi

# Every image reference carries an explicit tag (P1-M37), and no image floats
# on `latest` - except portal-frontend, whose :latest is the deliberate
# delivery channel (owner decision #501: Watchtower updates it, the
# :<git-sha> tag is the rollback pin).
while IFS= read -r line; do
    stripped="${line#"${line%%[![:space:]]*}"}"
    [[ "$stripped" == \#* ]] && continue
    [[ "$line" =~ ^[[:space:]]*image:[[:space:]] ]] || continue
    reference="${line#*image: }"
    reference="${reference%%[[:space:]]*}"
    [[ "$reference" == *:* || "$reference" == *@* ]] \
        || fail "image reference carries no explicit tag: $line"
    if [[ "$reference" == *:latest ]]; then
        [[ "$reference" == 'ghcr.io/reisinger-pictures/portal-frontend:latest' ]] \
            || fail "image reference uses the mutable 'latest' tag: $line"
    fi
done <"$COMPOSE"

# The frontend delivery container (owner decision #501) is only hardened if
# the Compose stanza carries the flags; the container contract test sets them
# on its own `docker run` and cannot see their removal here.
frontend_service="$(awk '
    /^  frontend:$/ { in_service = 1; next }
    in_service && /^  [^ #]/ { in_service = 0 }
    in_service { print }
' "$COMPOSE")"
[[ -n "$frontend_service" ]] || fail 'compose has no frontend service'
assert_block_contains '    image: ghcr.io/reisinger-pictures/portal-frontend:latest' "$frontend_service" \
    'the frontend service must consume the documented portal-frontend:latest image'
assert_block_contains '    pull_policy: always' "$frontend_service" \
    'the frontend service must pull :latest on every deploy'
assert_block_contains '    read_only: true' "$frontend_service" \
    'the frontend container must run with a read-only root filesystem'
assert_block_contains '      - ALL' "$frontend_service" \
    'the frontend container must drop all capabilities'
assert_block_contains '      - no-new-privileges:true' "$frontend_service" \
    'the frontend container must not gain privileges'
assert_block_contains '      - webnet' "$frontend_service" \
    'the frontend container must join webnet so the edge can reach it'
if grep -qE '^    ports:' <<< "$frontend_service"; then
    fail 'the frontend container must not publish a port; the edge reaches it on webnet'
fi

printf 'PASS: compose entrypoint contract (command-block lines=%d)\n' "$(wc -l <<<"$CMD_BLOCK" | tr -d ' ')"
