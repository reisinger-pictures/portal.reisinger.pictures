#!/usr/bin/env bash
# Static security contract for the GitHub Actions and Playwright configuration.
# This deliberately checks repository policy only; it does not claim that a
# remote action, image, branch-protection rule, or deployed runtime is current.
set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"
WORKFLOW_DIR="$ROOT_DIR/.github/workflows"
AUTOMERGE_WORKFLOW="$WORKFLOW_DIR/automerge.yml"
CI_WORKFLOW="$WORKFLOW_DIR/ci.yml"
DEPENDABOT_CONFIG="$ROOT_DIR/.github/dependabot.yml"
PLAYWRIGHT_CONFIG="$ROOT_DIR/frontend/playwright.config.ts"
DOCKERFILE="$ROOT_DIR/deployment/Dockerfile"
E2E_DOCKERFILE="$ROOT_DIR/deployment/Dockerfile.e2e"
COMPOSE_FILE="$ROOT_DIR/deploy/compose.yaml"
PACKAGE_JSON="$ROOT_DIR/frontend/package.json"
WAIT_FOR_MEILISEARCH="$ROOT_DIR/scripts/wait-for-meilisearch.sh"
E2E_UP_SCRIPT="$ROOT_DIR/scripts/e2e-up.sh"
ENCRYPTED_ENV_REL="backend/.env.encrypted"
ENCRYPTED_ENV="$ROOT_DIR/$ENCRYPTED_ENV_REL"
TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/portal-ci-security-contract.XXXXXX")"
trap 'rm -rf "$TMP_ROOT"' EXIT

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

require_file() {
    local file="$1"
    [[ -f "$file" ]] || fail "required file is missing: $file"
}

assert_contains() {
    local file="$1"
    local text="$2"
    local description="$3"

    grep -Fq -- "$text" "$file" || fail "$description ($file)"
}

assert_not_contains() {
    local file="$1"
    local text="$2"
    local description="$3"

    if grep -Fq -- "$text" "$file"; then
        fail "$description ($file)"
    fi
}

assert_contains_text() {
    local text="$1"
    local expected="$2"
    local description="$3"

    grep -Fq -- "$expected" <<<"$text" || fail "$description"
}

# --- policy probes -----------------------------------------------------------
# Reusable so the real workflows and the synthetic fixtures below exercise
# exactly the same logic. Each *_violation function prints a message and returns
# 0 when the input violates the rule, and returns 1 with no output when clean.

