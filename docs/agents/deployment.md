# Deployment and sync — detail

Read this **before any deploy or `sync.sh` run**. The invariants stay in the
root `AGENTS.md` (§12) and `deployment/AGENTS.md`; the full runbook is
[`features/infrastructure/01-deployment.md`](../../features/infrastructure/01-deployment.md)
and [`deployment/README.md`](../../deployment/README.md).

`sync.sh` and `./scripts/check-*.sh` run from the repository root. The Compose
source of truth is `deployment/docker-compose.yml`; `deployment/deploy.sh`
transfers only that file to `/opt/stacks/portal-reisinger-pictures/compose.yaml`.

## What sync does and does not do

- `sync.sh` copies files; it does not build, restart containers, migrate, or
  seed. It copies no frontend files any more: since #501 the SPA is delivered as
  the `portal-frontend` container image. Migrations are deliberate, separate
  operations; follow `backend/AGENTS.md` for required seeding.
- Every backend deploy installs its dependencies, even without a
  `composer.lock` change: sync → `composer_init` → restart backend.
- Frontend deploys are compose-only: `.github/workflows/frontend-image.yml`
  publishes `portal-frontend:latest` (and `:<git-sha>`) from `main`;
  `./deployment/deploy.sh` rolls the stack out and pulls `:latest`
  (`pull_policy: always`). No `sync.sh`, no build on the host, no container
  restart for static content. Watchtower may also update `:latest` (owner
  decision #501); `:<git-sha>` is the rollback pin.
- After syncing PHP changes, restart `portal_backend` so OPcache and the
  route/config caches load the new files. Recreate, rather than restart, after
  Compose runtime changes (`command`, `entrypoint`, `environment`, `volumes`,
  `user`).
- Idempotent setup of state outside the container belongs in the backend
  `command:` block, not in the deploy runbook: it runs at every start, fails
  closed (`|| exit 1`) with a named `FATAL` line, and is harmless on rerun.
  Remove the manual runbook step when the start step lands; do not keep both.

## Order and proof

- Deploy order is sync → required restart/recreate → health check and a
  request exercising the changed behavior. For the frontend the order is:
  publish the image (workflow on `main`) → `./deployment/deploy.sh` → route the
  edge to `portal_frontend:8080` (external `caddyfile` repository). Rollback
  pins `portal-frontend:<git-sha>` in `deployment/docker-compose.yml` and
  redeploys. Require green full CI for the exact pushed head. For an auto-merged
  Dependabot head, use the
  [matching-tree/green-branch-run exception](../../features/infrastructure/28-ci-test-image.md#d-34-ci-evidence-for-auto-merged-dependabot-heads).
- Per-deploy proof commands (package versions, `/up`, signed-PDF check) are in
  `deployment/AGENTS.md`.

## Pre-deploy money / settings / CSP checks

Run from the repository root:

- Before a deploy that touches `base_price` (or any other licence money key):
  `./scripts/check-license-pricing.sh --expect=base_price=14900`; production is
  14900 cents, deliberately not the seeder's 8000.
- Before production seeding: `./scripts/check-seeded-settings.sh`
  ([settings](../../features/infrastructure/28-settings-key-meaning.md)).
- Before a deploy changing asset origins, Stripe or inline styles:
  `./scripts/check-csp-policy.sh`; the E2E suite runs without a CSP header
  ([CSP](../../features/security/content-security-policy.md)).
