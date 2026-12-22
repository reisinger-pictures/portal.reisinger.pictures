#!/usr/bin/env bash
# Regression for the P1-I5 artifact-level non-root gate
# (verify-image-nonroot.sh).
#
# A real registry is not required: a tiny fixture registry plus a synthetic
# repository drives every failure branch of the gate, so a future edit that
# turns one of them into a silent pass is caught here. Each case names the
# message the gate must emit, which proves the intended branch fired instead of
# "the gate happened to exit non-zero".
#
#   * root-user:        published Config.User is root -> fail
#   * empty-user:       published Config.User is missing -> fail (runs as root)
#   * mismatched-user:  artifact user differs from the Dockerfile USER -> fail
#   * broken-manifest:  manifest is not valid JSON -> fail
#   * missing-tag:      the consumed tag is not published (404) -> fail
#   * private:          the registry refuses the anonymous pull (403) -> fail
#   * ok:               a non-root artifact matching the source -> pass
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
NONROOT_GATE="$ROOT_DIR/tests/infrastructure/verify-image-nonroot.sh"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/verify-image-nonroot-regression.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

[[ -f "$NONROOT_GATE" ]] || fail "non-root gate not found: $NONROOT_GATE"

# --- synthetic repository -----------------------------------------------------
FIXTURE_REPO="$TMP_ROOT/repo"
mkdir -p "$FIXTURE_REPO/tests/infrastructure" "$FIXTURE_REPO/deployment" "$FIXTURE_REPO/.github/workflows"
cp "$NONROOT_GATE" "$FIXTURE_REPO/tests/infrastructure/verify-image-nonroot.sh"
# The gate sources the shared registry helpers; the isolated fixture needs them too.
cp -R "$ROOT_DIR/tests/infrastructure/lib" "$FIXTURE_REPO/tests/infrastructure/"

cat > "$FIXTURE_REPO/deployment/docker-compose.yml" <<'YAML'
services:
  backend:
    image: ghcr.io/reisinger-pictures/portal-base:8.5
YAML
cat > "$FIXTURE_REPO/deployment/Dockerfile" <<'DOCKERFILE'
FROM scratch
USER www-data
DOCKERFILE
cat > "$FIXTURE_REPO/deployment/Dockerfile.e2e" <<'DOCKERFILE'
FROM scratch
USER www-data
DOCKERFILE
cat > "$FIXTURE_REPO/.github/workflows/ci.yml" <<'YAML'
jobs:
  backend:
    steps:
      - run: docker run ghcr.io/reisinger-pictures/portal-base:8.5
  e2e:
    container:
      image: ghcr.io/reisinger-pictures/portal-e2e:1.65.1
YAML

# --- fixture registry ---------------------------------------------------------
cat > "$TMP_ROOT/fixture-registry.py" <<'PYTHON'
import json
import os
import re
import socketserver
from http.server import BaseHTTPRequestHandler, HTTPServer

MODE = os.environ["FIXTURE_MODE"]
PORT_FILE = os.environ["FIXTURE_PORT_FILE"]
MANIFEST_DIGEST = "a" * 64
CONFIG_DIGEST = "d" * 64

