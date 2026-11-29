# Owner Decisions

This is the canonical current contract for owner decisions D-1 through D-128. Apply these decisions unless a later reviewed decision replaces one. Implementation status belongs in GitHub issues; security findings additionally carry a machine-readable status in `ratchet.findings.json` (human record: `features/security/`). Domain specifications carry the detailed system contracts. A decision's full context, consequences and rejected alternatives live in its linked GitHub issue; the entry here is the number, the binding decision in one sentence and the link.

## Operations and deployment

### D-1: SFTPGo and backend identity

Run SFTPGo and the backend as `1002:82` — the uid of the website tree they write and its group. Do not run either as a non-owner and compensate with world-writable file modes: the backend ran as `1000:82` until 2026-10-25 and only `sync.sh`'s `F666`/`D2777` made that work (finding OPS-3). Owner decision 2026-10-25: align the uid first, then close the file modes. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) and [deployment](../deployment/README.md).

### D-2: FTP inbox directory provisioning

Create `ftp/<ftp_slug>` in software before saving the slug or creating the SFTPGo account. Use correct ownership and mode `2775` with setgid (group-writable, not world-writable); provisioning failure fails the operation. Do not recursively `chown` the website tree. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-3: Main branch protection

Do not enable branch protection on `main`; this is an intentional owner trust decision, not a code issue.

### D-4: Production secret handling

The production `.env` remains gitignored, unencrypted, and unrotated by owner decision; no secret manager is required. Never commit or expose secret values. See [environment and secret hardening](security/env-hardening.md).

### D-5: Host storage

Assess storage capacity for the deployment host. Developer-machine capacity is not a proxy for deploy-host capacity.

### D-6: API throttle limit in CI

Keep `API_THROTTLE_LIMIT=1000` in `backend/.env.ci`; document `60` as the production-intended value in `backend/.env.example`. Do not change the production value or application default as part of this CI adjustment.

### D-49: MariaDB in production, SQLite for tests (superseded by D-64)

Superseded on 2026-11-04 by D-64. Historical contract: production used MariaDB
11.4, while local development and PHPUnit used SQLite. The decision intentionally
accepted engine divergence, MariaDB-specific migration SQL, and tests that did
not exercise production-database behavior. Its former reasons and consequences
no longer apply; the current engine contract and cutover boundary are in D-64
and [PostgreSQL cutover](infrastructure/30-postgres-cutover.md).

### D-64: PostgreSQL 16 is the production engine

**PostgreSQL 16 is the sole production engine**, replacing D-49. Production has
run on PostgreSQL since 2026-11-22. `backend/config/database.php` defaults to
`pgsql`, and `deployment/docker-compose.yml` provides PostgreSQL only as `db_pg`
(`portal_db_pg`, volume `db_pg_data`); the MariaDB `db` service is no longer part
of the repository stack. Local development, CI and PHPUnit use PostgreSQL so
they exercise the target engine rather than SQLite.

Binding consequences:

- The engine is never selected by assumption. `pdo_pgsql` is part of the runtime image (`deployment/Dockerfile`), and every job that runs PHP against a database installs or ships it.
- A migration must build the schema on PostgreSQL from scratch (`php artisan migrate:fresh`). Driver branches stay explicit: `DB::connection()->getDriverName() === 'pgsql'`, never a silent fallback to MySQL DDL.
- The migration history V001–V052 was ported in place, not appended to, because the whole schema moved engines in one step. From V053 on, a deployed migration is immutable again.
- The contract-signer, payout and guest-order invariants are proven on PostgreSQL, not skipped there. A driver-gated test that skips on the production engine is a defect; CI turns such a skip into a red job.
- Email identity is case-insensitive by construction, not by collation: the application normalises on write, reads with `lower(email)`, and a functional unique index makes the invariant structural. MariaDB's `utf8mb4_unicode_ci` did this implicitly; PostgreSQL does not.
- The former MariaDB rollback service and its `db_data` volume were removed from the repository by `3c7d0158` and from the production host on 2026-11-23, after the manual gate was measured: the root-only `switch-attempted` marker (`started_at=20261122T065234Z`) and its `.env` backup were evaluated, the PostgreSQL restore drill is measured in [PostgreSQL cutover](infrastructure/30-postgres-cutover.md), and `portal_db` plus `portal-reisinger-pictures_db_data` were removed after a green deploy of the PG-only stack. The MariaDB driver is still needed for the one-time forward export (`portal:db-copy` source), and the forward-copy script remains for hosts where the switch has not yet run.
- The cutover itself — freeze, backup, copy, verify, switch — is a documented, host-executable procedure: `deployment/migrate-to-postgres.sh`, contract in [PostgreSQL cutover](infrastructure/30-postgres-cutover.md). There is no in-repo rollback: reverting the switch would be a restore from a PostgreSQL backup, not an `.env` flip and not a compose revert.

### D-52: Watchtower keeps supervising `portal_backend`

Watchtower recreates `portal_backend` once a day (measured 2026-10-22 at 07:58:42 CEST) and continues to do so. It pulls the image by **tag** (`ghcr.io/reisinger-pictures/portal-base:8.5`), not by digest, and that is accepted: the application code is not touched by the recreate, because the deployed code lives in a bind mount, and the container keeps its `1002:82` identity (D-1), because the `user:` line of the compose stanza is part of the container configuration the recreate clones. The accepted residual is the unpinned image: a base-image update reaches production without a deploy, which is the same trade the tag pin already makes for the deploy path (see [production operations runbook](infrastructure/29-production-operations-runbook.md) §2).

## Test and repository structure

### D-7: Sentence-aware i18n check

The i18n scanner groups adjacent `JsxText`/`JsxExpression` siblings into one prose run; a nested JSX element or fragment ends the run. The check remains a hard failure, not warning-only. Prose heuristics deliberately favor under-counting over false positives on non-prose; include literals adjacent to expressions conservatively so grouping does not drop findings. See [i18n contract](tech/06-i18n-internationalization.md).

### D-8: Admin E2E organization

Organize `frontend/tests/e2e/admin/` by domain, consistent with the other domain directories. Treat the reorganization as a separately planned task, not incidental cleanup. See [E2E test strategy](e2e-test-strategy.md).

### D-19: Management organization view tests

Maintain unit-test files for both `ManagementOrgsView` and `ManagementOrgDetailView`.

## UI and dialog behavior

### D-9: Sidebar portal name

Allow the portal name in the sidebar to wrap; do not silently truncate it.

### D-10: Main-scoped E2E dialogs

Keep E2E dialog locators scoped to `<main>`. If a dialog is outside that landmark, fix its rendered structure rather than weakening the test scope.

### D-11: Shared modal layout

`ModalShell` provides named heights with statically declared classes and the required `bodyHead`/pinned layout slots. Introduce or retain those slots together with consuming-dialog migration; do not add unused shell API or parallel hand-rolled bounded layouts. See [dialog height contract](tech/08-dialog-height-contract.md).

### D-12: Dialog initial focus

The shell focuses the dialog's React `autoFocus` target, otherwise its close control, and remains the sole focus manager. Capture the return-focus target before mounting dialog content. Never autofocus a destructive action.

### D-13: Modal width API

`ModalShell.maxWidth` accepts only `'2xl'`.

### D-14: Coupon drawer dismissal

Escape and backdrop dismissal in `CouponFormDrawer` trigger the same unsaved-change warning as close and cancel.

### D-18: Modal test IDs

`ModalShell` and `ModalDialogShell` accept an optional `testId`; do not add a wrapper solely to attach `data-testid`.

### D-20: Delete action on dialog shell

`ModalDialogShell` has no `editing` prop. Render its delete action only when `onDelete` is supplied, and supply that handler only when a deletable record exists.

### D-21: Domain editing state names

Keep domain editing state distinct from generic shell state in `TextSnippetModal`, `ProductModal`, `CustomerModal`, `CouponFormDrawer`, `ProjectModal`, and `PhotoJobModal` (local names: `snippet`, `product`, `customer`, `coupon`, `project`, and `photoJob`). Existing external prop names remain unchanged; changing them requires a new decision.

## Product, privacy, and security

### D-15: Age-proof retention

The current policy has no age-proof deletion path or retention limit. Do not introduce one without a new owner decision.

### D-16: Payment-related personal data documentation

Document the technical handling of the payment- and fraud-defense identifiers — the provider payment ID, the payment-attempt reference, the checkout fingerprint, IP addresses and hashes, the payment status, and Turnstile data. Legal purpose, lawful basis, retention, and deletion/anonymization remain an explicit DPO/legal-owner decision; do not invent those terms. Originally scoped to the Stripe customer/payment-intent identifiers; with D-63 the same documentation duty applies to Mollie's payment and attempt identifiers.

### D-17: Duplicate mail and prompt-injection policies

- Preserve valid activation/reset tokens rather than replacing them on duplicate requests; atomically claim lifecycle reminders before enqueue. Do not impose blanket queue uniqueness. SMTP transport retries may produce a duplicate copy, but must not cause a second charge or state transition. See [email system](infrastructure/02-email-system.md).
- Treat AI context as untrusted input; delimiter encoding is not a guarantee against prompt injection. The model has no tools, retrieval, or action authority; its bounded metadata output remains untrusted and is never saved without a human click. Prompt-construction tests prove the request contract, not model obedience. See [AI service architecture](ai/01-ai-service-architecture.md).

### D-22: FTP directory provisioning failure status

Return HTTP `503` for FTP inbox directory provisioning failures on both credential-reset and slug-setting paths, without `Retry-After`. Keep `422` for invalid portal prerequisites. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-48: The contact sheet ships as a collection, and the customer link carries the external sheet only

The bulk export ("Ergebnis als Contact Sheet") is a **second document**, not a repetition of the single sheet: one tile per profile on A4, at most 25 profiles, and exactly **one** photo per profile — the tile grid is a memory budget; a document must not carry the 12 photos of a single sheet for 25 profiles. The privacy split is unchanged and per variant: the internal tile carries the real name, the city and the e-mail, the external tile only the stage name (never a fallback to the real name), the city and public photos only. A selection that contains a profile of another brand or an id that does not resolve fails the **whole** export with 404 instead of silently narrowing the selection — a dropped profile would change the document without a trace.

The shared link replaces the authenticated download for the recipient: it is a signed JWT (the same secret and verification path as the login token), valid for **seven days**, bound to the brand, and it can carry **only** the external variant, because the internal variant contains PII. The token is a bearer credential and never appears in a log line, an audit context or an error message; the audit lines carry the `link_id` (a UUID) instead. Every failure of the public endpoint — invalid, expired, wrong brand, no profile left — answers with the same 404 and the same message, so the endpoint is no token oracle. Profiles that no longer exist are skipped and **named** in the document (count only, PII-free): a silent narrowing is not allowed, and a link without any remaining profile is a 404. The delivery request carries no session cookie (`credentials: 'omit'`), so the link works exactly as the bearer credential it is. Two limits are accepted and documented: the link is **not revocable** before it expires (a new link does not invalidate an older one), and the token payload carries the profile ids in clear text — they are opaque UUIDs, and the endpoint only delivers what the signature covers. See [model contact sheet export](../crm/07-model-contact-sheet-export.md).

### D-50: The proxy trust boundary stays at the direct peer

The backend trusts the **direct peer** (`trustProxies(at: 'REMOTE_ADDR')` in `backend/bootstrap/app.php`) and reads the forwarded chain from the right, so the client address of a request is the one Caddy saw. The FastCGI port is not published to the host, and Caddy sets the header from the real peer instead of passing the client's own `X-Forwarded-For` through.

