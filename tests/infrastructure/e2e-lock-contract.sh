#!/usr/bin/env bash
# Regression contract for `scripts/e2e-lock.sh` (#184).
#
# Why this gate exists: the local E2E harness resets its shared database with
# `migrate:fresh --seed`. Two starters (Playwright webServer, IDE run config, a
# second worktree) previously reset that database inside the other run. The lock
# is the only thing preventing it, so its three properties are pinned here:
#
#   1. an exclusive create is the authority — a live holder blocks the next
#      starter with a message that names the holder PID (fail closed, exit 3),
#   2. a lock whose holder PID is dead is reclaimed automatically (a SIGKILLed
#      run must not require a manual `rm`),
#   3. an unreadable lock file is never treated as free (a crash between create
#      and write must not produce two holders),
#   4. `--wait` only delays the same decision; it never steals a live lock.
#
# Run it with `bash tests/infrastructure/e2e-lock-contract.sh`.
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
LOCKER="$ROOT_DIR/scripts/e2e-lock.sh"
BASH_BIN="${BASH:-/bin/bash}"

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

pass() {
    printf 'PASS: %s\n' "$*"
}

[[ -f "$LOCKER" ]] || fail "lock helper is missing: $LOCKER"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/e2e-lock-contract.XXXXXX")"
LOCK="$WORK_DIR/portal-e2e.lock"
OTHER_PID=""
cleanup() {
    if [ -n "$OTHER_PID" ]; then
        kill "$OTHER_PID" 2>/dev/null || true
        wait "$OTHER_PID" 2>/dev/null || true
    fi
    rm -rf "$WORK_DIR"
}
trap cleanup EXIT

# A live process that is neither this script nor the lock helper: the second
# starter in these cases. `trap - EXIT` in the subshell is required: a forked
# subshell inherits this script's EXIT trap and would otherwise run the cleanup
# (deleting the working directory) as soon as its command ends.
( trap - EXIT; exec sleep 300 ) &
OTHER_PID=$!

run_locker() {
    "$BASH_BIN" "$LOCKER" "$@"
}

# --- 1. Exclusive create ----------------------------------------------------
run_locker acquire --pid "$$" --lock "$LOCK" >/dev/null \
    || fail "acquire on a free lock failed"
[[ -f "$LOCK" ]] || fail "acquire did not create the lock file: $LOCK"
grep -qE "^$$ " "$LOCK" \
    || fail "lock file does not record the holder PID: $(cat "$LOCK")"
pass "acquire creates the lock file and records the holder PID"

# --- 2. A live holder blocks the next starter -------------------------------
set +e
output="$(run_locker acquire --pid "$OTHER_PID" --lock "$LOCK" 2>&1)"
status=$?
set -e
[[ "$status" -eq 3 ]] \
    || fail "second acquire exited $status instead of 3 (fail closed): $output"
grep -Fq "PID $$" <<<"$output" \
    || fail "the refusal does not name the live holder: $output"
[[ -f "$LOCK" ]] \
    || fail "the refused acquire removed the holder's lock file"
pass "a live holder refuses the second starter and names it"

# --- 3. Release only by the holder ------------------------------------------
set +e
output="$(run_locker release --pid "$OTHER_PID" --lock "$LOCK" 2>&1)"
status=$?
set -e
[[ "$status" -eq 3 ]] \
    || fail "release by a foreign PID exited $status instead of 3: $output"
[[ -f "$LOCK" ]] \
    || fail "release by a foreign PID removed the lock file"
pass "a foreign release does not drop the holder's lock"

run_locker release --pid "$$" --lock "$LOCK" >/dev/null \
    || fail "release by the holder failed"
[[ ! -f "$LOCK" ]] || fail "release by the holder left the lock file behind"
pass "release by the holder removes the lock file"

# --- 4. A dead holder is reclaimed ------------------------------------------
# Same trap rule as above: the subshell clears EXIT before the command runs.
( trap - EXIT; exec sleep 0.1 ) &
dead_pid=$!
wait "$dead_pid" 2>/dev/null || true
kill -0 "$dead_pid" 2>/dev/null && fail "PID $dead_pid is still alive after wait"
printf '%s %s %s\n' "$dead_pid" "$(date +%s)" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$LOCK"

run_locker acquire --pid "$$" --lock "$LOCK" >/dev/null \
    || fail "acquire did not reclaim a lock whose holder PID $dead_pid is dead"
grep -qE "^$$ " "$LOCK" \
    || fail "reclaimed lock still records the dead PID: $(cat "$LOCK")"
pass "a lock with a dead holder PID is reclaimed"

# --- 5. An unreadable lock is never treated as free -------------------------
run_locker release --pid "$$" --lock "$LOCK" >/dev/null
printf 'not-a-pid\n' > "$LOCK"
set +e
output="$(run_locker acquire --pid "$$" --lock "$LOCK" 2>&1)"
status=$?
set -e
[[ "$status" -eq 3 ]] \
    || fail "an unreadable lock was treated as free (exit $status): $output"
grep -Fq "nicht lesbar" <<<"$output" \
    || fail "the refusal does not explain the unreadable lock: $output"
grep -Fq 'not-a-pid' "$LOCK" \
    || fail "the unreadable lock file was overwritten instead of refused"
pass "an unreadable lock stays fail closed"

# --- 6. --wait delays the decision and never steals a live lock --------------
printf '%s %s %s\n' "$OTHER_PID" "$(date +%s)" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$LOCK"
started_at="$(date +%s)"
set +e
output="$(run_locker acquire --pid "$$" --lock "$LOCK" --wait 1 2>&1)"
status=$?
set -e
elapsed=$(( $(date +%s) - started_at ))
[[ "$status" -eq 3 ]] \
    || fail "--wait with a live holder exited $status instead of 3: $output"
[[ "$elapsed" -ge 1 ]] \
    || fail "--wait 1 returned after ${elapsed}s instead of waiting"
grep -qE "^$OTHER_PID " "$LOCK" \
    || fail "--wait stole the live holder's lock: $(cat "$LOCK")"
pass "--wait 1 waits and still refuses a live holder"

printf 'PASS: e2e reset lock contract holds (6 properties)\n'