# The runtime user the fixture publishes. Only "ok" is a valid non-root
# artifact that agrees with the Dockerfiles (both declare USER www-data).
def published_user(repo):
    if MODE == "root-user":
        return "root"
    if MODE == "empty-user":
        return ""
    if MODE == "mismatched-user":
        return "nobody"
    return "www-data"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def _send(self, code, body=b"", headers=None):
        self.send_response(code)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        if body:
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def do_GET(self):
        path = self.path
        if path.startswith("/token"):
            self._send(200, json.dumps({"token": "fixture"}).encode(), {"Content-Type": "application/json"})
            return

        manifest = re.match(r"^/v2/(.+)/manifests/([^?]+)$", path)
        if manifest:
            repo = manifest.group(1)
            if MODE == "private":
                self._send(403, b"denied")
                return
            if MODE == "missing-tag":
                self._send(404, b"not found")
                return
            if "authorization" not in {key.lower() for key in self.headers}:
                realm = "http://127.0.0.1:%d/token" % self.server.server_port
                self._send(401, b"", {
                    "WWW-Authenticate": 'Bearer realm="%s",service="fixture",scope="repository:%s:pull"' % (realm, repo),
                })
                return
            if MODE == "broken-manifest":
                body = b"{ this is not valid json"
            else:
                body = json.dumps({
                    "mediaType": "application/vnd.oci.image.manifest.v1+json",
                    "config": {"digest": "sha256:" + CONFIG_DIGEST},
                }).encode()
            self._send(200, body, {
                "Content-Type": "application/vnd.oci.image.manifest.v1+json",
                "Docker-Content-Digest": "sha256:" + MANIFEST_DIGEST,
            })
            return

        blob = re.match(r"^/v2/(.+)/blobs/sha256:[0-9a-f]+$", path)
        if blob:
            body = json.dumps({
                "created": "2026-01-01T00:00:00Z",
                "config": {"User": published_user(blob.group(1))},
            }).encode()
            self._send(200, body, {"Content-Type": "application/json"})
            return

        self._send(404, b"not found")


class FixtureServer(HTTPServer):
    def server_bind(self):
        # Skip HTTPServer's socket.getfqdn() reverse lookup: on some hosts it
        # blocks for tens of seconds and the readiness probe would time out.
        socketserver.TCPServer.server_bind(self)
        host, port = self.server_address[:2]
        self.server_name = host
        self.server_port = port


server = FixtureServer(("127.0.0.1", 0), Handler)
with open(PORT_FILE, "w", encoding="utf-8") as handle:
    handle.write(str(server.server_port))
server.serve_forever()
PYTHON

run_case() {
    local mode="$1"
    local expected_exit="$2"
    local expected_text="$3"
    local port_file="$TMP_ROOT/port-$mode"
    local output_file="$TMP_ROOT/output-$mode"

    rm -f "$port_file"
    FIXTURE_MODE="$mode" FIXTURE_PORT_FILE="$port_file" \
        python3 "$TMP_ROOT/fixture-registry.py" &
    local server_pid=$!

    local attempt=0
    while [[ ! -s "$port_file" ]]; do
        attempt=$((attempt + 1))
        (( attempt < 100 )) || fail "the fixture registry did not start (mode=$mode)"
        sleep 0.1
    done
    local port
    port="$(<"$port_file")"

    set +e
    IMAGE_REGISTRY_BASE_URL="http://127.0.0.1:$port" \
        bash "$FIXTURE_REPO/tests/infrastructure/verify-image-nonroot.sh" >"$output_file" 2>&1
    local status=$?
    set -e

    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true

    if [[ "$status" -ne "$expected_exit" ]]; then
        fail "non-root gate exited $status for mode=$mode (expected $expected_exit): $(cat "$output_file")"
    fi
    grep -Fq -- "$expected_text" "$output_file" \
        || fail "non-root gate output for mode=$mode did not contain '$expected_text': $(cat "$output_file")"
}

run_case root-user 1 'runs as root (Config.User=root)'
run_case empty-user 1 'has an EMPTY Config.User'
run_case mismatched-user 1 'does not match the reviewed source'
run_case broken-manifest 1 'could not resolve the image config digest'
run_case missing-tag 1 'is not published'
run_case private 1 'is not anonymously inspectable'
run_case ok 0 'PASS: pinned portal-base artifact runs as the non-root user www-data'
# Both consumed images must be verified on the happy path, not just the first.
grep -Fq 'PASS: pinned portal-e2e artifact runs as the non-root user www-data' "$TMP_ROOT/output-ok" \
    || fail "the non-root gate stopped before verifying portal-e2e: $(cat "$TMP_ROOT/output-ok")"

printf 'PASS: image non-root gate regression (every failure branch fails, a valid artifact passes)\n'