The backend is attached to the shared external network `webnet` (`172.18.0.31`) in addition to `portal_internal`, so **any** container on those networks can open the FastCGI port and set the header itself. The weight of that is limited to one falsified client address — no authentication and no data access are reachable through it — and nothing trusted writes the header besides Caddy.

Owner decision of 2026-10-22: **keep it that way.** The alternatives are not taken: moving the backend out of `webnet` and hanging Caddy on `portal_internal` changes the deployment topology of the `proxy-stack` repository and the shared network it lives in, and pinning the trust to a fixed address breaks on every recreate of the Caddy container. A secret header from Caddy would be the strongest variant, but it needs a second Caddy configuration and a second secret in the stack for a gain that is bounded by the item above. The rule "trust the direct peer, read the chain from the right" is the weaker but stable promise; the residual gap is documented here and stays visible.

### D-55: The CSP allows the Cloudflare challenge origin; Turnstile stays switched off

The Content-Security-Policy of the portal allows `https://challenges.cloudflare.com` in `script-src`, `frame-src` and `connect-src`. Owner decision of 2026-10-22: the policy is extended **now**, because it is the one check of the card-testing rollout contract that is purely technical, and without it a switched-on challenge would leave the checkout button permanently disabled for every risk-flagged attempt.

Turnstile itself stays **off**: no `TURNSTILE_SITE_KEY` and no `TURNSTILE_SECRET` in production, so the challenge branch does not run. The extension is the precondition, not the activation; the remaining conditions of the contract — the provider-dashboard checks for the payment provider in use (today Mollie, [D-63](#d-63-mollie-collects-the-payment-the-portal-issues-the-invoice-and-offers-only-non-bnpl-methods)), the data-protection approval for Cloudflare as a processor, and the siteverify check — are still open. The card-testing protection therefore keeps working without the challenge: the attempt limits, the account age and the provider-side rules are what enforce the contract today. See [content security policy](security/content-security-policy.md) and [card-testing protection](security/card-testing-protection.md) §12.

## CI and pricing/API access

### D-23: Documentation-only CI filtering

Documentation-only changes may skip the full CI pipeline. Keep `paths` with `'**'` as the sole positive pattern and retain re-inclusions for `features/infrastructure/**`, `features/ai/**`, `features/security/**`, and `features/e2e-test-strategy.md`, along with Dependabot manifest/lockfile coverage. Do not replace the filter with a blanket Markdown ignore. See [CI workflow](../.github/workflows/ci.yml).

### D-24: Frontend Stripe publishable key

**Retired 2026-11-16 (#58):** no Stripe key reaches the frontend any more, so there is no publishable key to place, no build gate to require a live one, and no `STRIPE_TEST_BUILD` switch. The ranking it relied on — a declared production build must not carry a test value — survives for the other `VITE_*` values that still ship in a bundle. New online payments run through Mollie ([D-63](#d-63-mollie-collects-the-payment-the-portal-issues-the-invoice-and-offers-only-non-bnpl-methods)). See [environment and secret hardening](security/env-hardening.md).

### D-25: Live Stripe secret rotation

**Retired 2026-11-17:** there is no Stripe account and no Stripe credential any
more (D-63), so there is nothing to rotate and no provider-ZDR decision left to
carry. The rule that produced the decision — a provider secret is never exposed
or committed, and a secret that is no longer needed is removed rather than kept
"in case" — stays in force. See [environment and secret hardening](security/env-hardening.md).

### D-26: Mollie self-test coverage

`POST /api/management/settings/mollie-check` always returns five strict checks: `key_mode`, `webhook_url`, `methods`, `account`, `readiness`. E2E asserts only the environment-independent contract — the card exists for a super-admin and is absent for a normal admin, nothing runs before the click, the five findings appear in the documented order with a valid status and a non-empty message, and the key value never reaches the page. Provider- and webhook-dependent statuses are tested in PHPUnit against the faked SDK seam, not by mocking the internal endpoint in E2E. See [environment and secret hardening](security/env-hardening.md) and [Mollie payments](infrastructure/30-mollie-payments.md).

### D-27: Full license terms access

`GET /api/settings/license-terms` requires `auth:api`, `throttle:api`, then `super_admin`, in that order (anonymous `401`, authenticated non-super-admin `403`). See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md) and [volume licensing presets](infrastructure/27-volume-licensing-presets.md).

### D-28: Public license pricing projection

`GET /api/settings/license-pricing` remains public and returns only `pricing_strategy` and `volume_pricing`. Both public and privileged pricing endpoints use the same context resolution and volume-pricing projection. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md).

### D-29: Local storage serving

Keep Laravel's local-disk `serve` disabled. Authenticated media delivery uses `FileDeliveryController`; do not expose the private storage disk through a public storage route. See [file delivery](delivery/03-file-delivery-controller.md).

### D-30: Management access to full pricing terms

Gate every UI consumer of the full license-terms payload to super-admin users.

### D-31: Website license-terms import (superseded by D-62)

The separate website repository used to import full license terms by logging in as a super-admin and forwarding the httpOnly `rp_jwt` cookie. Credentials came only from environment variables.

Superseded on 2026-11-01: the website no longer imports the full terms and never holds portal credentials. It reads the nine package-calculator inputs from the public `calculator-terms` endpoint (D-62); the full parameter set stays super-admin only (D-27).

### D-32: Public license catalog

`GET /api/settings/license-catalog` remains public and uses `throttle:api`. Its projection contains customer-facing catalog prices only, never internal calculation parameters. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md).

### D-62: Public calculator terms endpoint

`GET /api/settings/calculator-terms` stays public and uses `throttle:api`. It serves exactly the nine package-calculator inputs (`calc_base_price`, `calc_hourly_rate`, `calc_images_per_hour`, `calc_outdoor_images_per_hour`, `calc_flatrate_multiplier`, `srp_base_price`, `srp_setup_fee`, `srp_privacy_fee`, `srp_extra_image_fee`) to the build of the static website. The inputs are deliberately public because the prices derived from them are published on the website. Two different things stay closed: the **full payload** and its **unprefixed internal keys** (`price_*`, `mult_*`, `term_*`, the complete licence texts) remain `super_admin`-only (D-27), and the endpoint never exposes those. The projection does read the unprefixed settings rows `base_price`, `setup_fee`, `privacy_fee` and `extra_image_fee` — exactly as `getLicenseTerms()` maps them — but only under the four public `srp_*` wire names, which are the customer-facing package prices. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md).

### D-33: Dependabot CI secrets

**Retired 2026-11-17:** the three Stripe **test-mode** values this decision
distributed (`STRIPE_SECRET`, `STRIPE_KEY`, `STRIPE_WEBHOOK_SECRET`) no longer
exist — Stripe is removed (D-63), and no payment credential is injected into CI
at all. The surviving half stays in force: the Dependabot branch push is the
authoritative CI run, and the duplicate E2E matrix is skipped on its
`pull_request` event so the matrix runs once per PR. For any future secret this
rule still applies: put it in Dependabot secrets as well, not only in Actions
secrets, and treat it as visible to checked-out PR code.

### D-34: CI evidence for auto-merged Dependabot heads

For an auto-merged Dependabot commit, accept the green Dependabot-branch push run only when its tree matches the merged `main` tree. This exception applies only to auto-merge heads; a manually pushed head still requires green CI for that exact head.

### D-47: The brand overlay wins over the settings row for the pricing strategy

The per-brand pricing strategy is written through the brand-settings overlay (`brand_config.pricing_strategy`) and is resolved in exactly one place (`App\Services\PricingStrategyResolver`): brand overlay → the brand's own `settings.pricing_strategy` row → the canonical `rp` row → `scope_licensing`. The overlay is a delta over the config, and `pricing_strategy` deliberately has **no** config default — the settings row stays the authoritative fallback for a brand without an overlay, so the editor cannot silently take a brand's pricing mode away. A stored value that is neither `scope_licensing` nor `volume_licensing` is **ignored** and the resolution continues with the next source: the mode is a closed set everywhere it is consumed, and an unknown value must never reach a strategy binding or a gallery mode. Every direct read of the setting goes through the resolver — the gallery mode, the `PricingStrategy` binding, the checkout grouping and the public pricing endpoint read the same value, so they cannot disagree. The editor shows the mode that is in force **and where it comes from** (overlay, settings row or default) and carries the *overlay* value in the form, never the effective one: hydrating the form with the effective value would create an overlay for a mode that is merely in force. The gallery's own `licensing_mode` still wins over the brand default. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md) and [brand settings overlay](infrastructure/22-brand-settings-overlay.md).

## FTP import

### D-35: Bounded inbox batches

When an inbox exceeds `ftp.import.max_files` (default `20`), process the first eligible files in stable order up to the file-count or batch-byte limit, return success, and leave the remainder for later runs. A single file over `ftp.import.max_file_bytes` (default `20 MiB`) or a first file exceeding `ftp.import.max_batch_bytes` (default `100 MiB`) remains a visible failure. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-36: Event-driven background import

An SFTPGo upload event enqueues background import work; each job processes a bounded batch and enqueues the next while eligible files remain, stopping on an empty inbox or repeated batch failure. Opening the FTP page triggers a one-shot catch-up for lost events; there is no polling or sweep job. Do not auto-import without a photographer-selected target gallery. Provision the SFTPGo event rule idempotently through the versioned command. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-37: Quarantine of unimportable files

After a configurable number of failed attempts, move a permanently unimportable file to a discoverable quarantine subdirectory. Keep it visible through SFTP and the UI; never delete it. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-51: The photographer changes the camera password themselves, confirmed by the current password

