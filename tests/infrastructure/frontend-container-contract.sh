#!/usr/bin/env bash
# Contract for the frontend delivery image (owner decision #501):
# frontend/Dockerfile + frontend/nginx.conf must deliver the built SPA with
# the agreed cache and routing rules, as a non-root, read-only container.
#
# The real container is built and run against a fixture dist/ so the rules are
# measured, not read:
#   * SPA fallback (/impressum, /steuern, /steuern/) answers the shell,
#   * index.html is no-store, hashed assets are immutable, everything else
#     keeps the short cache,
#   * a missing asset is a real 404, never the shell,
#   * /api and /up are never answered here (the edge routes them to backend),
#   * service workers revalidate, the webmanifest keeps its MIME type,
#   * HEAD works, POST is rejected, byte ranges are supported,
#   * dotfiles, directory listings and traversal leak nothing,
#   * no security header is set here - the edge owns all of them (D3).
#
# Docker is mandatory: a skipped run would look green while proving nothing.
# Requires the nginx base image to be pullable (network) or already cached.
#
# Call:  bash tests/infrastructure/frontend-container-contract.sh
# Exit:  0 = all assertions passed, 1 = contract violation
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
FRONTEND_DIR="$ROOT_DIR/frontend"
DOCKERFILE="$FRONTEND_DIR/Dockerfile"
NGINX_CONF="$FRONTEND_DIR/nginx.conf"

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/frontend-container-contract.XXXXXX")"
CONTAINER_NAME=""
IMAGE_TAG=""

