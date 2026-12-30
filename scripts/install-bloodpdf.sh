#!/usr/bin/env bash
# Install the pinned native bloodpdf CLI and DejaVu Sans (for characters
# outside Windows-1252) into the CI/test runtime. The production binary pins
# live in deployment/Dockerfile and must stay in sync with these constants.
set -euo pipefail

BLOODPDF_VERSION="${BLOODPDF_VERSION:-1.5.3}"
BLOODPDF_LINUX_X86_64_SHA256="${BLOODPDF_LINUX_X86_64_SHA256:-35113be40c17fdc7aa948957e74ca76aff45c32d95fa3bf7b89d3274a2558641}"
BLOODPDF_LINUX_X86_64_BINARY_SHA256="${BLOODPDF_LINUX_X86_64_BINARY_SHA256:-41784a2497413eb117e86cb46489885f1d15d55379ad8513fc2ccd97b91e9c3c}"
DEJAVU_SANS_SHA256="${DEJAVU_SANS_SHA256:-57f73e11f51999432bf7ab22ce55b6f945d5eca1bf824404cfa9ec2e3718c84e}"
TARBALL=/tmp/bloodpdf.tar.gz
BINARY=/usr/local/bin/bloodpdf
FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf

# Verify hashes BEFORE executing the binary: never run an unverified preinstall.
if ! echo "${BLOODPDF_LINUX_X86_64_BINARY_SHA256}  ${BINARY}" | sha256sum -c --strict - >/dev/null 2>&1; then
    apt-get update >/dev/null
    apt-get install -y --no-install-recommends ca-certificates curl >/dev/null
    curl --fail --silent --show-error --location --connect-timeout 15 --max-time 120 --retry 3 --retry-delay 2 \
        "https://github.com/ilyasakin/bloodpdf/releases/download/v${BLOODPDF_VERSION}/bloodpdf-v${BLOODPDF_VERSION}-linux-x86_64.tar.gz" \
        -o "${TARBALL}"
    echo "${BLOODPDF_LINUX_X86_64_SHA256}  ${TARBALL}" | sha256sum -c --strict -
    tar -xzf "${TARBALL}" -C /usr/local/bin bloodpdf
    chmod 0755 "${BINARY}"
    rm -f "${TARBALL}"
fi
echo "${BLOODPDF_LINUX_X86_64_BINARY_SHA256}  ${BINARY}" | sha256sum -c --strict -

if ! echo "${DEJAVU_SANS_SHA256}  ${FONT}" | sha256sum -c --strict - >/dev/null 2>&1; then
    apt-get update >/dev/null
    apt-get install -y --no-install-recommends fonts-dejavu-core >/dev/null
fi
echo "${DEJAVU_SANS_SHA256}  ${FONT}" | sha256sum -c --strict -