# Prints every job name in the `jobs:` block of $1. Accepts unquoted and
# single/double-quoted YAML keys as well as trailing comments, so a valid
# newly added job cannot escape the shared guard assertion.
ci_job_names() {
    awk '
        /^jobs:[[:space:]]*(#.*)?$/ { in_jobs = 1; next }
        in_jobs && /^[^[:space:]]/ { exit }
        in_jobs && /^  (["\047][^"\047]+["\047]|[A-Za-z0-9_-]+):[[:space:]]*(#.*)?$/ {
            line = $0
            sub(/^  /, "", line)
            sub(/:.*$/, "", line)
            gsub(/["\047]/, "", line)
            print line
        }
    ' "$1"
}

# Prints the body of job $2 in workflow $1 (header through the next job header).
ci_job_block() {
    awk -v job="$2" '
        /^  (["\047][^"\047]+["\047]|[A-Za-z0-9_-]+):[[:space:]]*(#.*)?$/ {
            line = $0
            sub(/^  /, "", line)
            sub(/:.*$/, "", line)
            gsub(/["\047]/, "", line)
            if (line == job) { in_job = 1; next }
            if (in_job) exit
        }
        in_job { print }
    ' "$1"
}

# Prints the value of a job-level scalar field (4-space indent inside the job
# block), ignoring comments and nested steps/env/run text.
ci_job_field() {
    awk -v job="$2" -v key="$3" '
        function strip_comment(s,   i, c, q, in_q) {
            in_q = 0
            for (i = 1; i <= length(s); i++) {
                c = substr(s, i, 1)
                if (in_q) { if (c == q) in_q = 0 }
                else if (c == "\047" || c == "\"") { q = c; in_q = 1 }
                else if (c == "#" && (i == 1 || substr(s, i - 1, 1) ~ /[[:space:]]/)) {
                    return substr(s, 1, i - 1)
                }
            }
            return s
        }
        /^  (["\047][^"\047]+["\047]|[A-Za-z0-9_-]+):[[:space:]]*(#.*)?$/ {
            line = $0
            sub(/^  /, "", line)
            sub(/:.*$/, "", line)
            gsub(/["\047]/, "", line)
            if (line == job) { in_job = 1; next }
            if (in_job) exit
        }
        in_job && $0 ~ ("^    " key ":[[:space:]]*") {
            line = $0
            sub("^    " key ":[[:space:]]*", "", line)
            line = strip_comment(line)
            sub(/[[:space:]]+$/, "", line)
            if (line != "") print line
            exit
        }
    ' "$1"
}

# Succeeds iff job $2 in workflow $1 declares `needs: $3` as an exact YAML
# dependency token (inline scalar, inline flow list, or block-list item), never
# as a substring, comment, or nested run text.
ci_job_needs_has() {
    awk -v job="$2" -v needed="$3" '
        function trim(s) {
            sub(/^[[:space:]]+/, "", s)
            sub(/[[:space:]]+$/, "", s)
            return s
        }
        function strip_comment(s,   i, c, q, in_q) {
            in_q = 0
            for (i = 1; i <= length(s); i++) {
                c = substr(s, i, 1)
                if (in_q) { if (c == q) in_q = 0 }
                else if (c == "\047" || c == "\"") { q = c; in_q = 1 }
                else if (c == "#" && (i == 1 || substr(s, i - 1, 1) ~ /[[:space:]]/)) {
                    return substr(s, 1, i - 1)
                }
            }
            return s
        }
        function tokens_have(s,   t, arr, n, i) {
            s = strip_comment(s)
            gsub(/\[/, "", s)
            gsub(/\]/, "", s)
            n = split(s, arr, ",")
            for (i = 1; i <= n; i++) {
                t = trim(arr[i])
                gsub(/^["\047]|["\047]$/, "", t)
                if (t == needed) return 1
            }
            return 0
        }
        /^  (["\047][^"\047]+["\047]|[A-Za-z0-9_-]+):[[:space:]]*(#.*)?$/ {
            line = $0
            sub(/^  /, "", line)
            sub(/:.*$/, "", line)
            gsub(/["\047]/, "", line)
            if (line == job) { in_job = 1; next }
            if (in_job) exit
        }
        in_job && /^    needs:/ {
            line = $0
            sub(/^    needs:[[:space:]]*/, "", line)
            if (tokens_have(line)) found = 1
            in_needs = 1
            next
        }
        in_needs && /^      -[[:space:]]+/ {
            item = $0
            sub(/^      -[[:space:]]*/, "", item)
            if (tokens_have(item)) found = 1
            next
        }
        in_needs && /^    [^[:space:]]/ { in_needs = 0 }
        END { exit !found }
    ' "$1"
}

# Prints the names of worker jobs that lack the shared single-run guard.
unguarded_ci_jobs() {
    local workflow="$1"
    local guard="\${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || !(needs.resolve-ci-scope.result == 'success' && needs.resolve-ci-scope.outputs.run_jobs == 'false')))) }}"
    local job actual_guard
    for job in $(ci_job_names "$workflow"); do
        [[ "$job" == 'ci-gate' || "$job" == 'resolve-ci-scope' ]] && continue
        actual_guard="$(ci_job_field "$workflow" "$job" 'if')"
        if [[ "$actual_guard" != "$guard" ]] \
            || ! ci_job_needs_has "$workflow" "$job" 'resolve-ci-scope'; then
            printf '%s\n' "$job"
        fi
    done
}

# Prints the non-comment, non-blank shell lines inside `run: |` steps of job
# $2 in workflow $1, preserving indentation so statements can be anchored.
# A `__STEP__` separator preserves step boundaries: an `exit 0` in one step
# does not stop later steps.
ci_job_run_executable() {
    awk -v job="$2" '
        /^  (["\047][^"\047]+["\047]|[A-Za-z0-9_-]+):[[:space:]]*(#.*)?$/ {
            line = $0
            sub(/^  /, "", line)
            sub(/:.*$/, "", line)
            gsub(/["\047]/, "", line)
            if (line == job) { in_job = 1; next }
            if (in_job) exit
        }
        in_job && /^        run: \|[[:space:]]*(#.*)?$/ {
            if (seen_step) print "__STEP__"
            seen_step = 1
            in_run = 1
            next
        }
        in_run && /^      -[[:space:]]/ { in_run = 0 }
        in_run && /^    [^[:space:]]/ { in_run = 0 }
        in_run && $0 !~ /^[[:space:]]*(#|$)/ { print }
    ' "$1"
}

# Prints "<step>:<line>" of the first line in $1 starting with "$2$3";
# steps are separated by `__STEP__` lines. Prints nothing when absent.
exec_stmt_line() {
    awk -v indent="$2" -v stmt="$3" 'BEGIN { step = 1 }
        /^__STEP__$/ { step += 1; next }
        index($0, indent stmt) == 1 { print step ":" NR; exit }
    ' <<<"$1"
}

# Prints a diagnostic and returns 0 when the `resolve-ci-scope` job in $1
# violates the single-run contract; returns 1 when clean.
resolver_violation() {
    local workflow="$1"
    local body fork api found false_stmt true_stmt label loc
    local fork_step fork_line api_step api_line found_step found_line
    local false_step false_line exit_offset exit_line tail_slice
    body="$(ci_job_run_executable "$workflow" 'resolve-ci-scope')"
    [[ -n "$body" ]] || { printf '%s\n' 'no executable resolve-ci-scope run body'; return 0; }
    fork="$(exec_stmt_line "$body" '          ' 'if [ "$HEAD_REPO" != "$GITHUB_REPOSITORY" ]; then')"
    api="$(exec_stmt_line "$body" '            ' 'if ! count="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs?event=push&head_sha=$HEAD_SHA"')"
    found="$(exec_stmt_line "$body" '            ' "if [ \"\$count\" != '0' ]; then")"
    false_stmt="$(exec_stmt_line "$body" '              ' 'echo "run_jobs=false" >> "$GITHUB_OUTPUT"')"
    if ! grep -Fxq '            echo "run_jobs=true" >> "$GITHUB_OUTPUT"' <<<"$body"; then
        printf '%s\n' 'resolve-ci-scope must fail closed with run_jobs=true'
        return 0
    fi
    for pair in "fork:$fork" "api:$api" "found:$found" "false:$false_stmt"; do
        label="${pair%%:*}"
        loc="${pair#*:}"
        if [[ -z "$loc" ]]; then
            printf '%s\n' "resolve-ci-scope lacks the executable $label statement"
            return 0
        fi
    done
    fork_step="${fork%%:*}"; fork_line="${fork#*:}"
    api_step="${api%%:*}"; api_line="${api#*:}"
    found_step="${found%%:*}"; found_line="${found#*:}"
    false_step="${false_stmt%%:*}"; false_line="${false_stmt#*:}"
    if [[ "$fork_step" -ne "$api_step" || "$fork_line" -ge "$api_line" ]]; then
        printf '%s\n' 'resolve-ci-scope must short-circuit forks before the first API call in the same step'
        return 0
    fi
    if [[ "$found_step" -ne "$false_step" || "$false_line" -le "$found_line" ]]; then
        printf '%s\n' 'resolve-ci-scope must set run_jobs=false after the count check in the same step'
        return 0
    fi
    tail_slice="$(sed -n "$((found_line + 1)),$((found_line + 8))p" <<<"$body")"
    if grep -Fxq '__STEP__' <<<"$tail_slice"; then
        printf '%s\n' 'resolve-ci-scope found-run branch must stay in one step'
        return 0
    fi
    exit_offset="$(grep -nFx '              exit 0' <<<"$tail_slice" | head -1 | cut -d: -f1)"
    [[ -n "$exit_offset" ]] || { printf '%s\n' 'resolve-ci-scope found-run branch must exit before fallback'; return 0; }
    exit_line=$((found_line + exit_offset))
    if [[ "$false_line" -ge "$exit_line" ]]; then
        printf '%s\n' 'resolve-ci-scope must set run_jobs=false before exiting the found-run branch'
        return 0
    fi
    if ! grep -Fxq '          max_attempts=12' <<<"$body" \
        || ! grep -Fxq '            sleep 5' <<<"$body"; then
        printf '%s\n' 'resolve-ci-scope push-run visibility polling must remain bounded'
        return 0
    fi
    return 1
}

# Prints every `permissions:` block (header plus its more-indented body). Scopes
# are detected structurally via indentation, so a later job-level escalation
# cannot hide behind an earlier top-level `read`.
permissions_blocks() {
    awk '
        function indent_count(line) { match(line, /^[[:space:]]*/); return RLENGTH }
        /^[[:space:]]*permissions:[[:space:]]*[^[:space:]]/ { print; next }
        /^[[:space:]]*permissions:[[:space:]]*$/ { in_block = 1; base = indent_count($0); print; next }
        in_block {
            if ($0 ~ /^[[:space:]]*$/) { next }
            if (indent_count($0) > base) { print; next }
            in_block = 0
        }
    ' "$1"
}

# Prints the write scopes granted by every permissions block in $1.
write_scopes() {
    permissions_blocks "$1" \
        | sed -nE 's/^[[:space:]]*([[:alnum:]_-]+):[[:space:]]*write[[:space:]]*$/\1/p' \
        | sort -u
}

write_all_violation() {
    if permissions_blocks "$1" | grep -Eq '^[[:space:]]*permissions:[[:space:]]*write-all[[:space:]]*$'; then
        printf '%s\n' "workflow grants write-all permissions: $1"
        return 0
    fi
    return 1
}

# Prints every `run:` block body (inline values and block scalars) in $1.
run_blocks() {
    awk '
        function indent_count(line) { match(line, /^[[:space:]]*/); return RLENGTH }
        /^[[:space:]]*(-[[:space:]]*)?run:[[:space:]]*[^[:space:]]/ { in_block = 1; base = indent_count($0); print; next }
        in_block {
            if ($0 ~ /^[[:space:]]*$/) { next }
            if (indent_count($0) > base) { print; next }
            in_block = 0
        }
    ' "$1"
}

run_block_violation() {
    if run_blocks "$1" | grep -Eq '\$\{\{[^}]*github\.event[^_[:alnum:]]'; then
        printf '%s\n' "workflow interpolates github.event directly into a run: block: $1"
        return 0
    fi
    return 1
}

artifact_upload_violation() {
    if grep -Eq '^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*[^[:space:]]*upload(-pages)?-artifact@' "$1"; then
        printf '%s\n' "workflow declares an artifact upload: $1"
        return 0
    fi
    return 1
}

artifact_path_violation() {
    if grep -Eq "^[[:space:]]*(-[[:space:]]*)?path:[[:space:]]*['\"]?[^'\"]*(playwright-report|test-results|trace|screenshot|video)" "$1"; then
        printf '%s\n' "workflow declares a Playwright artifact path: $1"
        return 0
    fi
    return 1
}

# Cloudflare's Turnstile only accepts a dummy site key together with the dummy
# secret published for it, and the pair is duplicated across two harnesses: the
# frontend Playwright webServer env and the local E2E backend stack. A one-sided
# rename leaves both files internally consistent — no lint, type-check or unit
# test sees a cross-file pair — while every registration fails on a Cloudflare
# siteverify error that reads like a product defect. The two copies are compared
# against each other rather than pinned twice, so the check cannot go green with
# two literals that no longer belong together.

# Prints the dummy site key a Playwright config declares, or nothing.
turnstile_frontend_site_key() {
    sed -nE "s/^const TURSTILE_DUMMY_SITE_KEY[[:space:]]*=[[:space:]]*'([^']*)';[[:space:]]*$/\1/p" "$1"
}

# Prints the dummy site key the local E2E harness declares, or nothing.
turnstile_harness_site_key() {
    sed -nE 's/^readonly E2E_TURNSTILE_SITE_KEY="([^"]*)"[[:space:]]*$/\1/p' "$1"
}

turnstile_pair_violation() {
    local frontend_config="$1"
    local e2e_script="$2"
    local frontend_key harness_key

    frontend_key="$(turnstile_frontend_site_key "$frontend_config")"
    harness_key="$(turnstile_harness_site_key "$e2e_script")"

    if [[ -z "$frontend_key" || -z "$harness_key" ]]; then
        printf '%s\n' "a Turnstile harness no longer declares the dummy site key: $frontend_config / $e2e_script"
        return 0
    fi
    if [[ "$frontend_key" != "$harness_key" ]]; then
        printf '%s\n' \
            "the Turnstile dummy site key drifted between harnesses ($frontend_config: $frontend_key, $e2e_script: $harness_key)"
        return 0
    fi
    return 1
}

# The auto-merge gate trusts a group NAME: automerge.yml merges every PR whose
# Dependabot group is listed in `SAFE_GROUPS` without inspecting its update type,
# because a grouped PR has no single one. That is only safe while each listed
# name is also declared in dependabot.yml and pinned to minor+patch there.
# Nothing else connects the two files: deleting `update-types` from one of those
# groups would widen the gate to major bumps with no other signal, and the two
# lists would still look consistent. The probes below read the names from the
# workflow and the rules from the Dependabot config; the fixture block further
# down proves they fail closed.

# Prints the code lines of a workflow file: a line whose first non-space
# characters open a `#` or `//` comment is dropped, every other line passes
# through unchanged. Shell and GitHub-script comments share one file, so a probe
# that parses the file as source has to drop both - otherwise a commented-out
# copy of a declaration reads exactly like the real one. The key-fingerprint
# scan below needs the same reduction, so this is the single implementation.
workflow_code_lines() {
    while IFS= read -r line; do
        stripped="${line#"${line%%[![:space:]]*}"}"
        [[ "$stripped" == \#* ]] && continue
        [[ "$stripped" == //* ]] && continue
        printf '%s\n' "$line"
    done <"$1"
}

# Prints the group names the workflow whitelists, one per line. Comment lines
# are dropped first, so a commented-out copy of the declaration cannot shadow
# the real one, and the whole `const SAFE_GROUPS = [...]` declaration is read up
# to its semicolon, so a list that is reformatted across several lines is not
# silently truncated. Nothing is printed when the declaration is absent or
# unparseable, which safe_group_violation treats as a violation.
safe_group_names() {
    workflow_code_lines "$1" \
        | awk '
            /const[[:space:]]+SAFE_GROUPS[[:space:]]*=/ { if (!done) { collecting = 1 } }
            # The whole input is consumed instead of exiting at the semicolon:
            # an early exit closes this reader while workflow_code_lines is still
            # writing, which prints a broken-pipe error into the CI log.
            collecting && !done { buffer = buffer " " $0 }
            collecting && !done && /;/ { print buffer; done = 1 }
        ' \
        | grep -oE "'[^']+'" \
        | tr -d "'" || true
}

# Returns 0 (printing every reason) when a whitelisted group name is not pinned
# to minor+patch in the Dependabot config, and 1 with no output when all of them
# are. Each occurrence of a name is checked on its own: the same group name may
# be declared once per package ecosystem, and one of those declarations losing
# its update-types is exactly the silent widening this guards against.
safe_group_violation() {
    local automerge="$1"
    local dependabot="$2"
    local names wanted report

    names="$(safe_group_names "$automerge")"
    if [[ -z "$names" ]]; then
        printf '%s\n' "the auto-merge workflow declares no parseable SAFE_GROUPS list: $automerge"
        return 0
    fi
    # Group identifiers cannot contain whitespace (dependabot.yml restricts them
    # to letters, pipes, underscores and hyphens), so a space is a safe
    # separator - and `awk -v` cannot carry a literal newline.
    wanted="$(tr '\n' ' ' <<<"$names")"

    report="$(
        awk -v wanted="$wanted" -v config="$dependabot" '
            function indent_count(line) { match(line, /^[[:space:]]*/); return RLENGTH }
            function rtrim(s) { sub(/[[:space:]]+$/, "", s); return s }
            function close_group() {
                if (current != "" && (current in want)) {
                    seen[current] = 1
                    if (types == "") {
                        print "auto-merge group " current ": declared without update-types in " config
                    } else if (types !~ /minor/ || types !~ /patch/) {
                        print "auto-merge group " current ": update-types does not pin both minor and patch in " config
                    } else if (types ~ /major/) {
                        print "auto-merge group " current ": update-types pins major in " config
                    }
                }
                current = ""
                types = ""
                in_types = 0
            }
            BEGIN {
                n = split(wanted, list, " ")
                for (i = 1; i <= n; i++) { if (list[i] != "") want[list[i]] = 1 }
            }
            {
                line = $0
                stripped = line
                sub(/^[[:space:]]*/, "", stripped)
                if (stripped == "" || stripped ~ /^#/) next
                ind = indent_count(line)

                if (!in_groups) {
                    if (rtrim(line) ~ /^[[:space:]]*groups:[[:space:]]*$/) {
                        in_groups = 1
                        groups_base = ind
                        name_base = 0
                    }
                    next
                }
                if (ind <= groups_base) { close_group(); in_groups = 0; next }
                # The first key below `groups:` fixes the indentation of the
                # group names, so this does not assume a two-space step.
                if (name_base == 0) {
                    if (rtrim(line) ~ /:$/) {
                        name_base = ind
                        current = stripped
                        sub(/:$/, "", current)
                    }
                    next
                }
                if (ind == name_base) {
                    close_group()
                    if (rtrim(line) ~ /:$/) {
                        current = stripped
                        sub(/:$/, "", current)
                    }
                    next
                }
                if (ind < name_base) { close_group(); next }
                if (current == "") next
                if (stripped ~ /^update-types:/) {
                    in_types = 1
                    types_base = ind
                    types = types " " stripped
                    next
                }
                if (in_types) {
                    if (ind > types_base) { types = types " " stripped; next }
                    in_types = 0
                }
            }
            END {
                close_group()
                for (i = 1; i <= n; i++) {
                    if (list[i] != "" && !(list[i] in seen)) {
                        print "auto-merge group " list[i] ": not declared as a group in " config
                    }
                }
            }
        ' "$dependabot"
    )"

    if [[ -n "$report" ]]; then
        printf '%s\n' "$report"
        return 0
    fi
    return 1
}

require_file "$AUTOMERGE_WORKFLOW"
require_file "$CI_WORKFLOW"
require_file "$DEPENDABOT_CONFIG"
require_file "$PLAYWRIGHT_CONFIG"
require_file "$DOCKERFILE"
require_file "$E2E_DOCKERFILE"
require_file "$COMPOSE_FILE"
require_file "$PACKAGE_JSON"
require_file "$WAIT_FOR_MEILISEARCH"
require_file "$E2E_UP_SCRIPT"

workflow_files=()
while IFS= read -r workflow_file; do
    [[ -n "$workflow_file" ]] || continue
    workflow_files+=("$workflow_file")
done < <(
    find "$WORKFLOW_DIR" -maxdepth 1 -type f \( -name '*.yml' -o -name '*.yaml' \) -print | sort
)
((${#workflow_files[@]} > 0)) || fail 'no GitHub Actions workflows found'

# 1. Every external action is immutable (40-character commit SHA). Local
# actions are repository-controlled and are the only permitted non-SHA form.
for workflow in "${workflow_files[@]}"; do
    [[ -f "$workflow" ]] || fail "workflow disappeared while being checked: $workflow"

    while IFS= read -r action; do
        [[ -n "$action" ]] || continue
        action="${action#\"}"
        action="${action%\"}"
        [[ "$action" == ./* ]] && continue
        [[ "$action" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+@[0-9a-f]{40}$ ]] \
            || fail "action is not pinned to a full commit SHA in $workflow: $action"
    done < <(sed -nE 's/^[[:space:]]*(-[[:space:]]*)?uses:[[:space:]]*([^[:space:]#]+).*/\2/p' "$workflow")
done

# 2. Least-privilege permissions are explicit and scoped. Every permissions
# block is walked structurally, so a later job-level escalation cannot hide
# behind an earlier top-level `read`; `write-all` is rejected outright.
for workflow in "${workflow_files[@]}"; do
    grep -Eq '^[[:space:]]*permissions:' "$workflow" \
        || fail "workflow has no explicit permissions block: $workflow"

    if message="$(write_all_violation "$workflow")"; then
        fail "$message"
    fi
done

# CI is read-only: no block may grant any write scope.
ci_write_scopes="$(write_scopes "$CI_WORKFLOW")"
ci_write_scopes_oneline="$(printf '%s' "$ci_write_scopes" | tr '\n' ',')"
[[ -z "$ci_write_scopes" ]] \
    || fail "CI must not request a write scope (found: ${ci_write_scopes_oneline%,})"
# The top-level block must itself be the read-only one; a substring search would
# stay true even if a later job escalated above it.
ci_top_permissions="$(permissions_blocks "$CI_WORKFLOW" | head -n 2)"
[[ "$ci_top_permissions" == $'permissions:\n  contents: read' ]] \
    || fail 'CI must declare top-level permissions: contents: read'

for image_workflow in "$WORKFLOW_DIR/base-image.yml" "$WORKFLOW_DIR/e2e-image.yml" "$WORKFLOW_DIR/images.yml"; do
    require_file "$image_workflow"
    image_write_scopes="$(write_scopes "$image_workflow")"
    while IFS= read -r scope; do
        [[ -z "$scope" ]] && continue
        [[ "$scope" == 'packages' ]] \
            || fail "image workflow requests an unnecessary write scope (${scope}): $image_workflow"
    done <<<"$image_write_scopes"
    assert_contains "$image_workflow" '      contents: read' 'image workflow must read repository contents'
    [[ "$image_write_scopes" == 'packages' ]] \
        || fail "image workflow must grant exactly the packages: write scope: $image_workflow"
done

automerge_write_scopes="$(write_scopes "$AUTOMERGE_WORKFLOW")"
for required_scope in contents pull-requests; do
    grep -Fxq -- "$required_scope" <<<"$automerge_write_scopes" \
        || fail "automerge must grant ${required_scope}: write"
done
while IFS= read -r scope; do
    [[ -z "$scope" ]] && continue
    [[ "$scope" == 'contents' || "$scope" == 'pull-requests' ]] \
        || fail "automerge requests an unnecessary write scope (${scope})"
done <<<"$automerge_write_scopes"
assert_contains "$AUTOMERGE_WORKFLOW" '  checks: read' 'automerge needs checks read for the CI gate'
if permissions_blocks "$AUTOMERGE_WORKFLOW" | grep -Eq '^[[:space:]]*(actions|id-token|packages|deployments|security-events):'; then
    fail 'automerge requests an unnecessary actions/id-token/packages scope'
fi

# 3. Dependabot metadata is passed through env and never interpolated into the
# github-script source. The workflow also refuses skipped checks and stale
# duplicate runs.
assert_contains "$AUTOMERGE_WORKFLOW" '          UPDATE_TYPE: ${{ steps.metadata.outputs.update-type }}' \
    'Dependabot update type must be passed through env'
assert_contains "$AUTOMERGE_WORKFLOW" '          DEPENDENCY_GROUP: ${{ steps.metadata.outputs.dependency-group }}' \
    'Dependabot dependency group must be passed through env'
assert_contains "$AUTOMERGE_WORKFLOW" "            const updateType = process.env.UPDATE_TYPE || '';" \
    'github-script must read update type from process.env'
assert_contains "$AUTOMERGE_WORKFLOW" "            const dependencyGroup = process.env.DEPENDENCY_GROUP || '';" \
    'github-script must read dependency group from process.env'
assert_contains "$AUTOMERGE_WORKFLOW" "  if: github.actor == 'dependabot[bot]'" \
    'automerge must retain the Dependabot actor gate'

# 3b. The merge decision whitelists group NAMES, so the workflow and the
# Dependabot config have to agree: every name in SAFE_GROUPS must exist in
# dependabot.yml pinned to minor+patch. Nothing else connects the two files, and
# a whitelisted group that loses its update-types would widen the gate to major
# bumps while both files still look self-consistent. The probe reads the names
# out of the workflow rather than from a copy of the list kept here, so renaming
# or adding a whitelisted group cannot leave this check behind.
if message="$(safe_group_violation "$AUTOMERGE_WORKFLOW" "$DEPENDABOT_CONFIG")"; then
    fail "$message"
fi

wait_gate="$(
    awk '
        /- name: Wait for CI checks/ { in_gate = 1 }
        in_gate { print }
        in_gate && /- name: Checkout main/ { exit }
    ' "$AUTOMERGE_WORKFLOW"
)"
if ! grep -Fq -- "          check-name: 'CI gate (push)'" <<<"$wait_gate"; then
    fail 'automerge must wait for the exact push aggregate CI check'
fi
if grep -Fq -- "          check-name: 'CI gate'" <<<"$wait_gate"; then
    fail 'automerge must not use the ambiguous aggregate check name'
fi
if ! grep -Fq -- '          checks-discovery-timeout: 2100' <<<"$wait_gate"; then
    fail 'automerge check discovery must allow the 25-minute CI budget plus headroom'
fi
if grep -Eq '^[[:space:]]*check-regexp:' <<<"$wait_gate"; then
    fail 'automerge must not use a subset regex for the CI gate'
fi
if grep -Eq '^[[:space:]]*timeout:' <<<"$wait_gate"; then
    fail 'wait-on-check must not rely on an unsupported generic timeout input'
fi
if grep -Eq '^[[:space:]]*fail-on-no-checks:[[:space:]]*true' <<<"$wait_gate" \
    && ! grep -Eq '^[[:space:]]*check-name:[[:space:]]*.+' <<<"$wait_gate"; then
    fail 'fail-on-no-checks is ineffective without the exact check-name filter'
fi

# checks-discovery-timeout is only a discovery bound. The automerge job also
# needs a hard total bound: 25m CI + 35m discovery + 5m checkout/merge buffer.
automerge_job="$(
    awk '
        /^  automerge:[[:space:]]*$/ { in_job = 1 }
        in_job && /^  [[:alnum:]_-]+:[[:space:]]*$/ && $0 !~ /^  automerge:/ { exit }
        in_job { print }
    ' "$AUTOMERGE_WORKFLOW"
)"
[[ -n "$automerge_job" ]] || fail 'automerge must define a total job timeout'
automerge_timeout_minutes="$(
    awk '/^[[:space:]]+timeout-minutes:[[:space:]]*[0-9]+[[:space:]]*$/ { print $2; exit }' <<<"$automerge_job"
)"
[[ "$automerge_timeout_minutes" =~ ^[0-9]+$ ]] || fail 'automerge timeout-minutes must be a positive integer'
if (( automerge_timeout_minutes < 65 )); then
    fail 'automerge total timeout must cover 25m CI + 35m discovery + 5m merge buffer'
fi
if grep -Eq '^[[:space:]]+timeout:' <<<"$automerge_job"; then
    fail 'automerge must use job-level timeout-minutes, not an unsupported step timeout input'
fi

frontend_ci_job="$(
    awk '
        /^  frontend:[[:space:]]*$/ { in_job = 1 }
        in_job && /^  [[:alnum:]_-]+:[[:space:]]*$/ && $0 !~ /^  frontend:/ { exit }
        in_job { print }
    ' "$CI_WORKFLOW"
)"
[[ -n "$frontend_ci_job" ]] || fail 'CI must define the frontend job'
assert_contains_text "$frontend_ci_job" '        run: sh ../scripts/gates.sh full frontend' \
    'frontend CI must invoke the grouped frontend gate'
assert_contains "$ROOT_DIR/scripts/gates.sh" 'pnpm lint:e2e' \
    'frontend CI must lint the Playwright E2E sources'
assert_contains "$ROOT_DIR/scripts/gates.sh" \
    'pnpm exec tsc -p tsconfig.tests.json --noEmit --pretty false' \
    'frontend CI must type-check the E2E-inclusive test sources'

e2e_ci_job="$(
    awk '
        /^  e2e:[[:space:]]*$/ { in_job = 1 }
        in_job && /^  [[:alnum:]_-]+:[[:space:]]*$/ && $0 !~ /^  e2e:/ { exit }
        in_job { print }
    ' "$CI_WORKFLOW"
)"
[[ -n "$e2e_ci_job" ]] || fail 'CI must define the E2E job'
# A security gate is real only while the security-contract job executes it;
# an unwired script is dead coverage (TST-2).
security_contract_job="$(
    awk '
        /^  security-contract:[[:space:]]*$/ { in_job = 1 }
        in_job && /^  [[:alnum:]_-]+:[[:space:]]*$/ && $0 !~ /^  security-contract:/ { exit }
        in_job { print }
    ' "$CI_WORKFLOW"
)"
[[ -n "$security_contract_job" ]] || fail 'CI must define the security-contract job'
assert_contains_text "$security_contract_job" '        run: sh scripts/gates.sh full security' \
    'the security-contract job must invoke the grouped security gate'
for contract_step in \
    'bash tests/infrastructure/ci-security-contract.sh' \
    'bash tests/infrastructure/verify-image-nonroot.sh' \
    'bash tests/infrastructure/verify-image-freshness.sh' \
    'bash tests/infrastructure/image-pin-freshness-regression.sh'; do
    assert_contains "$ROOT_DIR/scripts/gates.sh" "$contract_step" \
        "the grouped security gate must run $contract_step"
done
# One CI run per head SHA: the authoritative push run covers same-repo PRs,
# and PR-side jobs run only when the head repository differs from this
# repository (fork PRs, including when this repository itself is a fork) or
# `resolve-ci-scope` found no push workflow run for that head SHA (docs-only
# follow-up push skipped by the push path filter; fail closed on API error).
# Enumerate every worker job dynamically so a newly added job cannot bypass
# the shared guard; `ci-gate` has its own `always()` aggregate guard below.
ci_jobs="$(ci_job_names "$CI_WORKFLOW")"
[[ -n "$ci_jobs" ]] || fail 'CI must define jobs'
if [[ -n "$(unguarded_ci_jobs "$CI_WORKFLOW")" ]]; then
    fail "CI worker jobs lack the shared single-run guard: $(unguarded_ci_jobs "$CI_WORKFLOW" | tr '\n' ' ')"
fi
for ci_job in $ci_jobs; do
    if grep -Fq 'github.actor' <<<"$(ci_job_block "$CI_WORKFLOW" "$ci_job")"; then
        fail "job $ci_job must not depend on actor identity; all same-repository PR-side runs skip"
    fi
done
scope_job="$(ci_job_block "$CI_WORKFLOW" 'resolve-ci-scope')"
[[ -n "$scope_job" ]] || fail 'CI must define the fail-closed resolve-ci-scope job'
[[ "$(ci_job_field "$CI_WORKFLOW" 'resolve-ci-scope' 'if')" == "\${{ github.event_name == 'pull_request' }}" ]] \
    || fail 'resolve-ci-scope must run on pull_request events only'
assert_contains_text "$scope_job" 'actions/runs?event=push&head_sha=$HEAD_SHA' \
    'resolve-ci-scope must look up push workflow runs for the exact head SHA'
for scope_probe in 'max_attempts=12' 'sleep 5'; do
    assert_contains_text "$scope_job" "$scope_probe" \
        "resolve-ci-scope must bound its push-run visibility polling ($scope_probe)"
done
assert_contains_text "$scope_job" '[ "$HEAD_REPO" != "$GITHUB_REPOSITORY" ]' \
    'resolve-ci-scope must short-circuit fork PRs before querying the Actions API'
if diagnostic="$(resolver_violation "$CI_WORKFLOW")"; then
    fail "$diagnostic"
fi
assert_contains_text "$scope_job" '      actions: read' \
    'resolve-ci-scope needs read access to Actions runs'

# Meilisearch readiness is deliberately bounded at every call site. The helper
# owns the maximums; CI and the local E2E harness pass the documented 60/2/1
# total/request/poll-second contract rather than relying on an unbounded wait.
if [[ "$(grep -Fc -- 'run: bash scripts/wait-for-meilisearch.sh' "$CI_WORKFLOW" || true)" -ne 2 ]]; then
    fail 'backend PHPUnit and E2E CI must each invoke the bounded Meilisearch wait'
fi
for ci_meili_timeout in \
    'MEILISEARCH_READY_TIMEOUT_SECONDS: "60"' \
    'MEILISEARCH_REQUEST_TIMEOUT_SECONDS: "2"' \
    'MEILISEARCH_READY_POLL_SECONDS: "1"'; do
    if [[ "$(grep -Fc -- "$ci_meili_timeout" "$CI_WORKFLOW" || true)" -ne 2 ]]; then
        fail "both CI Meilisearch wait call sites must set $ci_meili_timeout"
    fi
done
assert_contains "$CI_WORKFLOW" '          MEILISEARCH_HEALTH_URL: http://127.0.0.1:7701/health' \
    'backend CI Meilisearch wait must use the host-network health endpoint'
assert_contains "$CI_WORKFLOW" '          MEILISEARCH_HEALTH_URL: http://meilisearch:7700/health' \
    'E2E CI Meilisearch wait must use the service health endpoint'

assert_contains "$WAIT_FOR_MEILISEARCH" 'readonly MAX_TIMEOUT_SECONDS=300' \
    'Meilisearch total wait must remain bounded to 300 seconds'
assert_contains "$WAIT_FOR_MEILISEARCH" 'readonly MAX_POLL_SECONDS=30' \
    'Meilisearch retry interval must remain bounded to 30 seconds'
assert_contains "$WAIT_FOR_MEILISEARCH" 'readonly MAX_REQUEST_TIMEOUT_SECONDS=30' \
    'Meilisearch request timeout must remain bounded to 30 seconds'
assert_contains "$WAIT_FOR_MEILISEARCH" \
    'validate_positive_integer MEILISEARCH_READY_TIMEOUT_SECONDS "$timeout_seconds" "$MAX_TIMEOUT_SECONDS"' \
    'Meilisearch total timeout must be validated against its bound'
assert_contains "$WAIT_FOR_MEILISEARCH" \
    'validate_positive_integer MEILISEARCH_READY_POLL_SECONDS "$poll_seconds" "$MAX_POLL_SECONDS"' \
    'Meilisearch retry interval must be validated against its bound'
assert_contains "$WAIT_FOR_MEILISEARCH" \
    'validate_positive_integer MEILISEARCH_REQUEST_TIMEOUT_SECONDS "$request_timeout_seconds" "$MAX_REQUEST_TIMEOUT_SECONDS"' \
    'Meilisearch request timeout must be validated against its bound'

assert_contains "$E2E_UP_SCRIPT" \
    'readonly E2E_MEILISEARCH_READY_TIMEOUT_SECONDS="${E2E_MEILISEARCH_READY_TIMEOUT_SECONDS:-60}"' \
    'local E2E harness must default to a 60-second Meilisearch wait'
assert_contains "$E2E_UP_SCRIPT" \
    'readonly E2E_MEILISEARCH_REQUEST_TIMEOUT_SECONDS="${E2E_MEILISEARCH_REQUEST_TIMEOUT_SECONDS:-2}"' \
    'local E2E harness must default to a 2-second Meilisearch request timeout'
assert_contains "$E2E_UP_SCRIPT" \
    'readonly E2E_MEILISEARCH_READY_POLL_SECONDS="${E2E_MEILISEARCH_READY_POLL_SECONDS:-1}"' \
    'local E2E harness must default to a 1-second Meilisearch poll interval'
assert_contains "$E2E_UP_SCRIPT" \
    '    MEILISEARCH_READY_TIMEOUT_SECONDS="$E2E_MEILISEARCH_READY_TIMEOUT_SECONDS" \' \
    'local E2E harness must pass its bounded total Meilisearch timeout'
assert_contains "$E2E_UP_SCRIPT" \
    '    MEILISEARCH_REQUEST_TIMEOUT_SECONDS="$E2E_MEILISEARCH_REQUEST_TIMEOUT_SECONDS" \' \
    'local E2E harness must pass its bounded Meilisearch request timeout'
assert_contains "$E2E_UP_SCRIPT" \
    '    MEILISEARCH_READY_POLL_SECONDS="$E2E_MEILISEARCH_READY_POLL_SECONDS" \' \
    'local E2E harness must pass its bounded Meilisearch poll interval'
assert_contains "$E2E_UP_SCRIPT" \
    '    bash "$ROOT/scripts/wait-for-meilisearch.sh"; then' \
    'local E2E harness must invoke the bounded Meilisearch wait helper'

ci_gate_job="$(
    awk '
        /^  ci-gate:[[:space:]]*$/ { in_gate = 1 }
        in_gate && /^  [[:alnum:]_-]+:[[:space:]]*$/ && $0 !~ /^  ci-gate:/ { exit }
        in_gate { print }
    ' "$CI_WORKFLOW"
)"
[[ -n "$ci_gate_job" ]] || fail 'CI must define the required ci-gate job'
assert_contains_text "$ci_gate_job" '    name: CI gate (${{ github.event_name }})' \
    'CI gate must expose distinct push and pull_request aggregate names'
[[ "$(ci_job_field "$CI_WORKFLOW" 'ci-gate' 'if')" == \
    "\${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || !(needs.resolve-ci-scope.result == 'success' && needs.resolve-ci-scope.outputs.run_jobs == 'false')))) }}" ]] \
    || fail 'CI gate must stay fail-closed for push, fork PRs, missing push runs and resolver failures'
ci_job_needs_has "$CI_WORKFLOW" 'ci-gate' 'resolve-ci-scope' \
    || fail 'CI gate must depend on the fail-closed scope resolver'
assert_contains_text "$ci_gate_job" '    needs:' \
    'CI gate must retain its dependency aggregate'
assert_contains "$CI_WORKFLOW" '  push:' 'CI must retain the authoritative push aggregate'
assert_contains "$CI_WORKFLOW" '  pull_request:' 'CI must retain the fork pull-request aggregate'

# The pinned prod image runs as `USER www-data` (uid 1000) and both test jobs
# bind-mount the runner-owned workspace. Without an explicit root override the
# jobs cannot write .env, storage/logs or vendor/, and they die before any test
# runs — which is exactly how the backend job failed after the image went
# public. This only relaxes the throwaway CI test container; the non-root
# guarantee for the deployed artifact stays in deployment/Dockerfile, the
# compose `user:` directive and verify-image-nonroot.sh.
assert_contains "$CI_WORKFLOW" '      options: --user root' \
    'The e2e container job must override the non-root image user, or checkout and pnpm install fail on the mounted workspace'
assert_contains "$CI_WORKFLOW" '            --user root \' \
    'The backend php container must override the non-root image user, or composer install and artisan key:generate fail on the mounted workspace'
ci_gate_needs="$(
    awk '
        /^[[:space:]]+needs:[[:space:]]*$/ { in_needs = 1; next }
        in_needs && /^[[:space:]]*-[[:space:]]+/ { print; next }
        in_needs { exit }
    ' <<<"$ci_gate_job"
)"
for required_job in security-contract ratchet backend frontend e2e; do
    if ! grep -Eq "^[[:space:]]*-[[:space:]]+${required_job}[[:space:]]*$" <<<"$ci_gate_needs"; then
        fail "CI gate must need $required_job"
    fi
done
for result_mapping in \
    'SECURITY_CONTRACT_RESULT: ${{ needs.security-contract.result }}' \
    'RATCHET_RESULT: ${{ needs.ratchet.result }}' \
    'BACKEND_RESULT: ${{ needs.backend.result }}' \
    'FRONTEND_RESULT: ${{ needs.frontend.result }}' \
    'E2E_RESULT: ${{ needs.e2e.result }}'; do
    assert_contains_text "$ci_gate_job" "          $result_mapping" \
        "CI gate must expose the required result for ${result_mapping%%:*}"
done
for result_assertion in \
    '[[ "$SECURITY_CONTRACT_RESULT" == "success" ]]' \
    '[[ "$RATCHET_RESULT" == "success" ]]' \
    '[[ "$BACKEND_RESULT" == "success" ]]' \
    '[[ "$FRONTEND_RESULT" == "success" ]]' \
    '[[ "$E2E_RESULT" == "success" ]]'; do
    assert_contains_text "$ci_gate_job" "          $result_assertion" \
        'CI gate must fail unless every required job result is success'
done

automerge_script="$(
    awk '
        /^[[:space:]]*script:[[:space:]]*\|/ { in_script = 1; next }
        in_script && /^[[:space:]]*#/ { exit }
        in_script { print }
    ' "$AUTOMERGE_WORKFLOW"
)"
if grep -Fq -- '${{' <<<"$automerge_script"; then
    fail 'automerge github-script contains a GitHub expression interpolation'
fi
if grep -Fq -- 'steps.metadata.outputs' <<<"$automerge_script"; then
    fail 'automerge github-script directly reads untrusted metadata outputs'
fi
assert_contains "$AUTOMERGE_WORKFLOW" '          allowed-conclusions: success' \
    'automerge must allow successful checks only'
assert_not_contains "$AUTOMERGE_WORKFLOW" 'allowed-conclusions: success,skipped' \
    'automerge must not allow skipped checks'
assert_contains "$AUTOMERGE_WORKFLOW" '          fail-on-no-checks: true' \
    'automerge must fail closed when checks are missing'
assert_contains "$AUTOMERGE_WORKFLOW" '          wait-for-duplicates: true' \
    'automerge must not hide failed duplicate checks'
automerge_checkout="$(
    awk '
        /- name: Checkout main/ { in_checkout = 1 }
        in_checkout { print }
        in_checkout && /- name: Merge Dependabot PR/ { exit }
    ' "$AUTOMERGE_WORKFLOW"
)"
if grep -Eq 'ref:[[:space:]]+\$\{\{[[:space:]]*github\.event\.pull_request\.head' <<<"$automerge_checkout"; then
    fail 'automerge must not check out the untrusted pull-request ref'
fi
assert_contains "$AUTOMERGE_WORKFLOW" '          ref: main' 'automerge checkout must stay on main'

# 4. No workflow may declare an artifact upload or a Playwright artifact path,
# and no `run:` block may interpolate github.event directly (untrusted metadata
# must go through env). Detection is structural: any indentation, any artifact
# action, quoted or unquoted paths.
for workflow in "${workflow_files[@]}"; do
    if message="$(artifact_upload_violation "$workflow")"; then
        fail "$message"
    fi
    if message="$(artifact_path_violation "$workflow")"; then
        fail "$message"
    fi
    if message="$(run_block_violation "$workflow")"; then
        fail "$message"
    fi
done
if grep -R -Eq -- '--reporter[=[:space:]]+[^[:space:]]*html|--reporter[=[:space:]]+list,html' "$WORKFLOW_DIR"; then
    fail 'CI enables the Playwright HTML reporter'
fi
if grep -R -Eq -- 'PW_TRACE[[:space:]]*=[[:space:]]*1' "$WORKFLOW_DIR"; then
    fail 'CI enables Playwright tracing'
fi

# 4b. Synthetic fixtures prove the probes above actually fail closed: a vacuum
# guard looks green while enforcing nothing. Each bad fixture MUST be rejected,
# and the clean fixture MUST pass so a probe is not trivially always-failing.
fixture_dir="$TMP_ROOT/fixtures"
mkdir -p "$fixture_dir"

cat > "$fixture_dir/write-all.yml" <<'YAML'
name: fixture
on: push
permissions: write-all
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
YAML
if ! write_all_violation "$fixture_dir/write-all.yml" >/dev/null; then
    fail 'the write-all fixture was not rejected by the permission probe'
fi

cat > "$fixture_dir/job-escalation.yml" <<'YAML'
name: fixture
on: push
permissions:
  contents: read
jobs:
  probe:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - run: echo ok
YAML
if [[ -z "$(write_scopes "$fixture_dir/job-escalation.yml")" ]]; then
    fail 'the per-job write escalation fixture was not rejected by the permission probe'
fi

cat > "$fixture_dir/artifact-upload.yml" <<'YAML'
name: fixture
on: push
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/upload-artifact@0123456789012345678901234567890123456789
        with:
          path: "test-results/"
YAML
if ! artifact_upload_violation "$fixture_dir/artifact-upload.yml" >/dev/null; then
    fail 'the artifact-upload fixture was not rejected'
fi
if ! artifact_path_violation "$fixture_dir/artifact-upload.yml" >/dev/null; then
    fail 'the quoted artifact-path fixture was not rejected'
fi

cat > "$fixture_dir/run-event.yml" <<'YAML'
name: fixture
on: pull_request
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - run: 'echo "${{ github.event.pull_request.number }}"'
YAML
if ! run_block_violation "$fixture_dir/run-event.yml" >/dev/null; then
    fail 'the github.event run-block fixture was not rejected'
fi

cat > "$fixture_dir/clean.yml" <<'YAML'
name: fixture
on: pull_request
permissions:
  contents: read
jobs:
  probe:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - run: 'echo "${{ github.event_name }}"'
YAML
if write_all_violation "$fixture_dir/clean.yml" >/dev/null \
    || [[ -n "$(write_scopes "$fixture_dir/clean.yml")" ]] \
    || artifact_upload_violation "$fixture_dir/clean.yml" >/dev/null \
    || artifact_path_violation "$fixture_dir/clean.yml" >/dev/null \
    || run_block_violation "$fixture_dir/clean.yml" >/dev/null; then
    fail 'the clean fixture was rejected by a contract probe'
fi

# The single-run guard probe must enumerate quoted YAML job keys and trailing
# comments (valid YAML, round-2 finding), and must reject an unguarded job.
cat > "$fixture_dir/job-guards.yml" <<'YAML'
name: fixture
on:
  pull_request:
jobs:
  'lint': # frontend checks
    needs: resolve-ci-scope
    if: ${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || !(needs.resolve-ci-scope.result == 'success' && needs.resolve-ci-scope.outputs.run_jobs == 'false')))) }}
    runs-on: ubuntu-latest
    steps:
      - run: echo guarded
  "build":
    runs-on: ubuntu-latest
    steps:
      - run: echo unguarded
YAML
job_names="$(ci_job_names "$fixture_dir/job-guards.yml")"
grep -Fxq 'lint' <<<"$job_names" || fail 'job enumeration missed a single-quoted key with a trailing comment'
grep -Fxq 'build' <<<"$job_names" || fail 'job enumeration missed a double-quoted key'
if [[ "$(unguarded_ci_jobs "$fixture_dir/job-guards.yml" | tr '\n' ' ')" != 'build ' ]]; then
    fail 'the unguarded quoted job was not detected by the single-run guard probe'
fi
cat > "$fixture_dir/job-guards-clean.yml" <<'YAML'
name: fixture
on:
  pull_request:
jobs:
  'lint': # frontend checks
    needs: resolve-ci-scope
    if: ${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || !(needs.resolve-ci-scope.result == 'success' && needs.resolve-ci-scope.outputs.run_jobs == 'false')))) }}
    runs-on: ubuntu-latest
    steps:
      - run: echo guarded
YAML
if [[ -n "$(unguarded_ci_jobs "$fixture_dir/job-guards-clean.yml")" ]]; then
    fail 'the guarded quoted job was rejected by the single-run guard probe'
fi
cat > "$fixture_dir/job-guards-lookalike.yml" <<'YAML'
name: fixture
on: pull_request
jobs:
  'lint': # frontend checks
    needs: resolve-ci-scope
    # if: ${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || needs.resolve-ci-scope.outputs.run_jobs == 'true'))) }}
    runs-on: ubuntu-latest
    steps:
      - run: |
          echo "    if: \${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || needs.resolve-ci-scope.outputs.run_jobs == 'true'))) }}"
YAML
if [[ "$(unguarded_ci_jobs "$fixture_dir/job-guards-lookalike.yml" | tr '\n' ' ')" != 'lint ' ]]; then
    fail 'the commented/nested guard lookalike was not rejected by the single-run guard probe'
fi
guard_line="if: \${{ always() && (github.event_name == 'push' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name != github.repository || !(needs.resolve-ci-scope.result == 'success' && needs.resolve-ci-scope.outputs.run_jobs == 'false')))) }}"
cat > "$fixture_dir/job-guards-inline.yml" <<'YAML'
name: fixture
on: pull_request
jobs:
  'inline': # flow-list needs and trailing comment on if
    needs: [resolve-ci-scope, backend] # comment
    __GUARD__ # trailing note
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
  'comment-false':
    needs: backend # resolve-ci-scope
    __GUARD__
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
  'substring-false':
    needs: [resolve-ci-scope-extra]
    __GUARD__
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
YAML
sed -i "s@__GUARD__@${guard_line//&/\\&}@" "$fixture_dir/job-guards-inline.yml"
if [[ "$(unguarded_ci_jobs "$fixture_dir/job-guards-inline.yml" | tr '\n' ' ')" != 'comment-false substring-false ' ]]; then
    fail 'the exact-token needs guard probe did not accept inline lists/comments and reject lookalikes'
fi
# The resolver probe must ignore shell comments and statement ordering: a
# commented copy of the fork guard / found-run output cannot satisfy it, and
# an executable fork guard placed after the API call must be rejected.
{
    printf 'name: fixture\non: pull_request\njobs:\n  resolve-ci-scope:\n'
    ci_job_block "$CI_WORKFLOW" 'resolve-ci-scope'
} > "$fixture_dir/resolver-clean.yml"
if resolver_violation "$fixture_dir/resolver-clean.yml"; then
    fail 'the clean resolver fixture was rejected'
fi
sed \
    -e 's@^          if \[ "\$HEAD_REPO" != "\$GITHUB_REPOSITORY" \]; then@          # if [ "$HEAD_REPO" != "$GITHUB_REPOSITORY" ]; then@' \
    -e 's@^              echo "run_jobs=false" >> "\$GITHUB_OUTPUT"@              # echo "run_jobs=false" >> "$GITHUB_OUTPUT"@' \
    "$fixture_dir/resolver-clean.yml" > "$fixture_dir/resolver-comment-copy.yml"
if ! resolver_violation "$fixture_dir/resolver-comment-copy.yml" >/dev/null; then
    fail 'commented copies of the resolver guards were not rejected'
fi
awk '
    /^          if \[ "\$HEAD_REPO" != "\$GITHUB_REPOSITORY" \]; then/ { fork = $0; next }
    { print }
    /^            if ! count="\$\(gh api "/ { print fork }
' "$fixture_dir/resolver-clean.yml" > "$fixture_dir/resolver-reordered.yml"
if ! resolver_violation "$fixture_dir/resolver-reordered.yml" >/dev/null; then
    fail 'the reordered fork short-circuit was not rejected'
fi
awk '
    /^            if ! count="\$\(gh api "/ {
        print "      - name: Second step"
        print "        run: |"
    }
    { print }
' "$fixture_dir/resolver-clean.yml" > "$fixture_dir/resolver-split-steps.yml"
if ! resolver_violation "$fixture_dir/resolver-split-steps.yml" >/dev/null; then
    fail 'fork short-circuit and API call split across steps were not rejected'
fi
awk '
    /^              echo "run_jobs=false" >> "\$GITHUB_OUTPUT"$/ { false_line = $0; next }
    /^            if \[ "\$count" != '\''0'\'' \]; then/ { found = 1 }
    /^              exit 0$/ && found && !done { print; print false_line; done = 1; next }
    { print }
' "$fixture_dir/resolver-clean.yml" > "$fixture_dir/resolver-unreachable-false.yml"
if ! resolver_violation "$fixture_dir/resolver-unreachable-false.yml" >/dev/null; then
    fail 'an unreachable run_jobs=false after exit 0 was not rejected'
fi

# The Turnstile pairing probe must reject both a drifted pair and a harness that
# stopped declaring the key, and must accept a matching pair. Without the drift
# fixture the extraction could silently match nothing and the guard would pass
# vacuously.
cat > "$fixture_dir/turnstile-pair.config.ts" <<'TS'
const TURSTILE_DUMMY_SITE_KEY = '1x00000000000000000000AA';
TS
cat > "$fixture_dir/turnstile-drift.config.ts" <<'TS'
const TURSTILE_DUMMY_SITE_KEY = '1x00000000000000000000BB';
TS
cat > "$fixture_dir/turnstile-missing.config.ts" <<'TS'
const isCi = process.env.CI === 'true';
TS
cat > "$fixture_dir/turnstile-pair.e2e-up.sh" <<'SH'
readonly E2E_TURNSTILE_SITE_KEY="1x00000000000000000000AA"
SH
if ! turnstile_pair_violation "$fixture_dir/turnstile-drift.config.ts" "$fixture_dir/turnstile-pair.e2e-up.sh" >/dev/null; then
    fail 'the Turnstile site-key drift fixture was not rejected by the pairing probe'
fi
if ! turnstile_pair_violation "$fixture_dir/turnstile-missing.config.ts" "$fixture_dir/turnstile-pair.e2e-up.sh" >/dev/null; then
    fail 'the missing Turnstile site-key fixture was not rejected by the pairing probe'
fi
if turnstile_pair_violation "$fixture_dir/turnstile-pair.config.ts" "$fixture_dir/turnstile-pair.e2e-up.sh" >/dev/null; then
    fail 'the matching Turnstile fixture was rejected by the pairing probe'
fi

# The SAFE_GROUPS probe couples two files, so it needs fixtures on both sides:
# a whitelisted name the Dependabot config does not pin, and a workflow that
# stopped declaring the list. The clean and block-list fixtures must pass, or a
# probe that rejects everything would look like coverage.
cat > "$fixture_dir/safe-groups.yml" <<'YAML'
name: fixture
on: pull_request_target
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/github-script@0123456789012345678901234567890123456789
        with:
          script: |
            const SAFE_GROUPS = ['minor-and-patch', 'minor-and-patch-security'];
YAML
cat > "$fixture_dir/safe-groups-absent.yml" <<'YAML'
name: fixture
on: pull_request_target
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
YAML
# A commented-out copy of the declaration must not be read as if it were code:
# the probe would then trust a whitelist that is not in effect and would accept
# the real, wider one. The real list here names a group the Dependabot fixture
# does not pin, so only the shadowing name being harmless can make this pass.
cat > "$fixture_dir/safe-groups-shadowed.yml" <<'YAML'
name: fixture
on: pull_request_target
jobs:
  probe:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/github-script@0123456789012345678901234567890123456789
        with:
          script: |
            // const SAFE_GROUPS = ['minor-and-patch'];
            const SAFE_GROUPS = ['minor-and-patch', 'risky-group'];
YAML
cat > "$fixture_dir/dependabot-clean.yml" <<'YAML'
version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    groups:
      minor-and-patch:
        applies-to: version-updates
        update-types: ["minor", "patch"]
      minor-and-patch-security:
        applies-to: security-updates
        update-types: ["minor", "patch"]
YAML
cat > "$fixture_dir/dependabot-block-list.yml" <<'YAML'
version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    groups:
      minor-and-patch:
        applies-to: version-updates
        update-types:
          - "minor"
          - "patch"
      minor-and-patch-security:
        applies-to: security-updates
        update-types:
          - "minor"
          - "patch"
YAML
cat > "$fixture_dir/dependabot-missing-group.yml" <<'YAML'
version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    groups:
      minor-and-patch:
        applies-to: version-updates
        update-types: ["minor", "patch"]
YAML
cat > "$fixture_dir/dependabot-no-update-types.yml" <<'YAML'
version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    groups:
      minor-and-patch:
        applies-to: version-updates
        update-types: ["minor", "patch"]
      minor-and-patch-security:
        applies-to: security-updates
        patterns: ["*"]
YAML
cat > "$fixture_dir/dependabot-major.yml" <<'YAML'
version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    groups:
      minor-and-patch:
        applies-to: version-updates
        update-types: ["minor", "patch"]
      minor-and-patch-security:
        applies-to: security-updates
        update-types: ["minor", "patch", "major"]
YAML
if safe_group_violation "$fixture_dir/safe-groups.yml" "$fixture_dir/dependabot-clean.yml" >/dev/null; then
    fail 'the pinned SAFE_GROUPS fixture was rejected by the auto-merge group probe'
fi
if safe_group_violation "$fixture_dir/safe-groups.yml" "$fixture_dir/dependabot-block-list.yml" >/dev/null; then
    fail 'the block-list update-types fixture was rejected by the auto-merge group probe'
fi
for unpinned_fixture in dependabot-missing-group dependabot-no-update-types dependabot-major; do
    if ! safe_group_violation "$fixture_dir/safe-groups.yml" "$fixture_dir/$unpinned_fixture.yml" >/dev/null; then
        fail "the $unpinned_fixture fixture was not rejected by the auto-merge group probe"
    fi
done
if ! safe_group_violation "$fixture_dir/safe-groups-absent.yml" "$fixture_dir/dependabot-clean.yml" >/dev/null; then
    fail 'the absent SAFE_GROUPS fixture was not rejected by the auto-merge group probe'
fi
if ! safe_group_violation "$fixture_dir/safe-groups-shadowed.yml" "$fixture_dir/dependabot-clean.yml" >/dev/null; then
    fail 'the shadowed SAFE_GROUPS fixture was not rejected by the auto-merge group probe'
fi

workflow_code="$TMP_ROOT/workflow-code"
: >"$workflow_code"
for workflow in "${workflow_files[@]}"; do
    workflow_code_lines "$workflow" >>"$workflow_code"
done
if grep -Eiq '(^|[[:space:]])(md5sum|sha1sum|printenv|fingerprint|set[[:space:]]+-x)([[:space:]]|$)' "$workflow_code"; then
    fail 'CI contains a key-fingerprint/debug-logging command'
fi
if grep -Eiq '(^|[[:space:]])(echo|printf).*(APP_KEY|JWT_SECRET|ADMIN_PASSWORD|AI_API_KEY|MAKE_API_KEY).*(\$\{|\$)' "$workflow_code"; then
    fail 'CI may echo an interpolated secret value'
fi

assert_contains "$PLAYWRIGHT_CONFIG" "const isCi = process.env.CI === 'true' || process.env.CI === '1';" \
    'Playwright config must detect GitHub CI explicitly'
assert_contains "$PLAYWRIGHT_CONFIG" '    timeout: 120000,' \
    'Playwright per-test budget must remain bounded at 120 seconds'
assert_contains "$PLAYWRIGHT_CONFIG" '    globalTimeout: 1500000,' \
    'Playwright CI whole-run budget must remain bounded at 25 minutes'
assert_contains "$PLAYWRIGHT_CONFIG" "reporter: isCi ? [['list']] : [['html', {open: 'never'}]]," \
    'Playwright must select only the list reporter in CI'
assert_contains "$PLAYWRIGHT_CONFIG" "outputDir: isCi ? '/tmp/portal-playwright-results' : 'test-results'," \
    'Playwright CI output must stay outside the checkout'
assert_contains "$PLAYWRIGHT_CONFIG" "preserveOutput: isCi ? 'never' : 'always'," \
    'Playwright must discard CI output'
assert_contains "$PLAYWRIGHT_CONFIG" "trace: isCi ? 'off' : process.env.PW_TRACE === '1' ? 'on-first-retry' : 'off'," \
    'Playwright tracing must be disabled in CI'
assert_contains "$PLAYWRIGHT_CONFIG" "        screenshot: 'off'," \
    'Playwright screenshots must be disabled'
assert_contains "$PLAYWRIGHT_CONFIG" "        video: 'off'," \
    'Playwright video must be disabled'
assert_contains "$CI_WORKFLOW" '          CI: "1"' \
    'the E2E step must explicitly identify CI mode'

# 4c. The Turnstile dummy key pair must stay paired across both harnesses and
# pinned to Cloudflare's documented always-pass values. The cross-file comparison
# catches drift; the exact literals below additionally prevent both copies from
# being changed together into something that is not the dummy pair at all.
if message="$(turnstile_pair_violation "$PLAYWRIGHT_CONFIG" "$E2E_UP_SCRIPT")"; then
    fail "$message"
fi
assert_contains "$PLAYWRIGHT_CONFIG" \
    "const TURSTILE_DUMMY_SITE_KEY = '1x00000000000000000000AA';" \
    'the Playwright config must keep Cloudflare'"'"'s documented always-pass dummy site key'
assert_contains "$E2E_UP_SCRIPT" \
    'readonly E2E_TURNSTILE_SITE_KEY="1x00000000000000000000AA"' \
    'the local E2E harness must keep the same dummy site key the Playwright config injects'
assert_contains "$E2E_UP_SCRIPT" \
    'readonly E2E_TURNSTILE_SECRET="1x0000000000000000000000000000000AA"' \
    'the local E2E harness must keep the dummy secret that belongs to the dummy site key'

# 5. Runtime and image references are immutable. This checks syntax and the
# repository's declared policy; it does not contact registries or prove that a
# published digest is fresh or currently pullable.
config_files=(
    "$DOCKERFILE"
    "$E2E_DOCKERFILE"
    "$COMPOSE_FILE"
    "$ROOT_DIR/docker-compose.local.yml"
    "$ROOT_DIR/docker-compose.test.yml"
)
for file in "${config_files[@]}"; do
    require_file "$file"
    while IFS= read -r line; do
        stripped="${line#"${line%%[![:space:]]*}"}"
        [[ "$stripped" == \#* ]] && continue

        if [[ "$line" =~ ^[[:space:]]*(image:[[:space:]]|FROM[[:space:]]|COPY[[:space:]]+--from=) ]]; then
            # P1-M37 (see features/infrastructure/29-production-operations-runbook.md):
            # Image werden auf Minor-Tags gepinnt, nicht auf @sha256-Digests. Ein
            # Digest gefror den Stand und liess jeden Bugfix im Release-Zweig aus;
            # ein expliziter Tag holt Bugfixes automatisch und springt nie auf eine
            # neue Minor-Version.
            # Der unvermeidbare Nachteil — ein Tag kann sich unter den Fussen
            # verschieben — wird von verify-image-freshness.sh (INFRA-10) und
            # verify-image-nonroot.sh aufgefangen, die genau diesen Tag
            # aufloesen. Dieser Gate prueft deshalb die Tag-Form, nicht Digest.
            reference="${line#*FROM }"
            reference="${reference#*--from=}"
            reference="${reference#*image: }"
            reference="${reference%%[[:space:]]*}"
            [[ "$reference" == *:* || "$reference" == *@* ]] \
                || fail "image reference carries no explicit tag in $file: $line"
            if [[ "$reference" == *:latest ]] || [[ "$reference" == *:latest@* ]]; then
                fail "image reference uses the mutable 'latest' tag in $file: $line"
            fi
        elif [[ "$line" =~ (ghcr\.io/|getmeili/|axllent/|mariadb:|composer:|php:) ]] \
            && [[ "$line" != *"@sha256:"* ]] && [[ "$line" != *:* ]]; then
            fail "workflow/container image reference carries no explicit tag in $file: $line"
        fi
    done <"$file"
done

# 6. Node and accounting runtime declarations stay aligned. The E2E image
# verifies its downloaded tarball with the declared SHA-256; the CI jobs use
# the same exact Node version rather than a moving major tag.
assert_contains "$E2E_DOCKERFILE" 'ARG NODE_VERSION=26.7.0' \
    'E2E image must declare the exact Node version'
if ! grep -Eq '^ARG NODE_SHA256=[0-9a-f]{64}$' "$E2E_DOCKERFILE"; then
    fail 'E2E image must declare a 64-character Node SHA-256 checksum'
fi
assert_contains "$E2E_DOCKERFILE" 'sha256sum -c --strict' \
    'E2E image must verify the Node download checksum'
if [[ "$(grep -cE 'node-version:[[:space:]]+26\.7\.0' "$CI_WORKFLOW")" -ne 2 ]]; then
    fail 'both frontend CI jobs must use Node 26.7.0'
fi
if grep -Eq 'node-version:[[:space:]]+26([[:space:]]|$)' "$CI_WORKFLOW"; then
    fail 'CI must not use the mutable Node 26 version selector'
fi
assert_contains "$PACKAGE_JSON" '        "node": ">=26.7.0 <27"' \
    'frontend package.json must declare the supported Node major/minor range'
assert_contains "$PACKAGE_JSON" '    "packageManager": "pnpm@11.23.0"' \
    'frontend package.json must keep the pnpm runtime declaration'
assert_contains "$E2E_DOCKERFILE" 'ARG PNPM_VERSION=11.23.0' \
    'E2E image default pnpm version must match packageManager'
assert_contains "$COMPOSE_FILE" '      - ACCOUNTING_EMAIL=${ACCOUNTING_EMAIL}' \
    'production compose must pass ACCOUNTING_EMAIL into the backend'
assert_contains "$ROOT_DIR/backend/.env.example" 'ACCOUNTING_EMAIL=' \
    'the local env template must document ACCOUNTING_EMAIL'
assert_contains "$ROOT_DIR/backend/.env.ci" 'ACCOUNTING_EMAIL=' \
    'the CI env fixture must define ACCOUNTING_EMAIL'

# 7. Encrypted environment backups are local-only. A deletion is accepted while
# this shared, unstaged remediation is in progress; once committed, the path
# must no longer appear in the index.
if [[ -e "$ENCRYPTED_ENV" ]]; then
    fail 'encrypted .env backup exists in the working tree'
fi
if grep -Fq -- '!.env.encrypted' "$ROOT_DIR/.gitignore"; then
    fail '.gitignore still explicitly allowlists .env.encrypted'
fi
if grep -R -Fq -- '.env.encrypted' "$WORKFLOW_DIR" "$ROOT_DIR/scripts" "$ROOT_DIR/deployment"; then
    fail 'operational infrastructure references the encrypted env backup'
fi
if git -C "$ROOT_DIR" ls-files --error-unmatch -- "$ENCRYPTED_ENV_REL" >/dev/null 2>&1; then
    if ! git -C "$ROOT_DIR" diff --name-status -- "$ENCRYPTED_ENV_REL" | grep -Eq '^D[[:space:]]' \
        && ! git -C "$ROOT_DIR" diff --cached --name-status -- "$ENCRYPTED_ENV_REL" | grep -Eq '^D[[:space:]]'; then
        fail 'encrypted .env backup is still tracked without a pending deletion'
    fi
fi

printf 'PASS: CI/Playwright security contract (workflows=%d)\n' "${#workflow_files[@]}"