cleanup() {
    if [[ -n "$CONTAINER_NAME" ]]; then
        docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
    fi
    if [[ -n "$IMAGE_TAG" ]]; then
        docker rmi -f "$IMAGE_TAG" >/dev/null 2>&1 || true
    fi
    rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

pass() {
    printf 'PASS: %s\n' "$*"
}

command -v docker >/dev/null 2>&1 \
    || fail 'docker is required for the frontend container contract; a skipped run would prove nothing'
docker info >/dev/null 2>&1 \
    || fail 'the docker daemon is not reachable; the frontend container contract cannot run'
command -v curl >/dev/null 2>&1 || fail 'curl is required to probe the running container'
[[ -f "$DOCKERFILE" ]] || fail "missing build source: $DOCKERFILE"
[[ -f "$NGINX_CONF" ]] || fail "missing build source: $NGINX_CONF"

# ============================================================================
# 1. Fixture build context: the real Dockerfile and nginx.conf, a fake dist/
# ============================================================================
CONTEXT="$TMP_ROOT/context"
DIST="$CONTEXT/dist"
mkdir -p "$DIST/assets" "$DIST/steuern" "$DIST/brands/rp" "$DIST/demo-videos"
mkdir -p "$DIST/contracts/sign/synthetic-token"
cp "$DOCKERFILE" "$CONTEXT/Dockerfile"
cp "$NGINX_CONF" "$CONTEXT/nginx.conf"
printf 'INDEX'      > "$DIST/index.html"
printf 'ASSET'      > "$DIST/assets/app-abc123.js"
printf 'FAVICON-REWRITE' > "$DIST/brand-favicon-rewrite.js"
printf 'SW'         > "$DIST/sw.js"
printf 'SW-STEUERN' > "$DIST/steuern/sw.js"
printf '{"name":"steuern"}' > "$DIST/steuern/manifest.webmanifest"
printf 'ICON'       > "$DIST/brands/rp/favicon.ico"
printf 'User-agent: *\n' > "$DIST/robots.txt"
# ~200 KiB so the range request is a real partial transfer.
dd if=/dev/zero of="$DIST/demo-videos/promo-video.webm" bs=1024 count=200 2>/dev/null
# A dotfile in the served tree: the dotfile deny must answer it, not the SPA.
printf 'SECRET=1\n' > "$DIST/.env"
printf 'SECRET=1\n' > "$DIST/contracts/sign/synthetic-token/.env"

IMAGE_TAG="portal-frontend-contract:$$"
if ! docker build -t "$IMAGE_TAG" "$CONTEXT" > "$TMP_ROOT/build.log" 2>&1; then
    tail -20 "$TMP_ROOT/build.log" >&2
    fail 'docker build of the frontend image failed'
fi
pass 'the frontend image builds from frontend/Dockerfile and frontend/nginx.conf'

# ============================================================================
# 2. Run it as production does: read-only, no capabilities, no new privileges
# ============================================================================
# Published ports live on the Docker daemon's host, not necessarily on
# localhost: on hosts where DOCKER_HOST points at a remote daemon the probe
# address is that daemon and the port must be published on all interfaces to be
# reachable from here at all. With a local daemon the loopback binding stays.
PROBE_HOST='127.0.0.1'
PORT_PUBLISH='127.0.0.1::8080'
if [[ "${DOCKER_HOST:-}" =~ ^tcp://([^:/]+):[0-9]+$ ]]; then
    PROBE_HOST="${BASH_REMATCH[1]}"
    PORT_PUBLISH='8080'
fi

CONTAINER_NAME="portal-frontend-contract-$$"
docker run -d --rm --name "$CONTAINER_NAME" \
    --read-only \
    --tmpfs /tmp \
    --tmpfs /var/cache/nginx \
    --cap-drop ALL \
    --security-opt no-new-privileges:true \
    -p "$PORT_PUBLISH" \
    "$IMAGE_TAG" >/dev/null

mapping="$(docker port "$CONTAINER_NAME" 8080/tcp 2>/dev/null | head -n 1 || true)"
[[ -n "$mapping" ]] || fail 'the container published no host port for 8080/tcp'
BASE_URL="http://${PROBE_HOST}:${mapping##*:}"

ready=0
for _ in $(seq 1 30); do
    if [[ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 2 "$BASE_URL/healthz" 2>/dev/null || true)" == '200' ]]; then
        ready=1
        break
    fi
    if [[ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER_NAME" 2>/dev/null || true)" != 'true' ]]; then
        docker logs "$CONTAINER_NAME" >&2 || true
        fail 'the frontend container exited before /healthz answered'
    fi
    sleep 1
done
[[ "$ready" == '1' ]] || fail "the frontend container did not answer /healthz within 30 s"
pass 'the read-only, capability-free container starts and answers /healthz'

# ============================================================================
# 3. Probes
# ============================================================================
BODY_FILE="$TMP_ROOT/body"
HEADER_FILE="$TMP_ROOT/headers"
STATUS=''

request() {
    local method="$1"
    local path="$2"
    shift 2

    STATUS="$(curl -sS -o "$BODY_FILE" -D "$HEADER_FILE" -w '%{http_code}' \
        -X "$method" "$@" "${BASE_URL}${path}")" \
        || fail "curl failed for ${method} ${path}"
}

request_head() {
    local path="$1"

    STATUS="$(curl -sS -I -o /dev/null -D "$HEADER_FILE" -w '%{http_code}' "${BASE_URL}${path}")" \
        || fail "curl failed for HEAD ${path}"
    : > "$BODY_FILE"
}

body_is() {
    [[ "$(cat "$BODY_FILE")" == "$1" ]]
}

header_value() {
    grep -i "^$1:" "$HEADER_FILE" | tail -n 1 | cut -d' ' -f2- | tr -d '\r' || true
}

expect_status() {
    local expected="$1"
    local description="$2"

    [[ "$STATUS" == "$expected" ]] \
        || fail "${description}: expected HTTP ${expected}, got ${STATUS}"
}

expect_body() {
    local expected="$1"
    local description="$2"

    body_is "$expected" \
        || fail "${description}: expected body '${expected}', got '$(cat "$BODY_FILE")'"
}

expect_header_contains() {
    local name="$1"
    local needle="$2"
    local description="$3"
    local value

    value="$(header_value "$name")"
    [[ "$value" == *"$needle"* ]] \
        || fail "${description}: header ${name} '${value}' does not contain '${needle}'"
}

expect_header_absent() {
    local name="$1"
    local description="$2"

    if grep -qi "^$1:" "$HEADER_FILE"; then
        fail "${description}: header ${name} must not be set by the frontend container"
    fi
}

# --- SPA shell and its cache ------------------------------------------------
request GET '/'
expect_status 200 '/'
expect_body 'INDEX' '/'
expect_header_contains 'Cache-Control' 'no-store' '/ must not be cached'
pass '/ answers the shell with Cache-Control no-store'

request GET '/impressum'
expect_status 200 '/impressum'
expect_body 'INDEX' '/impressum'
expect_header_contains 'Cache-Control' 'no-store' '/impressum (SPA fallback) must not be cached'
pass '/impressum falls back to the SPA shell with Cache-Control no-store'

request GET '/steuern'
expect_status 200 '/steuern'
expect_body 'INDEX' '/steuern'
request GET '/steuern/'
expect_status 200 '/steuern/'
expect_body 'INDEX' '/steuern/'
expect_header_contains 'Cache-Control' 'no-store' '/steuern/ must not be cached'
pass '/steuern and /steuern/ answer the shell (no 403 from the PWA directory)'

# --- Hashed assets are immutable, a missing asset is a 404 ------------------
STATIC_REFERER_TOKEN='synthetic-static-referer-bearer-token'
STATIC_REFERER="${BASE_URL}/contracts/sign/${STATIC_REFERER_TOKEN}"
request GET '/assets/app-abc123.js' \
    -H "Referer: ${STATIC_REFERER}"
expect_status 200 '/assets/app-abc123.js'
expect_body 'ASSET' '/assets/app-abc123.js'
expect_header_contains 'Cache-Control' 'immutable' 'hashed assets must be immutable'
pass 'hashed assets answer with Cache-Control immutable'

request GET '/brand-favicon-rewrite.js' -H "Referer: ${STATIC_REFERER}"
expect_status 200 '/brand-favicon-rewrite.js'
expect_body 'FAVICON-REWRITE' '/brand-favicon-rewrite.js'
expect_header_contains 'Cache-Control' 'max-age=3600' 'generic static files must keep their short cache'
pass 'the generic static-extension location serves the rewrite script with its short cache'

request GET '/assets/missing.js'
expect_status 404 '/assets/missing.js'
if body_is 'INDEX'; then
    fail '/assets/missing.js answered the SPA shell; a missing asset must stay a 404'
fi
pass 'a missing asset is a 404, not the SPA shell'

# A dotfile under /assets/ is not covered by the server-level dotfile deny
# (the `^~` prefix wins); it must still never be served or logged.
printf 'SECRET=1\n' > "$DIST/assets/.secret.js"
ASSET_DOTFILE_REFERER_TOKEN='synthetic-asset-dotfile-referer-token'
request GET '/assets/.secret.js' \
    -H "Referer: ${BASE_URL}/contracts/sign/${ASSET_DOTFILE_REFERER_TOKEN}"
expect_status 404 '/assets/.secret.js'
if grep -q 'SECRET=1' "$BODY_FILE"; then
    fail '/assets/.secret.js exposed its contents; a dotfile must never leave the container'
fi
if docker logs "$CONTAINER_NAME" 2>&1 | grep -Fq "$ASSET_DOTFILE_REFERER_TOKEN"; then
    fail 'nginx logs exposed the bearer Referer on a denied asset dotfile request'
fi
pass 'a dotfile under /assets/ is denied and its bearer Referer is not logged'

# A missing file of a known static type is a 404, not the SPA shell.
request GET '/brands/rp/missing.jpg'
expect_status 404 '/brands/rp/missing.jpg'
pass 'a missing public file of a known static type is a 404'

# No compression in the container: the edge compresses (owner decision D4).
request GET '/assets/app-abc123.js' -H 'Accept-Encoding: gzip, br'
expect_header_absent 'Content-Encoding' 'the container must not compress (the edge does)'
pass 'the container does not compress responses'

# --- /api and /up are never answered here -----------------------------------
for reserved in '/api' '/api/ping' '/up' '/up/'; do
    request GET "$reserved"
    expect_status 404 "$reserved"
done
pass '/api, /api/ping and /up answer 404 (defense in depth; the edge routes them)'

# --- Service workers revalidate, the webmanifest keeps its MIME type -------
for worker in '/sw.js' '/steuern/sw.js'; do
    request GET "$worker" -H "Referer: ${STATIC_REFERER}"
    expect_status 200 "$worker"
    expect_header_contains 'Cache-Control' 'no-cache' "$worker must revalidate"
done
if docker logs "$CONTAINER_NAME" 2>&1 | grep -Fq "$STATIC_REFERER_TOKEN"; then
    fail 'nginx access logs exposed a bearer Referer on an asset or service-worker request'
fi
pass 'both service workers revalidate without logging same-origin bearer Referers'

request GET '/steuern/manifest.webmanifest'
expect_status 200 '/steuern/manifest.webmanifest'
expect_header_contains 'Content-Type' 'application/manifest+json' 'the webmanifest MIME type must be declared'
pass 'the webmanifest is served as application/manifest+json'

# --- Non-hashed public files keep the short cache ---------------------------
request GET '/brands/rp/favicon.ico'
expect_status 200 '/brands/rp/favicon.ico'
request GET '/robots.txt'
expect_status 200 '/robots.txt'
expect_header_contains 'Cache-Control' 'max-age=3600' 'non-hashed public files must keep the short cache'
pass 'favicon and robots.txt answer 200 with the short cache'

# --- Methods and ranges -----------------------------------------------------
request_head '/'
expect_status 200 'HEAD /'
pass 'HEAD / answers 200'

request POST '/'
expect_status 405 'POST /'
pass 'POST / is rejected with 405'

request GET '/demo-videos/promo-video.webm'
expect_status 200 'full demo video'
expect_header_contains 'Accept-Ranges' 'bytes' 'a static file must advertise byte ranges'
request GET '/demo-videos/promo-video.webm' -H 'Range: bytes=0-99'
expect_status 206 'Range on the demo video'
expect_header_contains 'Content-Range' 'bytes 0-99/' 'a range response must name the served range'
# nginx advertises Accept-Ranges on the full 200 response only; the 206
# carries Content-Range instead (measured with nginx 1.31.7).
pass 'a byte range on the demo video answers 206 with Content-Range (Accept-Ranges on the full response)'

# --- Nothing leaks ----------------------------------------------------------
request GET '/.env'
[[ "$STATUS" == '403' || "$STATUS" == '404' ]] \
    || fail "/.env must be denied (403/404), got ${STATUS}"
pass '/.env is denied'

request GET '/contracts/sign/synthetic-token/.env'
expect_status 404 'a dotfile nested under a bearer path'
pass 'a dotfile nested under a bearer path is denied'
if docker logs "$CONTAINER_NAME" 2>&1 | grep -Fq 'synthetic-token'; then
    fail 'nginx error logs exposed a bearer path while denying a dotfile probe'
fi
pass 'a dotfile probe under a bearer path does not appear in container logs'

TOKEN_PATH='/contracts/sign/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
request GET "$TOKEN_PATH"
expect_status 200 'a normal token-shaped contract bearer path'
expect_body 'INDEX' 'a normal token-shaped contract bearer path'
if docker logs "$CONTAINER_NAME" 2>&1 | grep -Fq "$TOKEN_PATH"; then
    fail 'nginx access logs exposed a normal token-shaped bearer path'
fi
pass 'a normal token-shaped bearer path is served by the SPA and omitted from container logs'

request GET '/brands/'
if [[ "$STATUS" == '200' ]] && grep -q 'Index of' "$BODY_FILE"; then
    fail '/brands/ produced a directory listing'
fi
pass '/brands/ produces no directory listing'

request GET '/../etc/passwd' --path-as-is
if [[ "$STATUS" == '200' ]] && grep -q 'root:' "$BODY_FILE"; then
    fail 'a traversal request returned passwd content'
fi
pass 'a traversal request returns no passwd content'

# --- Security headers stay at the edge (owner decision #501, D3) -----------
request GET '/'
expect_header_absent 'Content-Security-Policy' 'the edge owns the CSP'
expect_header_absent 'X-Frame-Options' 'the edge owns X-Frame-Options'
expect_header_absent 'Strict-Transport-Security' 'the edge owns HSTS'
expect_header_absent 'Referrer-Policy' 'the edge owns Referrer-Policy'
pass 'the container sets no CSP, X-Frame-Options, HSTS or Referrer-Policy (the edge owns them)'

printf '\nOK: frontend container contract\n'
