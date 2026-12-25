#!/usr/bin/env bash
# Regression test for scripts/check-csp-policy.sh against the deploy-agent edge
# (issue #501 cutover): the live Caddyfile is embedded in the container's
# CADDYFILE env, and /etc/caddy/conf does not exist. The remote glob
# `/etc/caddy/conf/*.caddy` stays literal, so `[ -f "$f" ] && cat "$f"` used to
# return 1 and abort the CSP drift check via `set -e` before any comparison.
# A failing read of an *existing* fragment must still fail the drift check.
#
# Stubs `ssh` and `docker` so the real remote command of check-csp-policy.sh is
# executed locally against a fixture Caddyfile with no conf/ directory.
#
# Call:  bash tests/infrastructure/check-csp-policy-contract.sh
# Exit:  0 = drift check passes without conf/, 1 = regression
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/check-csp-policy-contract.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

mkdir -p "$TMP_ROOT/bin"
expected="$(tr -d '\n' < "$ROOT_DIR/deployment/content-security-policy.txt" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//')"
printf 'header Content-Security-Policy "%s"\n' "$expected" > "$TMP_ROOT/Caddyfile"

# `ssh -o ConnectTimeout=25 <target> <remote_cmd>` → execute the remote command.
cat > "$TMP_ROOT/bin/ssh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
remote_cmd="${@: -1}"
exec sh -c "$remote_cmd"
EOF

# `docker exec caddy sh -c '<script>'` → run the script with /etc/caddy/Caddyfile
# redirected to the fixture; /etc/caddy/conf stays absent on purpose.
cat > "$TMP_ROOT/bin/docker" <<EOF
#!/usr/bin/env bash
set -euo pipefail
script="\${@: -1}"
script="\${script//\/etc\/caddy\/Caddyfile/$TMP_ROOT/Caddyfile}"
exec sh -c "\$script"
EOF
chmod +x "$TMP_ROOT/bin/ssh" "$TMP_ROOT/bin/docker"

out="$(PATH="$TMP_ROOT/bin:$PATH" \
    PORTAL_SSH_TARGET=stub \
    PORTAL_CADDY_CONTAINER=caddy \
    PORTAL_CADDY_CONF_DIR="$TMP_ROOT/missing-conf" \
    bash "$ROOT_DIR/scripts/check-csp-policy.sh")"

printf '%s\n' "$out"
grep -Fq 'CSP stimmt mit dem Host ueberein' <<< "$out"

# A real read failure inside an existing fragment must not be swallowed by the
# missing-directory guard (otherwise the drift check could pass on partial data).
mkdir -p "$TMP_ROOT/conf" "$TMP_ROOT/fail-bin"
printf '# fragment\n' > "$TMP_ROOT/conf/20-fragment.caddy"
cp "$TMP_ROOT/bin/ssh" "$TMP_ROOT/bin/docker" "$TMP_ROOT/fail-bin/"
cat > "$TMP_ROOT/fail-bin/cat" <<EOF
#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "$TMP_ROOT/conf/20-fragment.caddy" ]]; then
    echo "read failed" >&2
    exit 1
fi
exec /bin/cat "\$@"
EOF
chmod +x "$TMP_ROOT/fail-bin/cat"
if PATH="$TMP_ROOT/fail-bin:$PATH" \
    PORTAL_SSH_TARGET=stub \
    PORTAL_CADDY_CONTAINER=caddy \
    PORTAL_CADDY_CONF_DIR="$TMP_ROOT/conf" \
    bash "$ROOT_DIR/scripts/check-csp-policy.sh" >/dev/null 2>&1; then
    echo "FAIL: a failing fragment read was silently ignored" >&2
    exit 1
fi

echo "PASS: check-csp-policy.sh tolerates a missing conf/ directory but fails on fragment read errors."
