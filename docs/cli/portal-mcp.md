# `portal-mcp` — Companion-CLI

`portal-mcp` is the native companion CLI for the portal Remote-MCP endpoint
(`POST /api/mcp/{secret}` and `POST /api/mcp` with Bearer auth). It is a **runtime
client** for MCP tools, not a token administration tool. The Blood package lives
in `cli/portal-mcp/`; the checked-in `cli/portal-mcp/catalog.json` is generated
from `App\Services\Mcp\McpToolRegistry::TOOLS` (235 tools, 128 permissions) and
embedded into the binary via `catalog.blood` so the CLI validates tool names and
argument keys without reading external files.

## Install

Download the archive for your platform from the GitHub Releases of
`portal-mcp-v*` tags and verify it against `SHA256SUMS`:

| Target | Archive | Platform |
|---|---|---|
| `macos-arm64` | `portal-mcp-<version>-macos-arm64.tar.gz` | macOS 15 arm64 (Apple Silicon) |
| `linux-x64` | `portal-mcp-<version>-linux-x64.tar.gz` | Linux x86_64 |
| `linux-arm64` | `portal-mcp-<version>-linux-arm64.tar.gz` | Linux arm64 |
| `windows-x64` | `portal-mcp-<version>-windows-x64.zip` | Windows x64 (experimental) |

```sh
sha256sum -c SHA256SUMS --ignore-missing
tar -xzf portal-mcp-0.1.0-linux-x64.tar.gz
./portal-mcp --version
```

Every release artifact is built and smoke-tested (`--version`, `--help`) by
`.github/workflows/cli-release.yml` from the exact tag; no locally built or
unverified binary is attached to a release.

## Commands

```
portal-mcp login --url <MCP-URL> [--secret <SECRET> | --secret-stdin] [--force] [--config <PATH>]
portal-mcp logout [--config <PATH>]
portal-mcp status [--json] [--config <PATH>]
portal-mcp tools [--json] [--config <PATH>]
portal-mcp call <tool> [--arg key=value ...] [--json] [--config <PATH>]
portal-mcp setup [--json] [--config <PATH>]
portal-mcp --version | --help | help
```

### `login`

`--url` is either the full secret URL shown in the portal
(`https://host/api/mcp/<secret>`) or the base URL (`https://host/api/mcp`) with
the secret supplied by `--secret`, `--secret-stdin`, `PORTAL_MCP_SECRET`, or an
interactive stdin prompt (in that order). `--secret` and `--secret-stdin` are
mutually exclusive; a path segment in `--url` that differs from a supplied
secret is rejected.

- Secrets in query strings (`?token=...`, `?secret=...`) are always rejected.
  The secret is sent **only** as the path segment `POST <base>/<secret>` and
  never in a query string.
- HTTPS is required unless `PORTAL_MCP_ALLOW_HTTP` is `1`, `true` or `yes`
  (case-insensitive), for local testing only.
- An existing config pointing at a different base URL is rejected unless
  `--force` is passed. Re-login with the same base URL (a rotated secret) works
  without `--force`.
- Passing a secret in `--url` or `--secret` prints a warning on stderr because
  argv is visible in the process list; prefer `--secret-stdin` or
  `PORTAL_MCP_SECRET`. Every error and log line redacts the stored secret, URL
  query strings, `Bearer` values and `/api/mcp/<secret>` path segments.
- Config path precedence: `--config <PATH>` > `PORTAL_MCP_CONFIG` >
  `$XDG_CONFIG_HOME/portal-mcp/config.json` >
  `$HOME/.config/portal-mcp/config.json`. On POSIX/Unix the file is written
  atomically with mode `0600` in a `0700` directory, and an existing parent
  directory with group/other access (e.g. `0755`) is rejected; on Windows the
  config inherits the user-profile ACL. Stdin secrets are read with a hard
  8192-byte bound.

### `logout`

Removes the config file; idempotent (`Not logged in` when absent).

### `status [--json]`

Prints the base URL, config path, whether a secret is configured (never the
secret itself) and the live `tools/list` count obtained via MCP JSON-RPC.

### `tools [--json]`

Calls `tools/list` through `POST` with `Accept: application/json,
text/event-stream`, `Content-Type: application/json` and
`MCP-Protocol-Version: 2025-11-25`, then lists the tool names and descriptions
allowed by the token's scopes and the owner's live role. `--json` prints the
JSON-RPC `result`.

### `call <tool> [--arg key=value ...] [--json]`

Validates `<tool>` and every `--arg` key against the embedded catalog manifest
(before any network request), builds `arguments` by parsing each value as JSON
when valid and otherwise as a JSON string, and calls `tools/call` with the
stored runtime credential. Repeated `--arg` for the same key is rejected.
`--json` prints the JSON-RPC `result` on stdout; human output prints readable
text. If the result contains `confirmation_url` at the top level, inside
`structuredContent.result` (the portal envelope) or in `content[].text` JSON,
the CLI prints that URL and a German/English UI hint — it never executes a send
or publish.

### `setup [--json]`

Prints the human browser setup URL `<origin>/mcp?setup=1` derived from the
configured base origin, without any secret. Open it in a logged-in browser to
create, list, reveal or revoke tokens.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | General or transport error (network, I/O, invalid response, not logged in) |
| `2` | Usage error (unknown command/flag, invalid URL, missing/invalid `--arg`, unknown tool/argument, host mismatch) |
| `3` | Denied/unauthorized (JSON-RPC `-32601`, `-32602`, `-32001`; HTTP 401/403) |
| `4` | Tool/server error (`isError: true`, HTTP 5xx, other JSON-RPC errors) |

## Browser-session-only administration boundary

Token administration (create, list, reveal, revoke) stays in the browser session
at `/mcp?setup=1` and the existing `/api/mcp/tokens*` API. `POST
/api/mcp/tokens`, `PUT /api/mcp/tokens/{id}` and `POST
/api/mcp/tokens/{id}/secret` are `BrowserSessionOnly` with CSRF and audit. The
CLI's runtime MCP credential **never** creates, modifies or reveals tokens, and
the CLI has no human admin login flow that could bypass
`BrowserSessionOnly`, CSRF or audit. All authentication, token, scope and role
enforcement remains server-side.

## Security and build notes

Blood `0.0.22` is pre-alpha (no compatibility guarantees before 1.0), and
`std.crypto` / `pkg/tls` are explicitly unaudited. This is an accepted,
owner-mandated risk: TLS is terminated server-side, and the CLI is not a
security boundary for authentication or authorization. Secrets never enter
query strings, logs or error lines.

Local builds require Blood `0.0.22` and Clang 16+:

```sh
cd cli/portal-mcp
blood pkg lock
blood check
blood test
blood lint
blood build portal_mcp.main -o /tmp/portal-mcp
/tmp/portal-mcp --version
```

To regenerate both catalog files from `McpToolRegistry::TOOLS` (or into a
temporary directory for a drift check):

```sh
php cli/portal-mcp/generate-catalog.php
php cli/portal-mcp/generate-catalog.php /tmp/catalog-check
```

The CI `cli` job runs this generator into a temp directory and diffs both files
against the committed versions, then runs `check`, `test`, `lint`, `build` and
`--version`/`--help` smoke checks; the release workflow builds the native
targets listed above.
