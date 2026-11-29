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
#   4. `--wait` only delays the same decision; it never steals a live lock,
#   5. N starters that all observe the same dead PID leave exactly one winner —
#      the reap is serialized and compare-and-swapped, because it is the normal
#      case (every finished run leaves a lock file with a dead PID).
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
    PROPERTIES=$((PROPERTIES + 1))
    printf 'PASS: %s\n' "$*"
}

PROPERTIES=0
[[ -f "$LOCKER" ]] || fail "lock helper is missing: $LOCKER"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/e2e-lock-contract.XXXXXX")"
LOCK="$WORK_DIR/portal-e2e.lock"
OTHER_PID=""
EXTRA_PIDS=""
cleanup() {
    for pid in $OTHER_PID $EXTRA_PIDS; do
        kill "$pid" 2>/dev/null || true
        wait "$pid" 2>/dev/null || true
    done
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

# --- 7. A live reap guard blocks the delete ----------------------------------
# The delete only happens under the guard; a starter that cannot get the guard
# must not delete (that is the exactly-one-winner property, tested one level
# below the parallel case).
run_locker release --pid "$$" --lock "$LOCK" >/dev/null 2>&1 || true
rm -rf "$LOCK.reap"
( trap - EXIT; exec sleep 0.1 ) &
guarded_stale_pid=$!
wait "$guarded_stale_pid" 2>/dev/null || true
printf '%s %s %s\n' "$guarded_stale_pid" "$(date +%s)" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$LOCK"
mkdir "$LOCK.reap"
printf '%s %s\n' "$OTHER_PID" "$(date +%s)" > "$LOCK.reap/pid"
set +e
output="$(run_locker acquire --pid "$$" --lock "$LOCK" 2>&1)"
status=$?
set -e
[[ "$status" -eq 3 ]] \
    || fail "acquire passed a live reap guard (exit $status): $output"
grep -qE "^$guarded_stale_pid " "$LOCK" \
    || fail "a guarded starter deleted the stale lock anyway: $(cat "$LOCK")"
[[ -f "$LOCK.reap/pid" ]] \
    || fail "the live reap guard was removed by a starter that did not own it"
rm -rf "$LOCK.reap"
rm -f "$LOCK"
pass "a live reap guard blocks the delete instead of double-reaping"

# --- 8. N starters reap one stale lock: exactly one winner -------------------
# The measured regression (#184 review): two starters that both saw the same
# dead PID deleted the lock twice and then created it twice — 119 of 120 trials
# produced two winners, and with 12 parallel starters five won. The reap guard
# plus the content re-check must leave exactly one holder. Every starter passes
# a *live* PID (its own sleeper), which is what `e2e-up.sh` does: it keeps
# running after the acquire, so a loser must see a live holder and exit 3.
STARTERS=8
run_locker release --pid "$OTHER_PID" --lock "$LOCK" >/dev/null 2>&1 || true

( trap - EXIT; exec sleep 0.1 ) &
stale_pid=$!
wait "$stale_pid" 2>/dev/null || true
kill -0 "$stale_pid" 2>/dev/null && fail "stale PID $stale_pid is still alive"
printf '%s %s %s\n' "$stale_pid" "$(date +%s)" "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" > "$LOCK"

starter_pids=""
starter_index=0
while [ "$starter_index" -lt "$STARTERS" ]; do
    starter_index=$((starter_index + 1))
    ( trap - EXIT; exec sleep 300 ) &
    sleeper_pid=$!
    EXTRA_PIDS="$EXTRA_PIDS $sleeper_pid"
    ( trap - EXIT; exec "$BASH_BIN" "$LOCKER" acquire --pid "$sleeper_pid" --lock "$LOCK" ) \
        > "$WORK_DIR/starter.$starter_index.log" 2>&1 &
    starter_pids="$starter_pids $!"
done

winner_status=0
refused_status=0
other_status=0
for starter_pid in $starter_pids; do
    set +e
    wait "$starter_pid"
    starter_status=$?
    set -e
    case "$starter_status" in
        0) winner_status=$((winner_status + 1)) ;;
        3) refused_status=$((refused_status + 1)) ;;
        *) other_status=$((other_status + 1)) ;;
    esac
done

[[ "$winner_status" -eq 1 ]] \
    || fail "$winner_status starters won the stale lock instead of exactly 1 (statuses: ${winner_status}x0 ${refused_status}x3 ${other_status}xother)"
[[ "$refused_status" -eq $((STARTERS - 1)) && "$other_status" -eq 0 ]] \
    || fail "losers exited ${refused_status}x3 / ${other_status}xother instead of $((STARTERS - 1))x3"

winner_log=""
for log in "$WORK_DIR"/starter.*.log; do
    if grep -Fq 'Sperre erhalten' "$log"; then
        [[ -z "$winner_log" ]] || fail "two starter logs report a won lock: $winner_log and $log"
        winner_log="$log"
    fi
done
[[ -n "$winner_log" ]] || fail "no starter log reports a won lock"

winner_pid="$(awk '{print $1}' "$LOCK")"
kill -0 "$winner_pid" 2>/dev/null \
    || fail "the winning lock records PID $winner_pid, which is not alive"
[[ ! -d "$LOCK.reap" ]] || fail "the reap guard was left behind: $LOCK.reap"
pass "$STARTERS parallel starters reap one stale lock and exactly one wins"

printf 'PASS: e2e reset lock contract holds (%d properties)\n' "$PROPERTIES"
