#!/usr/bin/env bash
# Test-only native renderer for comparison with real synthetic Blade documents.
# Intentionally not called by either production Dockerfile.
set -euo pipefail

VERSION=1.5.3
ARCHIVE_SHA256=35113be40c17fdc7aa948957e74ca76aff45c32d95fa3bf7b89d3274a2558641
BINARY_SHA256=41784a2497413eb117e86cb46489885f1d15d55379ad8513fc2ccd97b91e9c3c
BINARY=/usr/local/bin/bloodpdf-visual-baseline

if ! echo "${BINARY_SHA256}  ${BINARY}" | sha256sum -c --strict - >/dev/null 2>&1; then
    tmpdir=$(mktemp -d)
    trap 'rm -rf "${tmpdir}"' EXIT
    curl --fail --silent --show-error --location --connect-timeout 15 --max-time 120 --retry 3 --retry-delay 2 \
        "https://github.com/ilyasakin/bloodpdf/releases/download/v${VERSION}/bloodpdf-v${VERSION}-linux-x86_64.tar.gz" \
        -o "${tmpdir}/bloodpdf.tar.gz"
    echo "${ARCHIVE_SHA256}  ${tmpdir}/bloodpdf.tar.gz" | sha256sum -c --strict -
    tar -xzf "${tmpdir}/bloodpdf.tar.gz" -C "${tmpdir}" bloodpdf
    echo "${BINARY_SHA256}  ${tmpdir}/bloodpdf" | sha256sum -c --strict -
    install -m 0755 "${tmpdir}/bloodpdf" "${BINARY}"
fi
echo "${BINARY_SHA256}  ${BINARY}" | sha256sum -c --strict -