A photographer may change their **own** camera (FTP/SFTP) password. The change is confirmed by entering the **current** camera password, which the portal verifies against SFTPGo: the portal stores no camera password at all (it is generated, shown once and discarded — [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.3), so the only authority that can answer the question is the service that holds the credential. The new password is **generated by the portal** in the camera charset (`/^[a-km-zA-HJ-NP-Z2-9]{10,12}$/`, 57 characters — §7.3) and shown exactly once, like every other camera password in the system. The photographer does not choose it: a chosen password either violates the charset a camera can type or reuses the portal login password, and a credential that is the same string as the session password turns one leak into two.

The existing reset endpoint stays the **recovery** path for a password that is lost — which the show-once contract makes a normal case, not an edge case. It is offered as an explicit second step next to the confirmation, never as the default, and it invalidates the old password immediately; the hourly per-account quota covers both paths.

The current password reaches SFTPGo in the **Basic-auth header** of its user-login endpoint, never in a query string: a query string lands in the SFTPGo HTTP access log in full (measured on the production instance on 2026-10-22), and a credential in a log file is a credential in a log file. The portal stores neither the old nor the new password — no column, no cache entry, no log line.

**What this decision does and does not buy:** the confirmation prevents an **accidental** rotation (a click that would silently invalidate a working camera mid-shooting) and puts a proof of possession into the audit trail next to the rotation attempt. It is **not** a defence against a hijacked portal session: the recovery path stays reachable with the session alone, and a portal session already grants far more than the camera credential does. Making the recovery path admin-only would close that, and is not part of this decision.

See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.16b.

### D-53: The SFTPGo admin pair is the only managed credential path

The production stack manages **one** credential pair for SFTPGo: `SFTPGO_ADMIN_USERNAME` and `SFTPGO_ADMIN_PASSWORD`. The JWT fallback over that pair is the final mechanism; `SFTPGO_API_KEY` stays **unset** in production. Owner decision of 2026-10-22: a second mechanism would be a second failure path that someone has to maintain, and the pair that is already documented and tested (§7.15) works. The API-key placeholder stays in the compose file as the documented way if SFTPGo's admin access is ever named differently. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.15.

### D-54: The SFTPGo admin bootstrap stays a compose value

`SFTPGO_DATA_PROVIDER__CREATE_DEFAULT_ADMIN=true` is a hardcoded value of the versioned compose file, not a host `.env` variable. It has no secret relation, and it has to be effective before the first start — without it the `admins` table stays empty and the token answers 401, so a stack that depends on someone remembering the variable would fail closed on every fresh deploy. Owner decision of 2026-10-22: the value stays in the compose file and the cutover checklist is corrected to say so. See [FTP cutover checklist](infrastructure/19-ftp-cutover-checklist.md) §2.

### D-56: Remote FTP revocation remains fail-closed if local persistence fails

When SFTPGo has successfully revoked a photographer account but the following local role-update or user-delete transaction fails, do not attempt to recreate the remote account or restore a camera password. The portal keeps the truthful `revoked` status and the still-existing role or user row; the management operation returns an error, and an administrator retries the local role change or deletion. A distributed rollback would require recovering or replacing a show-once camera password and could not restore the previous credential safely. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.16.

### D-57: Organization default roles are explicit, scoped bulk grants

An organization may configure its default role as `client`, `power_user`, or `org_admin`; `null` means `client`. The default applies when a user joins through domain auto-join, org-admin account creation, or an accepted organization invite (including a pending invite accepted during registration). Changing it does not rewrite existing users. `OrgController::syncUsers()` may associate an existing account with an organization but does not grant the configured default role. `org_admin` is a deliberate per-organization bulk grant of user-management rights scoped to that organization, so the UI must explain that consequence. Only portal admins may change the default. `photographer`, `admin`, and `super_admin` are never valid organization defaults: photographer access has its own FTP credential lifecycle, and the global admin roles exceed the organization's scope. Unsupported legacy values fall back to `client` for new account joins, are surfaced for repair, and block organization membership removal/destruction rather than silently detaching a specialized role. Existing photographer roles are revoked explicitly through the lock-aware FTP lifecycle. See [organization core](b2b/01-organisation-core.md#24-per-organization-default-role).

### D-59: A symlinked or escaping inbox path is an operational failure

`FtpInboxImporter` resolves `inboxPath` and the account home with `realpath()` and refuses the walk unless the inbox resolves to a directory **inside** the account home. The existing per-entry check (`! is_link($path) && is_file($path)`) only rejects symlink **entries**; an inbox directory that is itself a link, or a path that resolves out of the home, would pass it and be walked. Such a state is **not** a client state: SFTPGo's chroot and `common.symlink_mode = 0` keep a photographer from creating it, so its presence means a host, ACL, or provisioning defect. It is therefore reported as an operational failure — an error-level log line plus a visible failed import — and never as a quiet empty run or a new photographer-facing "inbox invalid" status. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-60: `users.ftp_slug` is authoritative; a rename is a provisioning run

The portal database is the single source of truth for the FTP account name. `users.ftp_slug` names both the SFTPGo account and the inbox directory; SFTPGo never renames an account on its own. A rename is therefore a **provisioning run** through the lock-aware slug-change path, which deletes the old remote account before creating the new one. Reconciliation never adopts a name it finds in SFTPGo: a remote camera account under a name that no portal slug claims is a **name drift**, not a new truth. Because a 404 for the portal's slug is then not proof that the access was withdrawn, the reconciler detects drift at the set level — camera accounts no portal user claims, and portal slugs without a camera account — and reports it as its own finding with the account status untouched. The operator decides whether to re-provision the account or correct the service. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.16a.

### D-61: The certificate download reads the certificate the service actually presents

The management download of the FTPS certificate is sourced from the live TLS handshake of the running SFTPGo binding, not from a file copy and not from a mounted volume. The certificate lives in the `sftpgo_data` volume, which the backend does not see, and a copy could differ from what the service presents after a rotation. Only the **public** certificate leaves the portal — the handshake path cannot address `key.pem`. Importing it into the camera is an **optional** setup step: Canon accepts an unknown self-signed certificate through "Zielserver vertrauen", so the download removes a shell step rather than gating the setup. If the service is unreachable, the download fails visibly instead of serving a stale file. See [camera setup](../deployment/kamera-einrichtung.md).

## Payouts

### D-58: A refund after month close is a negative correction in the next statement

Photographer payouts run **one month in arrears**: the statement for a month is calculated after that month has closed. A refund that arrives after the month's statement was approved or paid is therefore not booked into that statement — a closed statement is immutable and is never recalculated or reopened. It becomes an **explicit negative correction line** in the next open statement, deducted from the following payout. That includes a **full** refund that moves the order to `refunded`: falling out of the paid-order basis must reduce the photographer's share, not silently drop it. The correction is visible in the statement as its own line with the originating order, so a photographer can trace the deduction; it is never a silent change of a total. See [payout system](infrastructure/04-payout-system.md).

## Rate limiting, access grants, and runtime requirements

### D-38: Prioritized atomic rate limiting

Do not convert every framework `throttle:` route and every direct `RateLimiter::hit()` counter to the atomic check-then-count pattern in one sweep. Convert the prioritized security- and billing-relevant paths only; the remaining counters keep the framework behaviour as a documented limit. Every converted path carries its own deterministic concurrency test, in the shape the contract-content route already has. See [review closure](security/2026-10-18-review-closure.md).

### D-39: Re-validate existing gallery grants on read

Re-validate existing gallery grants against the current selection-gallery and subtree safety when they are read, not only when they are granted. A grant that became unsafe after it was issued is fail-closed and loses access; newly granted access keeps the existing fail-closed check.

### D-40: One sorted lock set in `OrgController::syncUsers`

Lock the org row, the actor row, and the member rows in one sorted set, so that two concurrent syncs moving the same user cannot deadlock each other. The org row lock serialises syncs of one org, not every write to `users.org_id`: the member set is read unlocked before the single lock query, so a member that a non-sync writer adds in that window is no longer detached by that sync — it is not written at all, so none of its roles, flatrate or upgrade rights are revoked by the sync. The genuine window belongs to writers that do not take the destination org lock: `UserController::store()` (org-admin user creation) and `AuthController::register()`. Invite redemption and the deferred reset auto-join take the destination org row lock before the user row — the same org → user order as the sync — so they serialise with it. `OrgController::destroy()` takes the same org row lock first and takes its member rows in the same ascending id order, so a destroy and a sync of one org cannot hold the org row and a member row in opposite orders; the destroy still locks its members one statement at a time, and it writes a member's `user_roles` pivot row before that member's `users` row, while the sync takes all of its `users` locks before any pivot write. The proof needs two real database connections; a SQLite-only test cannot establish it.

**The proof was made on 2026-10-21** with the disposable-MariaDB probe — 60 scenarios, each firing two concurrent syncs over two orgs whose actors are members of each other's org. Result: 120 concurrent syncs, all HTTP 200, **23** InnoDB row-lock waits as the positive control (the transactions really contended) and **0** deadlocks. The **negative control** — the pre-D-40 lock order taken from `61186f6^` — produced **14** deadlocks and **14** HTTP 500 in the same 60 scenarios, so the probe does detect the cycle it exists to detect. The destroy variant of the same measurement (`SECOND_ACTION=destroy`: a concurrent org destroy against a concurrent org sync, with the members' `user_roles` pivot write active) produced **0** deadlocks with **15** row-lock waits: **this shape** forms no cycle. It does **not** show that the destroy's residual pivot order is safe — in this fixture the destroy pivots the member of the second org and the sync pivots the member of the first, so the two pivot sets are disjoint and the pivot order is never load-bearing. Reaching that residual needs a concurrent membership move (a third writer that moves a member between orgs while the destroy runs), which the probe does not model. A sample is not a proof of absence: the run can only show that no cycle appeared in the contended scenarios it executed. The MariaDB-specific probe was retired by commit `95f2aef0554249b758df7ea4adf66fbd527faa06` when the current PostgreSQL probe `backend/tests/scripts/org-sync-deadlock-postgres-probe.sh` was added; the historical source is recoverable with `git show 95f2aef0554249b758df7ea4adf66fbd527faa06^:backend/tests/scripts/org-sync-deadlock-mariadb-probe.sh`.

### D-41: The contact sheet reports omitted photos

The contact sheet states how many photos it omitted and why (byte, dimension, pixel, or MIME check) instead of dropping them silently. The counter belongs to the PDF contract. See [contact sheet export](crm/07-model-contact-sheet-export.md).

### D-42: `ext-gd` is a declared platform requirement

Declare `ext-gd` in `composer.json` instead of keeping it an undocumented runtime assumption: the contact sheet depends on it for JPEG/PNG embedding, and the image processor uses it unconditionally. See [contact sheet export](crm/07-model-contact-sheet-export.md).

### D-43: The direct gallery assignment offers delivery galleries only

A direct gallery assignment to a user (`gallery_ids` on the user update) may only carry delivery galleries — the same rule the org-admin path already enforces through the org scope. A newly requested non-delivery gallery is rejected by the API and is not offered in the management UI. An already assigned gallery is not silently revoked by an unrelated save; it stays visible until it is removed. A selection gallery reaches a client through an invite, not through a direct assignment.

### D-44: A re-resolved actor keeps its validated transient claims

When the media delivery and the photo download re-resolve a registered actor from the database, they carry the transient claims of the request onto the re-resolved actor. The guest branch already does this; the registered branch dropped them and denied a client who had redeemed an invite access to the media of their selection gallery. The carried claims are the ones the request's token was validated with, and the authorization layer re-validates them against the live invite state; a token that carries gallery claims without invite provenance (issued before the provenance existed) is carried as it is, like every other controller that uses the request's actor directly.

### D-45: The gallery notification subscription has its own table

A gallery notification opt-in is a subscription, never a grant. It lives in its own table (`gallery_notification_subscriptions`) and no longer writes into `user_galleries`, the pivot that carries the client grant. A subscription must not create access and must not keep a gallery reachable after the membership that justified it was revoked. The legacy rows that carried the opt-in flag are ambiguous — the flag cannot separate an opt-in-only row from a real grant that was additionally subscribed to — so the migration moves the subscription state and does not delete pivot rows; the remainder stays a documented residual that the owner clears deliberately with `notifications:prune-legacy-opt-in-grants`. That command lists every flagged row with its verdict and deletes nothing in its dry run. `--apply` deletes **all** candidate rows unless the operator selects them: `--only=<user_id>:<gallery_id>` (repeatable) or `--only-ids=<file>` restricts the deletion to the verified rows, and a selected row that is no longer a candidate is reported and kept. A selected pair that matches no flagged row is reported as `unmatched` and ends the run with a non-zero exit code, so a typo in an id cannot look like a successful repair. A candidate is not proof of an opt-in-only row — the same shape is produced by a real grant that was additionally subscribed to — so every candidate must be verified individually or repaired by hand before it is removed. The group opt-in pivot `user_gallery_groups` carries the same structural defect and is not covered by this decision. See [email system & notifications](infrastructure/02-email-system.md), [IDOR protection](auth/01-roles-and-access.md) and [AD-9](tech/07-architectural-decisions.md).

### D-46: The group notification subscription has its own table

