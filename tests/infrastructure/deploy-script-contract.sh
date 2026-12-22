#!/usr/bin/env bash
# Contract for deployment/deploy.sh: argument handling and the preflight
# failures that need no host and no network.
#
# The script rsyncs exactly one file (deployment/docker-compose.yml) to the
# production stack and restarts it over ssh. Its happy path is inherently
# remote, so this gate pins the parts that are decided locally:
#
#   1. usage errors exit 2 and name the accepted argument form,
#   2. a missing compose file (the only local preflight) exits 1 before any
#      connection is attempted,
#   3. --dry-run prints the planned commands and executes neither ssh nor rsync.
#
# ssh and rsync are shadowed by stubs that record every invocation, so (1)-(3)
# are proven by the absence of a call record, not by trusting the output.
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
DEPLOY="$ROOT_DIR/deployment/deploy.sh"
COMPOSE="$ROOT_DIR/deployment/docker-compose.yml"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/deploy-script-contract.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

pass() {
    printf 'PASS: %s\n' "$*"
}

[[ -f "$DEPLOY" ]] || fail "required file is missing: $DEPLOY"
[[ -f "$COMPOSE" ]] || fail "required file is missing: $COMPOSE"

# --- stubs: ssh/rsync record a call instead of reaching a host ---------------
STUB_DIR="$TMP_ROOT/bin"
CALL_LOG="$TMP_ROOT/calls"
mkdir -p "$STUB_DIR"
for command_name in ssh rsync; do
    cat >"$STUB_DIR/$command_name" <<EOF
#!/usr/bin/env bash
printf '%s %s\n' "$command_name" "\$*" >>"$CALL_LOG"
exit 99
EOF
    chmod +x "$STUB_DIR/$command_name"
done

LAST_STATUS=0
LAST_STDOUT=''
LAST_STDERR=''

# run_capture <command...>: stores the exit code and both streams in the
# LAST_* variables; the caller asserts on them.
run_capture() {
    local stdout_file="$TMP_ROOT/stdout" stderr_file="$TMP_ROOT/stderr"

    : >"$stdout_file"
    : >"$stderr_file"
    set +e
    "$@" >"$stdout_file" 2>"$stderr_file"
    LAST_STATUS=$?
    set -e
    LAST_STDOUT="$(cat "$stdout_file")"
    LAST_STDERR="$(cat "$stderr_file")"
}

expect_status() {
    [[ "$LAST_STATUS" == "$1" ]] \
        || fail "expected exit $1, got $LAST_STATUS (stdout: ${LAST_STDOUT} / stderr: ${LAST_STDERR})"
}

expect_no_host_call() {
    [[ ! -e "$CALL_LOG" ]] \
        || fail "deploy.sh reached ssh/rsync in a path that must stay offline:
$(cat "$CALL_LOG")"
}

# --- 1. usage errors exit 2 --------------------------------------------------
run_capture env PATH="$STUB_DIR:$PATH" "$DEPLOY" --unknown
expect_status 2
grep -Fq 'Usage:' <<<"$LAST_STDERR" || fail 'unknown argument must print the usage to stderr'
grep -Fq '[--dry-run]' <<<"$LAST_STDERR" || fail 'usage must name the accepted argument form'
[[ -z "$LAST_STDOUT" ]] || fail "usage must go to stderr only, stdout was: $LAST_STDOUT"
expect_no_host_call
pass 'unknown argument exits 2 with usage on stderr and no host call'

run_capture env PATH="$STUB_DIR:$PATH" "$DEPLOY" --dry-run extra
expect_status 2
grep -Fq 'Usage:' <<<"$LAST_STDERR" || fail 'a second argument must print the usage to stderr'
expect_no_host_call
pass 'a second argument exits 2 and no host call'

# --- 2. missing compose file exits 1 before any connection -------------------
# deploy.sh derives the compose path from its own location, so a copy in an
# empty directory is a deploy tree without deployment/docker-compose.yml.
mkdir -p "$TMP_ROOT/without-compose"
cp "$DEPLOY" "$TMP_ROOT/without-compose/deploy.sh"
WITHOUT_COMPOSE="$TMP_ROOT/without-compose/deploy.sh"

run_capture env PATH="$STUB_DIR:$PATH" bash "$WITHOUT_COMPOSE" --dry-run
expect_status 1
grep -Fq 'ERROR: Compose-Datei fehlt' <<<"$LAST_STDERR" \
    || fail 'a missing compose file must be reported on stderr'
grep -Fq 'docker-compose.yml' <<<"$LAST_STDERR" || fail 'the error must name the missing file'
expect_no_host_call
pass 'missing compose file exits 1 in dry-run'

run_capture env PATH="$STUB_DIR:$PATH" bash "$WITHOUT_COMPOSE"
expect_status 1
grep -Fq 'ERROR: Compose-Datei fehlt' <<<"$LAST_STDERR" \
    || fail 'a plain run without a compose file must fail the same preflight'
expect_no_host_call
pass 'missing compose file exits 1 before ssh/rsync are attempted'

# --- 3. dry-run plans the deploy but executes nothing ------------------------
run_capture env PATH="$STUB_DIR:$PATH" "$DEPLOY" --dry-run
expect_status 0
expect_no_host_call

grep -Fq 'Dry-run: keine Verbindung und keine Änderungen am Host' <<<"$LAST_STDOUT" \
    || fail 'dry-run must announce that nothing is executed'

# Exactly one rsync step, and it transfers the compose file and nothing else.
rsync_lines="$(grep -c '^  rsync ' <<<"$LAST_STDOUT" || true)"
[[ "$rsync_lines" == '1' ]] || fail "expected exactly one rsync step in dry-run, found: $rsync_lines"
grep -Fq "$COMPOSE" <<<"$LAST_STDOUT" || fail 'the dry-run must name deployment/docker-compose.yml as the transferred file'
grep -Fq 'root@reisinger.pictures' <<<"$LAST_STDOUT" || fail 'the dry-run must name the ssh target'

# Two ssh steps: the host preflight and the stack update.
ssh_lines="$(grep -c '^  ssh ' <<<"$LAST_STDOUT" || true)"
[[ "$ssh_lines" == '2' ]] || fail "expected two ssh steps in dry-run (preflight, up), found: $ssh_lines"
grep -Fq '.env' <<<"$LAST_STDOUT" || fail 'the host preflight must check the host .env'
grep -Fq 'compose.yaml' <<<"$LAST_STDOUT" || fail 'the stack update must use the remote compose.yaml'
grep -Fq -- '--wait' <<<"$LAST_STDOUT" || fail 'the stack update must wait for healthy containers (--wait)'
pass 'dry-run prints preflight, one-file transfer and up --wait without calling ssh/rsync'

printf '\nOK: deploy script contract\n'
