# Deployment and image rollout — detail

Read this **before any deploy**. The invariants stay in the root `AGENTS.md`
(§12) and `deployment/AGENTS.md`; the full runbook is
[`features/infrastructure/01-deployment.md`](../../features/infrastructure/01-deployment.md)
and [`deployment/README.md`](../../deployment/README.md).

`./scripts/check-*.sh` run from the repository root. `deploy/compose.yaml` is the
single Compose source of truth for production.

## What the rollout does and does not do

- Production is image-only: every service in `deploy/compose.yaml` resolves to a
  published image, and nothing is built or copied onto the host.
- `.github/workflows/images.yml` builds and pushes all three application images
  (`portal-backend`, `portal-frontend`, `portal-ftp-events`) from one commit as
  immutable `:<git-sha>` tags **only after `CI` completed successfully for that
  exact head SHA** (`workflow_run` on `main`, checkout of
  `github.event.workflow_run.head_sha`). It publishes no `:latest` on purpose:
  Watchtower follows mutable tags and could otherwise move the portal outside
  the deploy-agent. All three are always built together so every deploy tag
  exists for every service. Provenance and SBOM are attached.
- `.github/workflows/deploy.yml` rolls out exactly one tag through the
  deploy-agent (`workflow_dispatch` with the required `image_tag`, environment
  `production` restricted to `main` without a reviewer gate, OIDC audience
  `deploy-vps`, no SSH key). `auto-deploy.yml` dispatches it automatically
  after a successful `images.yml` run on `main`, and only while that tag's
  commit is still current `main` (so a stale build cannot overwrite a newer
  head); a manual dispatch is the rollback path. `rebuild-on-base.yml`
  re-dispatches `images.yml` with a `<git-sha>-b<base-config>` tag only when
  `portal-base` content changed **and** `CI gate (push)` is green for that
  `main` SHA. It POSTs
  `{stack, image_tag}` to `$DEPLOY_URL/v1/deploy`; the agent writes the compose
  file to `/opt/stacks/reisinger-pictures_portal-reisinger-pictures/compose.yaml`
  and runs `docker compose -p reisinger-pictures_portal-reisinger-pictures -f
  compose.yaml pull` + `up -d --wait` with `DEPLOY_IMAGE_TAG` set. The stack name
  is `<owner>_<repo>` with dots normalized to dashes (Compose project names
  cannot contain dots).
- The host `.env` at
  `/opt/stacks/reisinger-pictures_portal-reisinger-pictures/.env` stays untouched
  (`root:root`, `0600`). The agent never creates or overwrites it from the repo;
  include it in protected backups.
- Backend code and the locked `vendor/` tree come from the image
  (`deployment/Dockerfile.backend` bakes them into `portal-base:8.6`). Only
  mutable data is mounted: `storage`, `bootstrap/cache`, the photo directory and
  the FTP inbox. The backend keeps running as `1002:82`; its start command still
  runs migrations, `app:seed-if-fresh` and `admin:update` fail-closed, so a
  redeploy recreates the container and runs them.
- `portal-base` and `portal-e2e` keep their versioned mutable tags
  (`base-image.yml`, `e2e-image.yml`); the freshness gate
  (`tests/infrastructure/verify-image-freshness.sh`) resolves `portal-base` from
  `deployment/Dockerfile.backend` + `ci.yml` and `portal-e2e` from `ci.yml`. The
  application images are immutable `:<sha>` and not part of that gate.
- Idempotent setup of state outside the container belongs in the backend
  `command:` block, not in the deploy runbook: it runs at every start, fails
  closed (`|| exit 1`) with a named `FATAL` line, and is harmless on rerun.
  Remove the manual runbook step when the start step lands; do not keep both.

## Order and proof

- Order (enforced by workflow triggers, not just documented): green full CI for
  the exact pushed head → `images.yml` triggered by that CI run produced the tag
  → `auto-deploy.yml` dispatched `deploy.yml` with that `image_tag` →
  deploy-agent `pull` + `up -d --wait` →
  health check and a request exercising the changed behavior. For the frontend,
  the edge routing (`portal_frontend:8080`) lives in the external `caddyfile`
  repository and is unchanged by a rollout.
- Rollback is redeploying the previous `image_tag` through `deploy.yml` (or on
  the host `DEPLOY_IMAGE_TAG=<sha> docker compose -p
  reisinger-pictures_portal-reisinger-pictures -f compose.yaml up -d --wait`).
  Nothing is pinned in the compose file. It is not an atomic rollback: the
  deploy-agent writes the compose file from the workflow commit (main HEAD), so
  the old images run with the current compose, and the start command runs
  `migrate --force` (there are no down migrations). It is safe only if no
  migration/schema change was applied; otherwise restore the database backup or
  roll forward a fix.
- A green `images.yml` run alone is not a deploy: only the deploy-agent rollout
  plus the health/request check proves the new version.
- Per-deploy proof commands (image tag, `/up`, package versions, signed-PDF
  check) are in `deployment/AGENTS.md`.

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