A group notification opt-in is a subscription, never a grant, exactly like the gallery opt-in in D-45. It lives in its own table (`group_notification_subscriptions`) and no longer writes into `user_gallery_groups`, the pivot that carries the client group grant — a group grant covers the whole subtree of the group, so an opt-in stored there produced a grant over the subtree and outlived the membership that justified it. A subscription must not create access and must not keep a group reachable after the membership that justified it was revoked; it is also not part of the grant, so it must not be destroyed together with the grant. The legacy rows that carried the opt-in flag are ambiguous — the flag cannot separate an opt-in-only row from a real grant that was additionally subscribed to — so the migration moves the subscription state and does not delete pivot rows; the remainder stays a documented residual that the owner clears deliberately with `notifications:prune-legacy-group-opt-in-grants`. That command lists every flagged row with its verdict and deletes nothing in its dry run. `--apply` deletes **all** candidate rows unless the operator selects them: `--only=<user_id>:<gallery_group_id>` (repeatable) or `--only-ids=<file>` restricts the deletion to the verified rows, and a selected row that is no longer a candidate is reported and kept. A selected pair that matches no flagged row is reported as `unmatched` and ends the run with a non-zero exit code, so a typo in an id cannot look like a successful repair. A candidate is not proof of an opt-in-only row — the same shape is produced by a real grant that was additionally subscribed to — so every candidate must be verified individually or repaired by hand before it is removed. The grant reader stays untouched: the legacy rows keep granting until the owner removes them deliberately. The preferences endpoint keeps its response shape and lists a subscription without a grant so that it stays revocable, but the name of a group the caller can no longer reach is not disclosed. See [email system & notifications](infrastructure/02-email-system.md), [IDOR protection](auth/01-roles-and-access.md) and [AD-10](tech/07-architectural-decisions.md).

### D-63: Mollie collects the payment; the portal issues the invoice and offers only non-BNPL methods

Mollie is a payment collector, nothing else. The portal writes the `invoice_snapshots` row (number, positions, licence conditions, withdrawal consent) **before** the provider call, renders the invoice from `resources/views/pdf/invoice.blade.php` through `InvoiceService`, and enqueues the invoice mail only after a verified `paid`. The create request therefore carries no order lines, no billing address and no customer data beyond what the chosen method itself requires. This excludes the BNPL and instalment families (Klarna, in3, Billie, Riverty): they require order lines and issue their own customer document, which the portal cannot control. Their ids are rejected when the method list is configured, not merely documented.

`MOLLIE_WEBHOOK_URL` is mandatory in **every** environment: it must be set, HTTPS and reachable from Mollie, because Mollie validates it at create time and refuses an unreachable URL. A missing or unusable value disables payment creation (`503`, no attempt, no fallback to `APP_URL`) in local, testing and production alike. Local payment testing therefore needs a public HTTPS tunnel; without one the provider-dependent E2E specs skip by name.

The allowed methods are an explicit portal-side allowlist (`MOLLIE_PAYMENT_METHODS`), not an account setting: the portal shows the allowed list, the customer picks one, and exactly that one method is sent as Mollie's single `method` field. This keeps the decision in the repository and prevents a Dashboard setting from silently enabling a method that issues its own invoice. Only methods that are demonstrably cheaper than credit card are added, and a payment that cannot issue order lines is never offered. An empty allowlist disables online payment creation. There is still one online payment option and no provider selector. See [Mollie payments](infrastructure/30-mollie-payments.md) and issues #53, #54, #55, #57.

### D-66: Data artifacts may be copied from the sister project; engine code and formulas may not

