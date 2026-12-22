#!/usr/bin/env bash
# Shared anonymous registry-inspection helpers for the image gates
# (verify-image-nonroot.sh, verify-image-freshness.sh).
#
# Sourced, never executed: the caller sets REGISTRY_WORK_DIR_PREFIX, keeps the
# `set -euo pipefail`, and layers its own policy checks on top. The registry
# inspect is anonymous on purpose (the packages are public); a 401/403 is a
# failure in the callers, never a skip.
#
# Bash 3.2 compatible: no mapfile/readarray.

readonly DEFAULT_REGISTRY_BASE_URL='https://ghcr.io'
readonly HTTP_TIMEOUT_SECONDS=30
readonly MANIFEST_ACCEPT='application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json'

# Test seam: pointing this at a local fixture registry exercises the full
# token -> manifest -> config path without weakening the default, which always
# inspects the real registry anonymously. Every non-default run announces
# itself in the caller so a fixture result cannot be mistaken for a real one.
REGISTRY_BASE_URL="${IMAGE_REGISTRY_BASE_URL:-$DEFAULT_REGISTRY_BASE_URL}"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/${REGISTRY_WORK_DIR_PREFIX:-registry-inspect}.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
BODY_FILE="$WORK_DIR/body"
HEADER_FILE="$WORK_DIR/headers"
HTTP_STATUS=''
anonymous_token=''
current_image=''

fail() {
    printf 'FAIL: %s\n' "$*" >&2
    exit 1
}

require_file() {
    [[ -f "$1" ]] || fail "required file is missing: $1"
}

require_command() {
    command -v "$1" >/dev/null 2>&1 || fail "required command is not available: $1"
}

# $1: url, remaining arguments: extra curl arguments. Stores the response in
# $BODY_FILE / $HEADER_FILE and the status in $HTTP_STATUS.
http_get() {
    local url="$1"
    shift
    : >"$BODY_FILE"
    : >"$HEADER_FILE"
    if ! HTTP_STATUS="$(curl --silent --show-error --location \
        --max-time "$HTTP_TIMEOUT_SECONDS" \
        --dump-header "$HEADER_FILE" \
        --output "$BODY_FILE" \
        --write-out '%{http_code}' \
        "$@" "$url")"; then
        fail "the registry request failed: $url"
    fi
}

# Same request, replayed with the anonymous token once the registry has issued
# one for the public pull scope. Kept as its own call site so a token can never
# leak into a request that must stay unauthenticated first.
http_get_with_token() {
    local url="$1"
    shift
    if [[ -n "$anonymous_token" ]]; then
        http_get "$url" -H "Authorization: Bearer $anonymous_token" "$@"
    else
        http_get "$url" "$@"
    fi
}

# Resolves the single pinned tag for $1 from the remaining files.
# Emits the tag (e.g. "8.5") on stdout; fails closed on zero or on a
# disagreement. Reads the repository's own pins, never a second hardcoded copy.
resolve_pin() {
    local image_name="$1"
    shift
    local tags=()
    local tag
    while IFS= read -r tag; do
        [[ -n "$tag" ]] || continue
        tags+=("$tag")
    done < <(
        grep -ohE "ghcr\.io/[A-Za-z0-9._-]+/${image_name}:[^[:space:]\"'@]+" "$@" \
            | sed -E 's/.*:([^[:space:]@]+)$/\1/' \
            | sort -u
    )
    ((${#tags[@]} > 0)) \
        || fail "no tag-pinned ${image_name} reference found in the consumer files: $*"
    ((${#tags[@]} == 1)) \
        || fail "the pinned ${image_name} tags disagree, this gate cannot pick one: ${tags[*]}"
    printf '%s' "${tags[0]}"
}

# Resolves the config digest from the manifest currently in $BODY_FILE.
resolve_manifest_config() {
    python3 -c \
        'import json, sys
manifest = json.load(sys.stdin)
media_type = manifest.get("mediaType", "")
if "image.index" in media_type or "manifest.list" in media_type:
    for entry in manifest.get("manifests") or []:
        platform = entry.get("platform") or {}
        if platform.get("os") == "linux" and platform.get("architecture") == "amd64":
            print("index", entry["digest"])
            break
    else:
        sys.exit("the image index has no linux/amd64 manifest")
else:
    print("manifest", manifest["config"]["digest"])' <"$BODY_FILE"
}