The EAR handoff originally contained only the rule catalogue and 19 parity vectors. Nine portal issues (#22–#30) require reference tables, the API contract, settings/asset specifications and the DEG rules; those artifacts were committed in `ku-online` but never packed into the handoff archive. The owner lifted the clean-room boundary **for one copy step on 2026-11-22**: derived data and specification artifacts may be copied from `ku-online@75f230c`, byte-exact, and become the pinned handoff artifacts under [`eur/cleanroom/artifacts`](eur/cleanroom/PROVENANCE.md).

The boundary that remains: no engine code, no classes or methods, no formula or cell-reference dumps, no source schema, and no raw workbook dumps. The rule catalogue stays the only rule source; copied artifacts are read through one boundary that converts decimals to integer cents/per-10000. Every artifact is pinned with SHA-256 and byte count in `MANIFEST.json`, and the integrity test fails on any changed byte until the version is deliberately re-pinned. The provenance and the exclusions are recorded in [`eur/cleanroom/PROVENANCE.md`](eur/cleanroom/PROVENANCE.md); the still-missing derived documents and the expanded parity vectors are requested in `ku-online#45`.

### D-67: Degressive AfA is an in-scope product extension, outside the 131-rule floor

The degressive AfA (`DEG-001` … `DEG-015`) is implemented as an explicit product extension. It does not count toward the clean-room floor of 131 `EUE-*` rules and is reported separately. The rate is selectable from 1 % to 30 % and constant for the asset; the half-year rule applies to the acquisition year; the switch to linear AfA is allowed once, only from the second year, only with a reason, and booked years are not rewritten. The comparison of both methods runs through the same engine. The external tax review (rate scope, useful-life, GWG interaction, private use) remains a documented caveat and an acceptance gate for "complete", not a blocker for implementation. The rules come from [`eur/cleanroom/artifacts/business-rules/degressive-afa-rules.json`](eur/cleanroom/artifacts/business-rules/degressive-afa-rules.json); no formula or engine code is copied.

### D-68: Reuse of PHP/React implementation work from the sister project is allowed

D-66 forbids copying engine code, formulas, cell references, source schema and raw workbook dumps. The owner clarified on 2026-11-22 that this boundary concerns the **Clean-Room-Basis and its spreadsheet/raw-dump artifacts only**: PHP and React implementation work from `ku-online` is the owner's own code and may be evaluated and reused. The earlier permission therefore stays in force; the stricter wording in the handoff prompt is not a reversal of it.

Concretely: fachliche Wirkung, Werte und Rundungen come only from `domain-rules.json` and the pinned artifacts; no second editorial rule source is created. Reused PHP/React logic is allowed, but the portal keeps its own interfaces, integer-cent/minute model, brand scoping, tests and German UI. Excluded remain the Clean-Room-Basis (never opened, copied, searched or named other than "Clean-Room-Basis"), `.xlsx`/`.ods`, formula/cell-reference dumps, the source database schema and raw dumps. Parity vectors stay authoritative; a derived mismatch is corrected on the portal side. Unknown years yield 422, 2026 is the default, 2024/2025 are comparison branches. External tax review stays an acceptance gate; no QES is claimed without a validated chain. See [D-66](owner-decisions.md#d-66-data-artifacts-may-be-copied-from-the-sister-project-engine-code-and-formulas-may-not) and [clean-room provenance](eur/cleanroom/PROVENANCE.md).

### D-69: Two installable PWAs — one for the portal, one for the bookkeeping view

The owner chose on 2026-11-22 to make both the portal and the bookkeeping view installable: one portal-wide PWA (service worker scope `/`, manifest `/site.webmanifest`) and a second, separate PWA scoped to `/steuern` (manifest `steuern/manifest.webmanifest`, name „Einnahmen Ausgaben Rechnung", short name „EA Rechnung"). This **supersedes** the clause in [EAR UI contract](ea/05-ui.md) that excluded a second service worker.

The second service worker is allowed only because its scope is a strict sub-path (`/steuern/`): the browser picks the longest matching scope, so `/steuern` pages are controlled by the bookkeeping worker and every other page by the portal worker. Both workers are registered from the same app shell; there is no second React bundle, no second auth flow and no new package. Neither worker caches or intercepts `/api/` or any authenticated response — only same-origin navigation (network-first, offline fallback to the cached app shell) and static assets (stale-while-revalidate). The CSP is unchanged: same-origin worker scripts are covered by `script-src 'self'`. The `/steuern` manifest swaps into the existing single `<link rel="manifest">` while that view is mounted and is restored on leaving it, so there is never a second manifest link. See [EAR UI contract](ea/05-ui.md) and issue #7.

### D-70: Parity vectors may be derived locally from the pinned rule catalogue

The owner permitted on 2026-11-22 that the parity vectors requested in `ku-online#45` may be derived **in this repository** instead of waiting for an upstream handoff. This lifts the "no local derivation" clause of issue #23 only for parity vectors; the rest of the clean-room boundary in [D-66](owner-decisions.md#d-66-data-artifacts-may-be-copied-from-the-sister-project-engine-code-and-formulas-may-not) and [D-68](owner-decisions.md#d-68-reuse-of-php-react-implementation-work-from-the-sister-project-is-allowed) stays in force.

Derivation is allowed exclusively from the pinned `domain-rules.json`, the pinned requirement documents, and already pinned parity fixtures. The workbook, the Clean-Room-Basis, source engine code, formulas and cell references remain excluded. Every derived vector must name the `EUE-*` rule it covers and the pinned parameter value it instantiates; a vector that cannot be traced to both is not added. Derived vectors are data, never a second rule source: the rule catalogue stays authoritative and any mismatch is corrected on the portal side.

Because this changes pinned artifacts, the change carries a deliberate `artifact_version` bump in `features/eur/cleanroom/MANIFEST.json`, updated SHA-256/byte counts, and a matching update of `CleanRoomFixtureIntegrityTest`. The provenance file records which vectors were derived locally and why. See [clean-room provenance](eur/cleanroom/PROVENANCE.md) and issue #23.

### D-71: The pinned OpenAPI contract is reference information, not a portal API contract

The owner clarified on 2026-11-22 that the versioned OpenAPI document pinned in the clean-room handoff (`prototype/docs/openapi.yaml`) was **information delivered with the handoff**, not a contract the portal must implement or use in production. It was never used in portal tests and is not to be used productively. The portal's own management API contract is [`ea/06-api-contracts.md`](ea/06-api-contracts.md); that document, not the pinned OpenAPI, governs paths, units, errors and authorization.

Consequences: the OpenAPI-specific mechanisms (tenant/permission-scoped bearer tokens and scopes, `Idempotency-Key`, `409 idempotency_conflict`, `429` with `Retry-After`, per-token rate limiting, `POST /integrations/invoices`) are **not** portal requirements and are not claimed as implemented. This does not weaken the portal's own rules: integer cents and whole minutes at the boundary, explicit 0.0–1.0 ↔ 0–100 conversion, brand scoping, server-authoritative pricing, validated uploads and metadata-only audit remain in force. Issue #26 is closed on that basis; any future server-to-server integration needs a new decision and its own contract.

### D-72: No service-to-service scope tokens for the ku-online client

The owner decided on 2026-11-23 that the service-token scope requirement in issue #9 (`invoices:write`, `documents:write`, `verification:read` for the ku-online client, replacing `ea_<prefix>_<secret>`) is **removed**. Consistent with [D-71](owner-decisions.md#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract), the scope-bearing tokens in the pinned OpenAPI are reference information, not a portal requirement. Issue #9's acceptance criterion for scoped service tokens is superseded by this decision; a future server-to-server integration needs its own decision and contract. `ModelAccessToken` stays a 24-hour magic link for model profiles and is not a service-token substitute.

### D-73: Transient guest grants as structured abilities behind a custom guard

The owner decided on 2026-11-23 that the Sanctum migration models transient guest rights (guest id, redeemed invites, gallery grants) as **structured Sanctum abilities** transported by a custom guard `sanctum_transient`. The guard hydrates exactly the DB-less `User` that `TransientUserProvider` builds today — no dummy user row, no persistent `GuestSession`. Abilities are **transport, not decision**: `sanitizeTransientClaims()` / `filterGuestTransientClaims()` must revalidate against live invite status on every request ([D-39](owner-decisions.md#d-39-re-validate-existing-gallery-grants-on-read) and [D-44](owner-decisions.md#d-44-a-re-resolved-actor-keeps-its-validated-transient-claims) stay in force). Roles are never copied into abilities (see [D-78](owner-decisions.md#d-78-roles-are-never-copied-into-stored-abilities)). Alternatives rejected: a persistent guest-session row (B) and keeping JWT for guests (C, incomplete migration). See issue #9.

### D-74: Keep the guard name `api`, swap only the driver

The owner decided on 2026-11-23 that the guard name `api` stays unchanged; only the driver changes from `jwt` to Sanctum. This avoids editing the roughly 541 call sites that reference the guard by name. Authorization behavior of `management` / `super_admin` middleware and the `Role` model must remain identical. See issue #9.

### D-75: Two httpOnly cookies with Sanctum tokens, no PHP session

The owner decided on 2026-11-23 that credentials are carried in **two httpOnly cookies** (`rp_jwt`, `rp_jwt_refresh`) holding Sanctum tokens. There is **no** PHP session and **no** `/sanctum/csrf-cookie` endpoint; the existing double-submit CSRF strategy stays in force. The stock Sanctum SPA-session alternative was rejected because it contradicts the no-sessions decision and would force a CSRF rebuild. See issue #9 and [CSRF strategy](security/csrf-strategy.md).

### D-76: Keep `/api/auth/refresh` as a shim with unchanged windows

The owner decided on 2026-11-23 that `/api/auth/refresh` remains as a compatibility shim; the 240-minute access window and 7-day refresh window are unchanged. Frontend refresh handling adapts to the new credential format only. See issue #9.

Measured config drift (Phase-0 finding, to reconcile before the Phase-3 guard flip): the checked-in `backend/.env:58` and `backend/.env.ci:54` currently set `JWT_TTL=60`, while the framework default at `backend/config/jwt.php:95` is `240` and the refresh TTL is `10080` (7 days) in all three places. The Phase-0 characterization test `LegacyAuthContractTest` pins the documented 240-minute contract by overriding the config explicitly, so it stays deterministic regardless of local environment drift. This is an observation, not a new decision — the owner's 240-minute decision stands; the deployment configuration must be brought in line with it (or the decision reconciled) before Phase 3. Reproduce with `grep -nE 'JWT_TTL|JWT_REFRESH' backend/.env backend/.env.ci backend/config/jwt.php`.

### D-77: Signed links move completely to HMAC — JWT package removed

The owner decided on 2026-11-23 that the JWT package `php-open-source-saver/jwt-auth` is **removed entirely**, including its role as a signature library. All signed-link usage — the 7-day shared links and offer tokens from [D-48](owner-decisions.md#d-48-the-contact-sheet-ships-as-a-collection-and-the-customer-link-carries-the-external-sheet-only) — moves to HMAC / `URL::temporarySignedRoute`. The D-48 contract is preserved and must be re-proved: 7-day validity, non-revocability, generic 404 (no token oracle), no information leakage. This is the more elaborate variant; Phase 0 adds dedicated characterization tests for the signed-link contracts before any change. See issue #9.

### D-78: Roles are never copied into stored abilities

The owner decided on 2026-11-23 that roles (`super_admin`, `admin`, `accounting`, `photographer`, `client`, …) remain live DB queries in `AuthorizationService` and are **never** copied into stored Sanctum abilities. Duplicating them would create a second, drifting authority source. Only transient rights are transported as abilities (see [D-73](owner-decisions.md#d-73-transient-guest-grants-as-structured-abilities-behind-a-custom-guard)); role behavior must be identical before and after migration. See issue #9.

## EÜR re-verification (issue #53)

### D-79: Keep the corrected FSVG minimum of 110,22 € (EUE-131)

The owner confirmed on 2026-11-23 that the portal keeps the corrected, internally consistent FSVG pension minimum of **110,22 €/month** for 2025/2026 (103,69 € for 2024). The ODS workbook's 101,95 € is a documented formula defect, not an alternative authoritative value: its validation list and `Ü!Z15`/`Ü!AA15` use `Freiberufliche (FSVG)`, while `Ü!I12` tests `Freiberufler (FSVG)` and falls through to the GSVG minimum — an 8,27 €/month internal contradiction. Evidence: `features/eur/cleanroom/rules.json` (EUE-131) and `features/eur/cleanroom/re-verification.md`. No parity fallback to 101,95 € is added.

### D-80: Internal-only invoice takeover — no external integration API

The owner clarified on 2026-11-23 that the invoice takeover is **inside the portal**: the rest of the portal software may add bookings; nothing external is in scope. [D-71](owner-decisions.md#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract) and [D-72](owner-decisions.md#d-72-no-service-to-service-scope-tokens-for-the-ku-online-client) stay in force. There is no public import endpoint, no machine credential, no scope-token contract, no `Idempotency-Key` header requirement and no rate-limit contract. Issue #16's internal idempotent takeover remains the product path. The external-API pillar of issue #53 is therefore a deliberate N/A, not an unimplemented requirement.

### D-81: Externally signed PDFs — verify on upload, no public `/verify`

The owner chose on 2026-11-23 this flow: the portal produces the PDF, the user **downloads** it, signs it with an **external provider**, and **uploads the signed document back**. There is **no public `/verify` endpoint**. Instead, uploading a signed document must verify that it is correctly signed, in addition to the existing SHA-256/JWT content binding (`/signed` upload, V064). This decision does **not** claim QES: validating a signer's trust chain against a CA source is a separate, undecided matter and must not be implied by UI or documentation. `pdfsig` stays out of the deployment image.

### D-82: Tesseract-deu is approved for the deployment image

The owner approved on 2026-11-23 adding the German Tesseract language data (`tesseract-deu`) to the deployment image so receipt OCR can be implemented. The dependency change belongs in the deployment image definition, not in application code; OCR results remain advisory metadata and never override bookings or server-authoritative values.

**2026-11-29 — poppler-utils for PDF rasterisation:** the owner approved `poppler-utils` (`pdftoppm`) for the same deployment image so PDF receipts can be rasterised before Tesseract (#160). Debian's ImageMagick policy disables the PDF coder, so ImageMagick is not used for PDF rasterisation.

### D-83: Migrations approved for travel persistence and the WEB data model

The owner approved on 2026-11-23 new database migrations for (a) travel-trip persistence so the existing travel-domain units reach a product path, and (b) the WEB data model (`business_share`, `expense_kind`, `supplier`, `WE*` receipt numbers, required fields). The general [migration policy](../backend/AGENTS.md) stays in force: each migration needs a documented schema, backfill and rollback decision before it is written; deployed migrations are never modified; required seeding follows the backend rules.

### D-84: PHP CMS/PAdES parser for signed-PDF upload verification

The owner chose on 2026-11-23 a **PHP signature-verification library** for the
upload-time check required by [D-81](#d-81-externally-signed-pdfs--verify-on-upload-no-public-verify):
the deployment image gains a CMS/PKCS#7-PAdES parser so the backend can verify
that the re-uploaded PDF carries a signature over the portal's bytes. As with
D-82, a deployment-image dependency is an owner-approved change. `pdfsig`
stays excluded (D-81). This decision adds **no public `/verify` endpoint**,
**no QES/trust-chain claim** and no change to the existing SHA-256/JWT content
binding: a successful check means a verifiable signature is present over those
bytes, not that a signer is trusted. The concrete library, failure behaviour
and any migration/seed impact are technical decisions documented in
`features/ea/` with the implementation; implementation status belongs in the
issue tracker, not here.

### D-85: Per-year asset directories with a separate private directory

The owner decided on 2026-11-23 that the Anlagenverzeichnis is kept **per
Wirtschaftsjahr**: entries are duplicated for each year, and starting a new year
must carry the previous year's entries forward automatically. The acquisition
facts stay on one stable master record, and uploaded evidence receipts belong
to that master — **receipts are never duplicated per year**; only the concrete
depreciation amounts change from year to year.

There are **two asset directories**, managed the same way but kept separate:
one for business assets and one for private assets. The private directory is
built exactly like the Anlagenverzeichnis, but instead of a tax-deductible
depreciation booking it creates an **Eigenbeleg**: a portal-generated voucher
documenting the theoretical depreciation of the asset for the business-usage
percentage of that year. The Eigenbeleg is documentation only — it never
creates a journal expense and never reduces profit. This is an intentional
**deviation from pinned EUE-054**, whose consequence is that a sub-50 % asset
does not belong in the Anlagenverzeichnis at all. The pinned clean-room
artifact is not edited; the portal keeps the warning as a documented deviation
and instead routes such assets to the private directory. The owner will supply
the final specialist term (Fachbegriff) for the two directories; that label is
not a blocker for the data model.

**Open point, explicitly not implemented here:** a transition between a private
and a business asset must be possible and must raise a warning. Its fachliche
Grundlagen still need research; this is tracked in
[issue #55](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/55)
and belongs to a later implementation story. No transition logic, warning text
or schema for it is part of this decision.

All amounts in both directories, including carry-over rows, remain whole cents
(`*_cents`, integer) per the repository-wide money rule in
[`AGENTS.md`](../AGENTS.md). The schema, backfill and rollback decision for the
required migration belongs in the
[V071 decision](ea/04-data-model.md#schema-entscheidung-v071-anlagenverzeichnisse-je-jahr-d-85)
before the migration is written (D-83 policy).

### D-86: One custom Beleg per trip — no ODS-style leg rows

The ODS models one trip as several consecutive FR rows sharing a Belegnummer
(Hin-/Rückfahrt, Veranlassung only on one row, continuation of start/end times).
The owner reviewed this and prefers a **single custom Beleg that carries all
details of the trip**. The portal therefore keeps the one-row-per-trip model
introduced with V070; no legs table and no repeated Belegnummer will be added,
and brand-wide uniqueness of `receipt_no` stays in force (EUE-077 as applied to
the portal model).

This is a documented deviation from the ODS row structure, not an unfinished
migration. `isTravelLeg()`, `businessSharePercent()` and `sumMinutesForVoucher()`
remain domain helpers; they become a product path only if a future decision
adds leg rows. All trip amounts stay whole cents (`*_cents`, integer) per the
repository-wide money rule in [`AGENTS.md`](../AGENTS.md); the independent check
on 2026-11-23 found no float/decimal money leak in the travel path.

### D-87: Gross is the VAT base — EUE-039 prose is a typo

The owner decided on 2026-11-23 that the VAT base is the **gross amount**
(Bruttobetrag inkl. Steuern). This is confirmed by the pinned ODS live text
`A!L2` ("… direkt im Blatt UST verwendet"), `E!Q2` (Bruttomethode,
Kleinunternehmer without Vorsteuerabzug) and the checked `E1A!C8`. EUE-039's
wording "Nettobetrag" contradicts both the rule's own formula and those
passages; it is treated as a source typo, not as an alternative contract. The
portal already computes IG/RG tax from the stored gross `amount_cents`; no
behaviour change is required, only the evidence wording and an explicit test.

The pinned artifacts contain a separate, unresolved contradiction (`A!Q2` and
`UST!C7` mention a Vorsteuerabzug / KZ 066). The portal has no KZ 066 deduction.
Adding one is **not** decided here and must not be implied by UI or docs.

### D-88: The tax-engine note is clean-room compliant and may be used

The owner clarified on 2026-11-23 that the tax engine contains **only publicly
accessible tax forms** and therefore does not violate the clean-room boundary,
regardless of what an artifact manifest says about the file. The document
`verification/tax-engine.md` in the sibling `ku-online` project may therefore be
read and used as a source for the EUE-095/EUE-103/EUE-126 formulas and cent
vectors. This supersedes the earlier, more restrictive reading of
[`PROVENANCE.md`](eur/cleanroom/PROVENANCE.md) for that document only; no pinned
artifact in this repository is edited by this decision, and all portal amounts
remain whole cents per [`AGENTS.md`](../AGENTS.md).

### D-89: Asset groups are one billing unit, receipts stay on the items

The owner decided on 2026-11-24 (issue #57) that several purchases that form
one economic unit — his example is a lens plus a separately bought
Streulichtblende — can be combined into an **asset group**. The decision:

- A group is its **own master record** (`ea_asset_groups`) with a brand, a
  name and a whole-percent business share. `ea_assets.ea_asset_group_id` is
  nullable; an ungrouped asset is billed on its own as before. The group's
  business share overrides the member assets' shares for scope and for all
  calculations; the member value is retained as information.
- A group is **one billing unit**: a business group produces exactly one
  EUE-055 withdrawal income entry (KZ 9040, receipt `GR-<group id>`) over the
  sum of the members' acquisition costs; a private group produces exactly one
  Eigenbeleg per year over the summed linear depreciation, capped at the sum
  of the acquisition costs. Member assets produce no individual withdrawal or
  Eigenbeleg while grouped.
- **Receipts remain attached to the individual assets** — this explicitly
  revises the earlier suggestion to attach them to the group. The existing
  per-asset document link (D-85) is unchanged; there is no group document
  store.
- Grouping is refused for an asset with a booked year (fail closed). Removing
  an asset from a group restores its individual booking.

All amounts stay whole cents. GWG and the private↔business transition remain
with #55; this decision does not touch them.

### D-90: A document position is an allocation; split and merge are two directions of the same link

The owner decided on 2026-11-24 (issue #59) that a single uploaded receipt can
contain several positions, and that several receipts can form one billing
group. Both directions reuse the **existing** `ea_asset_documents`
many-to-many link (D-85); there is no new position master table and no group
document store (D-89 stands). The decision:

- A **position** is an enriched pivot row: `label`, whole-cent `amount_cents`
  and `ordinal` on `ea_asset_documents`. The pivot stays the single source of
  truth for which receipt belongs to which item; existing links keep NULLs and
  remain valid (no backfill).
- **Split:** one `EaDocument` → N `EaAsset` items. Each item has its own
  acquisition cost, business share, useful life, depreciation plan and its own
  withdrawal/Eigenbeleg **while it is ungrouped** — this is what "billed
  independently" means. Over-allocating a receipt with a stored
  `total_cents` is refused (422); a partial allocation is allowed and reported
  as an open remainder.
- **Merge:** N `EaDocument` rows → one existing `EaAssetGroup`, implemented
  by assigning the documents' linked assets to that group. The group remains
  **one** billing unit (D-89); its share overrides member shares, so a grouped
  position is not independently billed. Document-to-group is transitive via
  member assets; the group only *displays* its members' receipts.
- Split (independent) and merge (one unit) are therefore mutually exclusive
  per item, not a double booking. Grouping a booked year still fails closed
  and detaching restores individual bookings.
- No `EaEntry` position type, no direct group-document ownership and no
  mandatory `Σ positions = total` are decided here; those remain open
  questions in issue #59. No clean-room artifact is changed.

The schema decision is recorded in `ea/04-data-model.md` (V074); all amounts
remain whole cents and every new query is brand-scoped.

### D-91: FinanzOnline is filled in manually from the portal's ODS-aligned values

The owner decided on 2026-11-24 (issue #61) that the Austrian tax declaration
is **entered by hand in FinanzOnline**, using the ODS *Ausfüllhilfe* from
`ku-online` as the field guide. The portal is therefore a **value provider and
working-paper tool**, not a filing client:

- No ELSTER/FinanzOnline client, electronic submission, XML return or qualified
  signature is in scope. Those are not blockers for the owner's workflow.
- The portal must instead expose **every value the Ausfüllhilfe asks for**, in
  the form and order of the pinned ODS sheets, so the owner can transfer it
  without recalculating: E1A/E1B codes, USt Kennzahlen, SV (including the booked
  `9225` entries), the income-tax fields (U13/U23/U24/U25/U26/U27/U29,
  J12/K12/N5/I12/I14/I16), and the monthly/project cross-checks.
- Values remain whole cents internally; the portal formats them for display and
  keeps the pinned rule logic (`features/eur/cleanroom/`). Where the portal
  deliberately deviates from the workbook (D-79 FSVG minimum, D-85/D-89/D-90
  asset/group conventions, D-86 travel structure), the deviation must be
  visible next to the value so the owner can decide what to enter.
- External tax review remains the acceptance gate; this decision does not
  claim tax correctness.

### D-92: The 25.11.2026 registration wave is an incident, not an authorized pentest

The owner decided on 2026-11-25 (issue #67) that the registration wave of
25.11.2026, 02:06–02:20 CET, is classified **"Nein / unklar"**: there is no
authorization for a penetration test. It is documented as a security incident,
not as an approved test, and no result is inferred from that classification.

- Host-side incident checks remain with the owner: accounts created in that
  window, source IPs, log correlation and any password resets. This host has no
  production access, so none of those checks is asserted here.
- The portal response is code hardening at `POST /api/auth/register`: an exact
  email-domain blocklist, count-first per-IP and per-domain budgets that count
  every attempt (including blocked and already-known addresses), and an
  opt-in, injectable MX/DNS check. Rejections use fixed German error bodies and
  a `registration.rejected` log schema without the email address.
- The five environment keys keep safe defaults; the effective production
  values and the host-side checks are human gates. The contract is in
  [Registration hardening](auth/05-registration-hardening.md).

### D-93: GWG only in the acquisition year; private assets always linear

The owner decided on 2026-11-25 (issue #55) that immediate expensing is a
**depreciation-method** rule with two boundaries:

- The GWG hint suggesting immediate expensing applies **only in the asset's
  acquisition year** (`purchase_date` year equals the displayed/selected year).
  In later years no GWG badge and no GWG hint are shown.
- An asset in the private directory (`scope === 'private'`, or the legacy
  `is_private_investment === true`) is **always depreciated linearly over its
  useful life** — never treated as an immediate GWG expense and never with a
  degressive plan. For a group member the effective (group) business share
  determines whether it is private; if a later group-share change makes it
  private, its open plan and the asset's method become linear automatically,
  while booked years stay untouched.

This decision fixes the depreciation method only. It does **not** introduce a
new private↔business transition workflow: the existing scope/business-share
handling, the Entnahme, the Eigenbeleg and `EaAssetCarryOver` remain unchanged.
A separate transition endpoint design would be a separate owner decision.

### D-94: No external tax review as an acceptance gate

The owner decided on 2026-11-25 (issue #61) that the external tax review is
**not performed**. It is therefore no longer an acceptance gate for the EÜR
work. The portal still makes no claim of tax correctness: the values are the
pinned ODS/cleanroom rules, and the manual entry in FinanzOnline under D-91
remains the owner's responsibility. This decision changes no cleanroom
artifact and no calculation rule.

### D-95: One dialog per booking type, no generic booking form

The owner decided on 2026-11-28 that the bookkeeping view has **no generic
"Neue Buchung" form**. Each booking type has its own button and its own dialog:
one for an expense, one for an income and one for creating an invoice. These
dialogs are the only entry points for bookings; a type's form is never rendered
inline as a page panel. The same pattern applies to further booking types.

The invoice dialog is a special case: the issued invoice PDF can be uploaded
there, and the invoice can be prepared as **unpaid** — already visible in the
bookkeeping view, but not yet effective. It becomes effective and is switched to
**paid** only when a payment date is entered; the switch is explicit, never a
silent backdating. An invoice correction is started from the invoice/booking
itself, not from a standalone correction form on the page.

This fixes the user-visible flow and its invariant. How "unpaid" is represented,
how the payment-date gate is enforced and how the contextual correction is
wired are implementation contracts in the feature specification and their
issues. The pinned accounting rules and the cleanroom artifacts are unchanged.

### D-96: SHA-Treffer mit abweichenden Metadaten ist ein Konflikt (superseded by D-123)

Am 2026-11-29 durch D-123 abgelöst: der SHA-Wert unterdrückt keinen Upload mehr
und erzeugt keinen Konflikt. Bisheriger Vertrag: lieferte ein Beleg-Upload den
SHA-256 eines bereits gespeicherten Belegs, aber einen abweichenden Monat oder
eine abweichende Belegnummer, antwortete die API mit **409** und nannte die
vorhandene Dokument-ID sowie Monat/Belegnummer. Es gab keine stille Umwidmung
eines Belegs. Identische Bytes mit identischen Metadaten blieben idempotent
(201, vorhandenes Dokument). Die Konfliktmeldung war deutsch und brand-scoped;
die Verschlüsselung und die Kontextbindung blieben unberührt.

### D-97: „Monat abschließen" ist ein echter Schreibschutz

Der owner hat am 2026-11-28 entschieden (issue #94): ein abgeschlossener oder
signierter Monat ist serverseitig gegen weitere Buchungen, Belege, Stunden,
Wareneingänge, Anlagen und Gruppenänderungen gesperrt. Der Abschluss verlangt
eine Bestätigung; das Wiederöffnen ist ein eigener, auditierter Endpunkt und
nicht bloß ein Statuswechsel. Bestehende Sperrprüfungen (Signatur, PDF,
Anlagen-Entnahme) bleiben die harten Grenzen und werden auf denselben zentralen
Guard umgestellt, damit die Meldungen nicht auseinanderlaufen.

Nachtrag 2026-11-29 (D-124, Issue #94): der echte Abschluss tritt nach dem
Upload des signierten PDFs ein.

### D-98: Die Rolle `accounting` nutzt den EA-Bereich

Der owner hat am 2026-11-28 entschieden (issue #95): `accounting` erhält die
Navigation zum EA-Bereich und Zugriff auf `/steuern` mit denselben
EA-Schreibrechten wie `admin`. Die Rolle bleibt auf den eigenen Brand
beschränkt und erhält keine Admin-Funktionen außerhalb der EA-Rechnung. Die
Rollenmatrix in `features/` und die E2E-Rollentests sind entsprechend
anzupassen.

### D-99: Reisekosten werden über die UI gebucht (superseded by D-126)

Am 2026-11-29 durch D-126 abgelöst: der Reisen-Tab ist kein reiner
Speicher-Flow für eine berechnete Reise mehr, er erstellt Eigenbelege und die
zugehörigen Buchungen. Bisheriger Vertrag: der Reisen-Tab war ein geführter
Speicher-Flow — berechnen, prüfen, mit Pflicht-Belegnummer speichern, auflisten
und löschen. Jahr und Monat kamen aus dem Cockpit, nicht aus einer hart
verdrahteten Konstante. Die bereits vorhandene Persistenz-API und die
`FR`-Zeile des Monatsberichts wurden damit sichtbar und wirksam.

### D-100: Wareneingang unterliegt der Belegpflicht

Der owner hat am 2026-11-28 entschieden (issue #98): Wareneingänge zählen für
die Signatur- und PDF-Vollständigkeit wie Journalbuchungen. Ein Wareneingang
ohne passenden Beleg im selben Monat blockiert Signatur und Monatsbericht; die
Fehlermeldung nennt die betroffenen Belegnummern. Die bestehende Ausnahme für
Systembuchungen (AfA `AV-…`, Gruppe `GR-…`) bleibt bestehen.

### D-101: Kein gesonderter Änderungsbeleg für den Batch-Edit

Der owner hat am 2026-11-28 klargestellt: beim Setzen des Betriebs-/Privatanteils
für mehrere Anlagegüter genügt die bestehende Dokumentation. Jede Änderung wird
im Audit-Log erfasst; das monatliche Übersichts-PDF fasst ohnehin alles zu
einem Dokument zusammen, das extern signiert und gespeichert wird. Es entsteht
deshalb **kein** zusätzlicher Änderungsbeleg pro Änderung oder pro Batch.

Nachtrag 2026-11-29 (Issue #113): die Entscheidung gilt unverändert für die
Anteilsänderung **je Anlagegut**. Die read-only Vorschau
(`POST /ea/assets/share-simulation`) schreibt nichts und ist kein Beleg; erst
die ausdrückliche Bestätigung übernimmt die geänderten Anteile über
`PUT /ea/assets/{id}`. Die Dokumentation bleibt das Audit-Log und das signierte
und gespeicherte Monatsübersichts-PDF — weiterhin kein gesonderter
Änderungsbeleg.

### D-102: Alle offenen Monate bis zum aktuellen Monat signieren

Der owner hat am 2026-11-28 entschieden: die UI bietet eine Sammelaktion, die
alle noch nicht signierten Monate bis einschließlich des aktuellen Monats
erfasst. Bereits vorhandene Signaturen bleiben unberührt; Monate ohne
vollständige Beleglage werden mit Grund übersprungen und in der Antwort
ausgewiesen. Die externe Signatur selbst bleibt eine bewusste Handlung des
Buchhalters — das Portal dokumentiert nur, was bereits signiert wurde.

### D-103: Schlankes PDF als Signaturvorlage

Der owner hat am 2026-11-28 entschieden: erzeugte EA-PDFs, die zur externen
Signatur vorgesehen sind, bleiben in der Dateigröße möglichst klein und ohne
dekorativen Aufwand. Fachliche Vollständigkeit und Lesbarkeit sind zu erhalten;
die PDF-Vorlage darf keinen Styling-„Firlefanz" enthalten.

### D-104: Interaktive Validierung statt nachträglicher Warnungen

Der owner hat am 2026-11-28 anhand der Buchungsliste entschieden: fachliche
Prüfungen gehören in das Eingabeformular und müssen dort das Speichern
unvollständiger Daten verhindern. Ein Hinweis in einer Übersicht nach dem
Speichern ist kein Ersatz für Validierung. Das gilt für alle EA-Eingaben, nicht
nur für die Buchungen: dieselbe Regel ist im Formular (beim Tippen/Verlassen
des Feldes und beim Absenden) **und** in der API (422) zu prüfen. Bestehende
unvollständige Altdaten bleiben korrigierbar. Einzige Ausnahme sind unbezahlte
vorbereitete Rechnungen (`paid_at === null`), die erst mit Zahlungsdatum
vollständig sein müssen. Reine Informationen — etwa der SV-Hinweis nur für Q2,
der GWG-Hinweis im Erwerbsjahr oder der Entnahme-/Eigenbeleg-Status — bleiben
bewusst nicht blockierend. Der Backend-Audit vom selben Tag ergänzt folgende
ausdrückliche Ausnahmen: der `WEB`-Hinweis zu KZ 9100 (eine Buchung darf zeitlich
vor dem Wareneingang liegen), EUE-055/056/057 (Entnahme-Status und
Plausibilität historischer Anlagenjahre), Systembuchungen `AfA`/`GR-…`, die
`ok:true`-Info-Checks `CODE`/`RENTAL`/`VAT` sowie die SV-Erinnerung. Umsetzung
und Ticketliste: [#116](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/116).

### D-105: Monatsabschluss mit unvollständiger Beleglage blockieren

Der owner hat am 2026-11-28 entschieden (issue #125): `POST /ea/month/close`
weist einen Monat mit fehlenden Belegen mit 422 und
`missing_receipts`/`count` zurück, **bevor** der Status auf `closed` wechselt.
Bereits geschlossene Monate bleiben idempotent abschließbar, und das
Wiederöffnen bleibt der auditierte Weg aus D-97. Konsequenz: ein Monat mit
Altdaten ohne Beleg ist erst nach Korrektur abschließbar; das ist gegenüber
dem ODS (nur ⚠-Hinweise) bewusst strenger und folgt D-104.

Nachtrag 2026-11-29 (D-118, Issue #125): die Sperre gilt nicht nur für fehlende
Belege, sondern für **jeden** Check mit `ok === false`.

### D-106: Kein Beleg-Upload ohne Monat und Belegnummer

Der owner hat am 2026-11-28 entschieden (issue #130): ein hochgeladener Beleg
muss `month` und `receipt_no` haben; das Portal prüft beide Felder interaktiv
vor dem Absenden, die API antwortet bei Fehlen mit 422. Es gibt keinen
zuordnungsfreien „Inbox"-Beleg mehr; OCR darf erst nach dem Upload laufen.
Damit kann jeder Beleg die Belegnummer einer Buchung im selben Monat erfüllen.

### D-107: Kategorie ist der Name der Einnahmen-/Ausgabenart

Der owner hat am 2026-11-28 entschieden (issue #128): eine **Kategorie** ist der
menschenlesbare Name der gewählten Einnahmen- oder Ausgabenart aus dem
gepflegten Katalog — die Zeile „Bezeichnung → E1A/E1B-Kennzahl →
Standard-Betriebsanteil" (`settings-and-references.md` §1.4, Zeilen 229/250;
EUE-007/008/009). `category` ist damit **kein Freitext und keine Belegart**,
sondern die dokumentierte Pflichtzuordnung zur Art: sie darf nie leer sein,
wird beim Wählen der Art aus dem Katalog gesetzt und bleibt als Namens-Snapshot
gespeichert. Die Kennzahl wird ausschließlich aus derselben Katalogzeile
abgeleitet (9040/9100/9160/9230 usw.), niemals aus `category` allein. Die UI
bietet ein einziges Pflichtfeld „Kategorie" (Select) statt Art-Select plus
Freitext; abweichend mitgesendete Werte weist die API mit 422 zurück.
Systembuchungen (`AfA`, `Entnahme`, `Eigenbeleg`, `Rechnung`,
`Rechnungskorrektur`) sind eine geschlossene zweite Namensklasse. Alte
Freitexte werden nicht still umgeschrieben, sondern im Bearbeiten-Dialog mit
„aus der Art übernehmen" angeboten. Der Begriff stammt aus der gepinnten
Anforderungsspezifikation und dort genau aus dem Katalog.

Nachtrag 2026-11-29 (D-119, Issue #128): „statt Art-Select plus Freitext" ist
überholt — das Art-Select (`kind_type`) bleibt die bindende Auswahl, `category`
ist die zusätzliche Pflicht-Katalogauswahl.

### D-108: KZ 9100 ohne Wareneingang speicherbar, aber bestätigt (superseded by D-117)

Am 2026-11-29 durch D-117 abgelöst: ohne WEB-Eintrag bleibt die Buchung ein
vorbereiteter Entwurf, der den Monatsabschluss blockiert. Bisheriger Vertrag:
der owner hat am 2026-11-28 entschieden (issue #124), dass eine Buchung mit
KZ 9100 ohne WEB-Eintrag speicherbar blieb, weil die Buchung zeitlich vor dem
Wareneingang liegen durfte (EUE-043 ist im Artefakt nur ein `•`-Hinweis und
nennt die FSVG-Ausnahme). Der Dialog verlangte eine einmalige, explizite
Bestätigung und zeigte danach einen sichtbaren, verlinkten offenen Posten; der
Check wurde **datengetrieben** (`ok: true` bei passender WEB-Belegnummer,
`ok: false` nur bei tatsächlich fehlendem Eintrag). Die harte Grenze war der
Monatsabschluss nach D-105. Ohne die Datengetriebenheit hätte D-105 jeden Monat
mit 9100-Buchung dauerhaft gesperrt.

### D-109: Wareneingangsart nur bei eigener Ausgabe Pflicht (superseded by D-121)

Am 2026-11-29 durch D-121 abgelöst: jede Wareneingangszeile verlangt eine
`expense_kind`. Bisheriger Vertrag: der owner hat am 2026-11-28 entschieden
(issue #131), dass eine Wareneingangszeile ohne Ausgaben-Art nur zulässig war,
wenn sie keine eigene betriebliche Ausgabe darstellte, sondern ausschließlich
die WEB-Dokumentation einer vorhandenen A-Buchung war. Trug die Zeile einen
eigenen Betrag (`WE…`-Belegnummer) oder gab es keine passende A-Buchung, war
die Art Pflicht (422); die stille 100-%-Annahme entfiel. Die Art bestimmte
Betriebsanteil und Klassifikation, **nicht** die Kennzahl — WEB ging unabhängig
von der Art immer in 9100 (EUE-099). Vorbelegung (zuletzt verwendete Art,
Lieferant, verknüpfte A-Buchung) hielt den schnellen Erfassungsflow erhalten.

### D-110: Betriebsanteil ist kein Teil des Kategorienamens

Der owner hat am 2026-11-28 entschieden: der menschenlesbare Name einer
Kategorie enthält **keinen** Privat-/Betriebsanteil (nicht „Laptop 40 % privat").
Der Anteil ist ein eigenes Feld **je Buchungszeile**: die Katalogzeile liefert
einen Vorgabewert (`share_percent`), der beim Wählen der Kategorie gesetzt und
bei Bedarf in 5-%-Schritten überschrieben wird. Die gepinnten Referenztabellen
bleiben unverändert; die Bereinigung der Namen und die Ableitung des
Vorgabewerts aus dem alten Suffix erfolgen in der Serviceschicht. Alte Namen
bleiben als Alias für bestehende Buchungen und den Import erhalten, erscheinen
aber nicht mehr in der Auswahl.

**Präzisierung (#170, 2026-11-29):** „beim Wählen der Kategorie gesetzt" gilt
nur, solange der Anteil nicht selbst eingetragen wurde. Ein bereits vorhandener
Anteil wird durch einen Kategoriewechsel **nie** überschrieben — weder der
gespeicherte Anteil einer bestehenden Buchung im Bearbeiten-Dialog noch ein
selbst eingetragener Wert im Anlegen-Dialog. Ohne Katalogvorgabe bleibt der
vorhandene Wert stehen; die Vorgabe ist ein Vorschlag, kein Rücksetzen. Ein
Anteil, der dem Nutzer gehört, ist damit nicht mehr still veränderbar (realer
Fall N-2026-001/002, bei dem sich `business_amount_cents` verdoppelt hätte).

### D-111: Eigene Kategorien anlegen und entfernen

Der owner hat am 2026-11-28 entschieden: im Einstellungs-Tab können eigene
Einnahmen-/Ausgabenkategorien angelegt und wieder entfernt werden, wenn sie
nicht mehr gebraucht werden. Jede Kategorie besteht aus Name,
E1A/E1B-Zuordnung und Vorgabe-Betriebsanteil; gespeicherte Brand-Listen bleiben
autoritativ. Entfernen ändert **keine** bestehende Buchung: deren `category`
ist der Namens-Snapshot aus D-107; eine entfernte Kategorie bleibt in Altdaten
sichtbar und im Bearbeiten-Dialog als Legacy-Auswahl erreichbar. Es gibt keine
stille Umwidmung und keinen Backfill.

### D-112: Euro pro Stunde anzeigen, intern ganzzahlig rechnen

Der owner hat am 2026-11-28 klargestellt: die Anzeige darf und soll ein
menschenlesbares Ergebnis in **Euro pro Stunde** zeigen. Intern bleibt alles
ganzzahlig: Geld in ganzen Cent, Zeit in ganzen Minuten, Berechnung mit
Integer-Arithmetik (kein Float, keine Nachkommastellen im State). Die
Umrechnung erfolgt erst beim Rendern aus Cent-pro-Minute bzw. Cent-pro-Stunde;
die zugrundeliegenden Werte und Prüfungen bleiben unverändert.

### D-113: Wirtschaftsgutarten und Vorgabe-Nutzungsdauer je Kategorie

Der owner hat am 2026-11-29 entschieden, dass die Einlage nach der Art des
Wirtschaftsguts unterschieden wird: bewegliche Güter (z. B. Laptop, Werkzeug,
PKW) werden mit dem Teilwert im Zeitpunkt der Einlage angesetzt und über die
Restnutzungsdauer mit KZ 9130 abgeschrieben; liegt der Einlagewert unter 1.000 €
netto, greift die Sofortabschreibung für geringwertige Wirtschaftsgüter.
Unbewegliche Güter (Gebäude) werden grundsätzlich mit den historischen
Anschaffungs-/Herstellungskosten (oder dem niedrigeren Teilwert) angesetzt und
mit KZ 9130 über 2,5 % bzw. 1,5 % pro Jahr abgeschrieben. Grund und Boden
unterliegt keiner laufenden AfA und erhält bei der Einlage **keine Kennzahl**;
erst eine spätere Veräußerung ist steuerlich relevant.

Die feine Unterteilung der Kategorien (Drucker, Kamera, Objektiv usw.) bleibt
ausdrücklich gewünscht — sie ist gute UX und erlaubt je Gutart eigene
Vorgaben. Jede Ausgabenkategorie mit einer AfA-Kennzahl (9130, 9134, 9135,
9500; E1B-Präfix wird vor der Prüfung entfernt) trägt **eine**
Vorgabe-Nutzungsdauer in ganzen Jahren (2–99). Sie wird beim Anlegen eines
Anlageguts im betrieblichen wie im privaten Verzeichnis vorbelegt und bleibt
je Gut überschreibbar. Kategorien ohne AfA-Kennzahl und Einnahmenkategorien
haben keine Nutzungsdauer; ein entsprechender Wert wird abgelehnt. Alte
Katalogzeilen ohne das Feld lesen sich als `null`.

Der Default-Betriebsanteil bleibt weiterhin ein eigenes Feld je Zeile (D-110)
und wird nicht mehr zusätzlich neben der Kategorie angezeigt; die Katalogzeile
liefert ihn als Vorgabe, die überschrieben werden kann.

### D-114: Gepinnte Zuordnung der Einlage-Arten

Der owner hat am 2026-11-29 festgelegt: `Sacheinlagen` und
`Nutzungseinlagen` sind Ausgaben und tragen die AfA-Kennzahl **9130**
(„Anlagegüter" im Kennzahlenkatalog); `Leistungstausch` existiert immer als Einnahme
**und** Ausgabe und trägt in beiden Richtungen **9040**. Für alle drei
Ausgaben-Arten ist der Betriebsanteil ausdrücklich **60 %** gepinnt. Die am
selben Tag zuerst festgelegte `9040`-Zuordnung der beiden Einlage-Arten ist
damit überholt: bewegliche private Güter brauchen die AfA-Kennzahl. Ohne
diese Zuordnung fielen die Arten auf den Journal-Fallback 9230 und den
pauschalen 100-%-Anteil zurück, obwohl die Seite die Werte als serverseitig
gepinnt ausweist. Die Zuordnung gehört in die serverseitige Default-Liste,
nicht in eine UI-Korrektur; eine gespeicherte Brand-Liste bleibt autoritativ
(D-111). Die Korrektur betrifft nur den gepinnten Default: bestehende
Buchungen behalten ihre gewählte Kategorie und ihren Anteil, und eine
einzelne Buchung darf den Betriebsanteil weiterhin überschreiben.

### D-115: Leistungstausch als eigene Buchungsart mit einer Aktion

Der owner hat am 2026-11-29 entschieden, dass eine Person für den
Leistungstausch **nicht zwei Buchungen** machen muss. Ein eigener Dialog
(D-95) erfasst Datum, Belegnummer, Beschreibung und je Richtung frei wählbare
Kategorie, Betrag und Betriebsanteil. Die Werte sind standardmäßig gleich und
der Betriebsanteil ist mit 100 %/100 % vorbelegt; ein Baranteil bzw. ein
kombinierter Rechnungsbeleg erlaubt abweichende Beträge und Prozentwerte. Ein
Speichern erzeugt in einer Transaktion genau eine Einnahme und eine Ausgabe
mit derselben Belegnummer und denselben Stammdaten. Die Kategorien kommen aus
den verwalteten Listen; die Kennzahlen werden daraus abgeleitet (D-107). Der
Monatsabschluss (D-97) blockiert beide Zeilen gemeinsam.

### D-116: Stunden tragen Datum und Uhrzeit

Owner decision 2026-11-29 ([#119](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/119)):
Stunden erfassen **Datum und Uhrzeit** statt eines Tags 1–31; Monat und
Sortierung folgen dem Zeitstempel, und Altdaten mit Tag *N* werden per Migration
auf den *N.* des Monats abgebildet. Formular- und API-Vertrag, Migration und
Abnahme stehen im Issue.

### D-117: KZ 9100 ohne Wareneingang bleibt ein blockierender Entwurf

Owner decision 2026-11-29 ([#124](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/124)):
ohne WEB-Eintrag bleibt eine KZ-9100-Buchung ein **vorbereiteter Entwurf** und
blockiert den Monatsabschluss; der WEB-Eintrag bucht implizit, und eine erst im
Folgezeitraum eintreffende Lieferung oder Zahlung verschiebt die Buchung in den
nächsten Monat. Details und Abgrenzung zu D-108 im Issue.

### D-118: Fehlgeschlagene Checks blockieren den Monatsabschluss

Owner decision 2026-11-29 ([#125](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/125)):
Der Monatsabschluss ist blockiert, solange ein Journal-Check `ok === false`
meldet; die Bestätigungsvariante ist verworfen. Das erweitert D-105 von
fehlenden Belegen auf alle fehlgeschlagenen Checks. Details im Issue.

### D-119: Kategorie ist Pflicht-Katalogauswahl, `kind_type` bleibt bindend

Owner decision 2026-11-29 ([#128](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/128)):
`category` ist **Pflicht**, aber eine Katalogauswahl und kein Freitext;
`kind_type` bleibt die bindende Art, und der Hinweistext in `JournalRules` wird
korrigiert. Das präzisiert D-107. Details im Issue.

### D-120: Beleg-Upload verlangt Monat und Belegnummer

Owner decision 2026-11-29 ([#130](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/130)):
`month` und `receipt_no` sind bei `EaDocumentController::store()` beide Pflicht
(422 bei Fehlen); im gebündelten Upload läuft OCR nach denselben Pflichtfeldern,
zuordnungsfreie Inbox-Uploads gibt es nicht. Das bestätigt D-106 unverändert.
Details im Issue.

### D-121: Jede Wareneingangszeile braucht eine Ausgaben-Art

Owner decision 2026-11-29 ([#131](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/131)):
Jede Wareneingangszeile braucht `expense_kind` (422 mit deutschem Feldfehler);
der schnelle Flow „nur Betrag und Belegnummer" entfällt. Das ersetzt D-109.
Details im Issue.

### D-122: Belegnummern-Vorschlag mit den Rechnungskreisen E und A

Owner decision 2026-11-29 ([#174](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/174)):
Der Belegnummern-Vorschlag nutzt die Rechnungskreise **E** (Einnahmen) und **A**
(Ausgaben) im Format `E-<YYYY>-<Nummer>` bzw. `A-<YYYY>-<Nummer>`; ein
zusätzliches Kreis-Segment gibt es nicht. Der Vorschlag bleibt überschreibbar,
bestehende importierte Nummern und die Suche werden nicht still geändert. Für
**2026** gilt die Ausnahme des Owners: die bereits begonnenen Rechnungskreise
bleiben, der Vorschlag ist dort nicht verbindlich und wird bei Bedarf
überschrieben; **ab 2027** ist E/A der Default. Details im Issue.

### D-123: Keine SHA-basierte Unterdrückung wiederholter Beleg-Uploads

Owner decision 2026-11-29 ([#92](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/92)):
Die SHA-basierte Unterdrückung entfällt ganz — dasselbe PDF darf mehrfach
importiert werden (eine Rechnung, mehrere Buchungszeilen, gleiche Bytes, gleicher
Tag, gegebenenfalls gleicher Betrag). Kein 409, keine stille Umwidmung, kein
n:m-Modell. Das ersetzt D-96. Details im Issue.

### D-124: Echter Monatsabschluss nach dem signierten PDF

Owner decision 2026-11-29 ([#94](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/94)):
Der **echte** Abschluss tritt nach dem Upload des signierten PDFs ein; die
Schreibpfade des Monats sind serverseitig gesperrt, das Schließen verlangt eine
Bestätigung, und das Wiederöffnen ist ein definierter, auditierter Weg. Das
präzisiert D-97. Details im Issue.

### D-125: `accounting` erhält Navigation und `/steuern`

Owner decision 2026-11-29 ([#95](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/95)):
Die Rolle `accounting` erhält Navigation und `/steuern` samt den im Issue
benannten EA-Schreibpfaden, ohne fremde Brands und ohne Admin-Funktionen. Das
bestätigt D-98. Details im Issue.

### D-126: Reisen-Tab erstellt Eigenbelege und Buchungen

Owner decision 2026-11-29 ([#97](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/97)):
Der Reisen-Tab ist kein reiner Rechner mehr — er erstellt Eigenbelege inklusive
Übernachtung (die einen eigenen Beleg haben kann) und die zugehörigen Buchungen;
Monat und Jahr kommen aus dem Cockpit, D-83a wird sichtbar. Die
„nur Rechner"-Variante ist verworfen. Das ersetzt D-99. Details im Issue.

### D-127: Wareneingang zählt für die Belegpflicht, weitere Quellen geprüft

Owner decision 2026-11-29 ([#98](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/98)):
Wareneingang zählt für die Belegpflicht — fehlende Belege blockieren Signatur und
PDF (D-100 bestätigt); die zusätzlich verlangte systematische Prüfung aller
monatsrelevanten Quellen mit Belegnummer ergab keine weitere offene Quelle.
Details und Prüfergebnis im Issue.

### D-128: Grund und Boden ist ein Sonderfall ohne AfA

Owner decision 2026-11-29 ([#151](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/151)):
Grund und Boden ist ein **Sonderfall im Modell** — ohne AfA-Kennzahl und ohne
Nutzungsdauer; Gebäude werden mit 2,5 % bzw. 1,5 % abgeschrieben, bewegliche
Güter wie bisher (Teilwert, 9130, Sofortabschreibung unter 1.000 € netto). D-113
und die AfA-/Eigenbeleg-/Monatsabschlussregeln bleiben unangetastet. Details im
Issue.
