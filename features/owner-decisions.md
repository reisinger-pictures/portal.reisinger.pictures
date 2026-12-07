# Owner Decisions

This is the canonical current contract for owner decisions D-1 through D-138. Apply these decisions unless a later reviewed decision replaces one. Each entry is one binding sentence; where a decision has context, consequences or rejected alternatives beyond that sentence, they live in the reference the entry names — a GitHub issue where one carries the decision, otherwise the domain specification. Implementation status belongs in GitHub issues; security findings additionally carry a machine-readable status in `ratchet.findings.json` (human record: `features/security/`).

## Operations and deployment

### D-1: SFTPGo and backend identity

Run SFTPGo and the backend as `1002:82` — the uid of the website tree they write and its group — and never compensate a non-owner uid with world-writable file modes (OPS-3). See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) and [deployment](../deployment/README.md).

### D-2: FTP inbox directory provisioning

Create `ftp/<ftp_slug>` in software before saving the slug or creating the SFTPGo account, with owner `1002:82`, mode `2775` and setgid; a provisioning failure fails the operation and never triggers a recursive `chown` of the website tree. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-3: Main branch protection

Do not enable branch protection on `main`; this is an intentional owner trust decision, not a code issue.

### D-4: Production secret handling

The production `.env` stays gitignored, unencrypted and unrotated and no secret manager is required, while secret values are never committed or exposed. See [environment and secret hardening](security/env-hardening.md).

### D-5: Host storage

Assess storage capacity for the deployment host; developer-machine capacity is not a proxy for deploy-host capacity.

### D-6: API throttle limit in CI

Keep `API_THROTTLE_LIMIT=1000` in `backend/.env.ci` and document `60` as the production-intended value in `backend/.env.example`; neither the production value nor the application default changes as part of this CI adjustment.

### D-49: MariaDB in production, SQLite for tests (superseded by D-64)

Superseded on 2026-11-04 by D-64: production ran MariaDB 11.4 while local development and PHPUnit used SQLite, and that engine divergence with its MariaDB-specific migration SQL and its untested production database behaviour no longer applies. See [PostgreSQL cutover](infrastructure/30-postgres-cutover.md).

### D-64: PostgreSQL 16 is the production engine

**PostgreSQL 16 is the sole production engine**, replacing D-49, in production as well as in local development, CI and PHPUnit; `pdo_pgsql` ships in the runtime image, driver branches stay explicit (`getDriverName() === 'pgsql'`, never a silent MySQL fallback), a migration must build the schema from scratch, a driver-gated skip of a production invariant is a defect, deployed migrations are immutable again from V053 on, email identity is case-insensitive by construction (`lower(email)` plus a functional unique index) and no rollback exists beyond a restore from a PostgreSQL backup. Issue [#8](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/8), [PostgreSQL cutover](infrastructure/30-postgres-cutover.md).

### D-52: Watchtower keeps supervising `portal_backend`

Watchtower keeps recreating `portal_backend` once a day, pulling it by tag (`ghcr.io/reisinger-pictures/portal-base:8.5`); the bind-mounted code and the `1002:82` identity (D-1) survive the recreate, and the unpinned base image stays an accepted residual. See [production operations runbook](infrastructure/29-production-operations-runbook.md) §2.

## Test and repository structure

### D-7: Sentence-aware i18n check

The i18n scanner groups adjacent `JsxText`/`JsxExpression` siblings into one prose run, ends it at a nested element or fragment, and stays a hard failure that favours under-counting over false positives. See [i18n contract](tech/06-i18n-internationalization.md).

### D-8: Admin E2E organization

Organize `frontend/tests/e2e/admin/` by domain like the other domain directories, and treat that reorganization as a separately planned task rather than incidental cleanup. See [E2E test strategy](e2e-test-strategy.md).

### D-19: Management organization view tests

Maintain unit-test files for both `ManagementOrgsView` and `ManagementOrgDetailView`.

## UI and dialog behavior

### D-9: Sidebar portal name

Let the portal name in the sidebar wrap; do not silently truncate it.

### D-10: Main-scoped E2E dialogs

Keep E2E dialog locators scoped to `<main>`; a dialog outside that landmark is fixed in its rendered structure, not by weakening the test scope.

### D-11: Shared modal layout

`ModalShell` provides named heights from statically declared classes and the `bodyHead`/pinned slots, which are introduced together with the consuming-dialog migration — never as unused shell API or as a parallel hand-rolled bounded layout. See [dialog height contract](tech/08-dialog-height-contract.md).

### D-12: Dialog initial focus

The shell focuses the dialog's React `autoFocus` target, otherwise its close control, stays the sole focus manager, captures the return-focus target before mounting content and never autofocuses a destructive action.

### D-13: Modal width API

`ModalShell.maxWidth` accepts only `'2xl'`.

### D-14: Coupon drawer dismissal

Escape and backdrop dismissal in `CouponFormDrawer` trigger the same unsaved-change warning as close and cancel.

### D-18: Modal test IDs

`ModalShell` and `ModalDialogShell` accept an optional `testId`; never add a wrapper solely to attach `data-testid`.

### D-20: Delete action on dialog shell

`ModalDialogShell` has no `editing` prop: its delete action renders only when `onDelete` is supplied, and that handler is supplied only when a deletable record exists.

### D-21: Domain editing state names

Keep domain editing state distinct from generic shell state in `TextSnippetModal`, `ProductModal`, `CustomerModal`, `CouponFormDrawer`, `ProjectModal` and `PhotoJobModal` (`snippet`, `product`, `customer`, `coupon`, `project`, `photoJob`); external prop names change only by a new decision.

## Product, privacy, and security

### D-15: Age-proof retention

The current policy has no age-proof deletion path or retention limit, and none is introduced without a new owner decision.

### D-16: Payment-related personal data documentation

Document the technical handling of the payment- and fraud-defense identifiers — the provider payment ID, the payment-attempt reference, the checkout fingerprint, IP addresses and hashes, the payment status and Turnstile data — while legal purpose, lawful basis, retention and deletion/anonymization stay an explicit DPO/legal-owner decision; with D-63 the same documentation duty covers Mollie's payment and attempt identifiers.

### D-17: Duplicate mail and prompt-injection policies

Preserve valid activation/reset tokens instead of replacing them on duplicate requests and claim lifecycle reminders atomically before enqueue, without blanket queue uniqueness (an SMTP retry may duplicate a copy but never a charge or a state transition); and treat AI context as untrusted input whose model has no tools, retrieval or action authority, where delimiter encoding is no guarantee against prompt injection and the bounded metadata output is never saved without a human click. See [email system](infrastructure/02-email-system.md) and [AI service architecture](ai/01-ai-service-architecture.md).

### D-22: FTP directory provisioning failure status

Return HTTP `503` without `Retry-After` for FTP inbox provisioning failures on both the credential-reset and the slug-setting path, and keep `422` for invalid portal prerequisites. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-48: The contact sheet ships as a collection, and the customer link carries the external sheet only

The bulk export is a **second document** — one tile per profile on A4, at most 25 profiles, exactly one photo per profile, same per-variant privacy split — where a foreign-brand profile or an unresolvable id fails the whole export with 404 instead of silently narrowing it; the shared link replaces the authenticated download as a seven-day brand-bound bearer token that can carry only the external variant, never appears in a log line or error message, answers every failure with the same 404, names skipped profiles by count, and is deliberately neither revocable before expiry nor free of the opaque profile ids in its payload. See [model contact sheet export](crm/07-model-contact-sheet-export.md).

### D-50: The proxy trust boundary stays at the direct peer

The backend keeps trusting the **direct peer** (`trustProxies(at: 'REMOTE_ADDR')` in `backend/bootstrap/app.php`) and reads the forwarded chain from the right, and the residual — any container on `webnet`/`portal_internal` can forge one client address, which reaches no authentication and no data — stays accepted because the alternatives change the `proxy-stack` topology or break on every Caddy recreate. See [card-testing protection](security/card-testing-protection.md).

### D-55: The CSP allows the Cloudflare challenge origin; Turnstile stays switched off

The CSP allows `https://challenges.cloudflare.com` in `script-src`, `frame-src` and `connect-src` as the pure technical precondition of the card-testing rollout, while Turnstile itself stays **off** (no `TURNSTILE_SITE_KEY`, no `TURNSTILE_SECRET`), so the challenge branch does not run and the attempt limits, account age and provider-side rules keep enforcing the contract. See [content security policy](security/content-security-policy.md) and [card-testing protection](security/card-testing-protection.md) §12.

## CI and pricing/API access

### D-23: Documentation-only CI filtering

Documentation-only changes may skip the full CI pipeline: keep `paths` with `'**'` as the sole positive pattern, retain the re-inclusions for `features/infrastructure/**`, `features/ai/**`, `features/security/**` and `features/e2e-test-strategy.md` plus Dependabot manifest/lockfile coverage, and never replace the filter with a blanket Markdown ignore. See [CI workflow](../.github/workflows/ci.yml).

### D-24: Frontend Stripe publishable key

**Retired 2026-11-16 (#58):** no Stripe key reaches the frontend, so there is no publishable key, no live-key build gate and no `STRIPE_TEST_BUILD` switch; the surviving rule — a declared production build must not carry a test value — applies to the `VITE_*` values that still ship. See [environment and secret hardening](security/env-hardening.md).

### D-25: Live Stripe secret rotation

**Retired 2026-11-17:** with no Stripe account and no Stripe credential (D-63) there is nothing to rotate; the rule that produced the decision — a provider secret is never exposed or committed, and an unneeded secret is removed rather than kept "in case" — stays in force. See [environment and secret hardening](security/env-hardening.md).

### D-26: Mollie self-test coverage

`POST /api/management/settings/mollie-check` always returns the five strict checks `key_mode`, `webhook_url`, `methods`, `account` and `readiness`; E2E asserts only the environment-independent contract and provider-dependent statuses are tested in PHPUnit against the faked SDK seam. See [Mollie payments](infrastructure/30-mollie-payments.md).

### D-27: Full license terms access

`GET /api/settings/license-terms` requires `auth:api`, `throttle:api`, then `super_admin`, in that order (anonymous `401`, authenticated non-super-admin `403`). See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md) and [volume licensing presets](infrastructure/27-volume-licensing-presets.md).

### D-28: Public license pricing projection

`GET /api/settings/license-pricing` stays public and returns only `pricing_strategy` and `volume_pricing` from the same context resolution and volume-pricing projection as the privileged endpoint. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md).

### D-29: Local storage serving

Keep Laravel's local-disk `serve` disabled: authenticated media delivery goes through `FileDeliveryController`, never through a public storage route. See [file delivery](delivery/03-file-delivery-controller.md).

### D-30: Management access to full pricing terms

Gate every UI consumer of the full license-terms payload to super-admin users.

### D-31: Website license-terms import (superseded by D-62)

Superseded on 2026-11-01 by D-62: the website no longer imports the full terms and never holds portal credentials — it reads the nine package-calculator inputs from the public `calculator-terms` endpoint, while the full parameter set stays super-admin only (D-27).

### D-32: Public license catalog

`GET /api/settings/license-catalog` stays public with `throttle:api` and projects customer-facing catalog prices only, never internal calculation parameters. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md).

### D-62: Public calculator terms endpoint

`GET /api/settings/calculator-terms` stays public with `throttle:api` and serves exactly the nine package-calculator inputs under their public `calc_*`/`srp_*` wire names — deliberately public because the derived prices are published — while the full payload and its unprefixed internal keys remain `super_admin` only (D-27). See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md).

### D-33: Dependabot CI secrets

**Retired 2026-11-17** for its Stripe half (D-63 removed the test-mode values); the surviving half stays in force: the Dependabot branch push is the authoritative CI run, the duplicate E2E matrix is skipped on its `pull_request` event, and any future secret belongs in Dependabot secrets as well as in Actions secrets and is visible to checked-out PR code.

### D-34: CI evidence for auto-merged Dependabot heads

For an auto-merged Dependabot commit, accept the green Dependabot-branch push run only when its tree matches the merged `main` tree; a manually pushed head still requires green CI for that exact head.

### D-47: The brand overlay wins over the settings row for the pricing strategy

The per-brand pricing strategy is written through the brand-settings overlay (`brand_config.pricing_strategy`) and resolved in exactly one place (brand overlay → the brand's own settings row → the canonical `rp` row → `scope_licensing`), where `pricing_strategy` deliberately has no config default, unknown values are ignored, every direct read goes through the resolver, and the editor shows the mode in force with its source but carries the overlay value, never the effective one; the gallery's own `licensing_mode` still wins. See [pricing strategy](infrastructure/17-pricing-strategy-pattern.md) and [brand settings overlay](infrastructure/22-brand-settings-overlay.md).

## FTP import

### D-35: Bounded inbox batches

An inbox above `ftp.import.max_files` (default `20`) is processed in stable order up to the file-count or batch-byte limit and returns success with the remainder left for later runs, while a single file over `ftp.import.max_file_bytes` (default `20 MiB`) or a first file over `ftp.import.max_batch_bytes` (default `100 MiB`) stays a visible failure. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-36: Event-driven background import

An SFTPGo upload event enqueues background import work that chains bounded batches while eligible files remain, a page open triggers a one-shot catch-up for lost events, there is no polling or sweep job, and nothing is imported without a photographer-selected target gallery. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-37: Quarantine of unimportable files

After a configurable number of failed attempts, move a permanently unimportable file to a discoverable quarantine subdirectory where SFTP and the UI keep it visible; never delete it. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-51: The photographer changes the camera password themselves, confirmed by the current password

A photographer changes their own camera password, confirmed by entering the **current** camera password which only SFTPGo can verify (the portal stores no camera password), and the portal generates the new password in the camera charset and shows it once; the reset endpoint stays the explicit recovery path next to the confirmation, and the current password travels only in the Basic-auth header, never in a query string; the confirmation is a guard against accidental rotation, not against a hijacked portal session — the recovery path stays reachable with the session alone, and making it admin-only is out of scope. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.16b.

### D-53: The SFTPGo admin pair is the only managed credential path

Manage exactly one SFTPGo credential pair (`SFTPGO_ADMIN_USERNAME`/`SFTPGO_ADMIN_PASSWORD`) with the JWT fallback as the final mechanism: `SFTPGO_API_KEY` stays unset in production and its compose placeholder stays documentation for a renamed admin access. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.15.

### D-54: The SFTPGo admin bootstrap stays a compose value

`SFTPGO_DATA_PROVIDER__CREATE_DEFAULT_ADMIN=true` stays a hardcoded value of the versioned compose file, not a host `.env` variable, because it has no secret relation and must be effective before the first start. See [FTP cutover checklist](infrastructure/19-ftp-cutover-checklist.md) §2.

### D-56: Remote FTP revocation remains fail-closed if local persistence fails

When SFTPGo revocation succeeded but the following local role-update or user-delete transaction failed, do not recreate the remote account or restore a camera password: keep the truthful `revoked` status and the still-existing rows, return an error and let an administrator retry the local change. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.16.

### D-57: Organization default roles are explicit, scoped bulk grants

An organization's default role is `client` (also for `null`), `power_user` or `org_admin`, applies when a user joins through domain auto-join, org-admin creation or an accepted invite, rewrites no existing user, is never granted by `OrgController::syncUsers()`, is changeable only by portal admins, and never takes the values `photographer`, `admin` or `super_admin` because those exceed the organization's scope. See [organization core](b2b/01-organisation-core.md#24-per-organization-default-role).

### D-59: A symlinked or escaping inbox path is an operational failure

`FtpInboxImporter` resolves the inbox and the account home with `realpath()` and refuses the walk unless the inbox is a directory inside the home: such a state means a host, ACL or provisioning defect and is reported as an operational failure (error log plus visible failed import), never as a quiet empty run or a new photographer-facing status. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md).

### D-60: `users.ftp_slug` is authoritative; a rename is a provisioning run

`users.ftp_slug` is the single source of truth for both the SFTPGo account and the inbox directory, so a rename is a provisioning run through the lock-aware slug-change path, reconciliation never adopts a remote name it finds as truth, and drift is reported as its own finding in both directions at the set level. See [FTP upload pipeline](infrastructure/19-ftp-upload-pipeline.md) §7.16a.

### D-61: The certificate download reads the certificate the service actually presents

The management download of the FTPS certificate is sourced from the live TLS handshake of the running SFTPGo binding, not from a file copy or a mounted volume, only the public certificate leaves the portal, and an unreachable service fails visibly instead of serving a stale file. See [camera setup](../deployment/kamera-einrichtung.md).

## Payouts

### D-58: A refund after month close is a negative correction in the next statement

Payouts run one month in arrears and a closed statement is immutable: a refund arriving after approval or payment — including a full refund that moves the order to `refunded` — becomes an explicit negative correction line with the originating order in the next open statement, deducted from the following payout and never a silent change of a total. See [payout system](infrastructure/04-payout-system.md).

## Rate limiting, access grants, and runtime requirements

### D-38: Prioritized atomic rate limiting

Convert only the prioritized security- and billing-relevant counters to the atomic check-then-count pattern, each with its own deterministic concurrency test; the remaining framework `throttle:` routes and direct `RateLimiter::hit()` counters keep framework behaviour as a documented limit. See [review closure](security/2026-10-18-review-closure.md).

### D-39: Re-validate existing gallery grants on read

Re-validate existing gallery grants against the current selection-gallery and subtree safety when they are read, not only when granted: a grant that became unsafe is fail-closed and loses access.

### D-40: One sorted lock set in `OrgController::syncUsers`

Lock the org row, the actor row and the member rows in one sorted set so two concurrent syncs of one org cannot deadlock, with the org→user order shared by invite redemption, the deferred reset auto-join and `OrgController::destroy()`; the org row serialises syncs of one org rather than every `users.org_id` write, and the proof needs two real database connections. See [review closure](security/2026-10-18-review-closure.md) and `backend/tests/scripts/org-sync-deadlock-postgres-probe.sh`.

### D-41: The contact sheet reports omitted photos

The contact sheet states how many photos it omitted and why (byte, dimension, pixel or MIME check) instead of dropping them silently. See [contact sheet export](crm/07-model-contact-sheet-export.md).

### D-42: `ext-gd` is a declared platform requirement

Declare `ext-gd` in `composer.json`; the contact sheet and the image processor depend on it unconditionally, so it is a platform requirement rather than an undocumented runtime assumption. See [contact sheet export](crm/07-model-contact-sheet-export.md).

### D-43: The direct gallery assignment offers delivery galleries only

A direct gallery assignment to a user may carry delivery galleries only: a newly requested non-delivery gallery is rejected by the API and not offered in the UI, an already assigned gallery is not silently revoked by an unrelated save, and a selection gallery reaches a client through an invite.

### D-44: A re-resolved actor keeps its validated transient claims

When media delivery and the photo download re-resolve a registered actor from the database, they carry the transient claims the request's token was validated with onto it, and the authorization layer re-validates them against the live invite state; a token carrying gallery claims without invite provenance is carried as it is.

### D-45: The gallery notification subscription has its own table

A gallery notification opt-in is a subscription in its own table (`gallery_notification_subscriptions`), never a grant: it must not create access or keep a gallery reachable after the justifying membership was revoked, the migration moves the subscription state without deleting the ambiguous pivot rows, and that residual is cleared deliberately per verified row with `notifications:prune-legacy-opt-in-grants`. See [email system & notifications](infrastructure/02-email-system.md) and [AD-9](tech/07-architectural-decisions.md).

### D-46: The group notification subscription has its own table

A group notification opt-in is likewise a subscription in its own table (`group_notification_subscriptions`), never a grant: it must not create access, must not outlive the membership and must not be destroyed with the grant, the migration moves the state without deleting the ambiguous pivot rows, that residual is cleared deliberately per verified row with `notifications:prune-legacy-group-opt-in-grants`, and the preferences endpoint names no group the caller can no longer reach. See [email system & notifications](infrastructure/02-email-system.md) and [AD-10](tech/07-architectural-decisions.md).

### D-63: Mollie collects the payment; the portal issues the invoice and offers only non-BNPL methods

Mollie is a payment collector only: the portal writes the `invoice_snapshots` row before the provider call, renders the invoice itself, enqueues the invoice mail only after a verified `paid` and sends no order lines; the BNPL/instalment families are rejected at configuration time, the allowed methods are an explicit portal-side allowlist where only methods demonstrably cheaper than credit card are admitted and a payment that cannot issue order lines is never offered, `MOLLIE_WEBHOOK_URL` must be set, HTTPS and reachable in every environment (otherwise `503`, no attempt, no fallback), and there is one online payment option with no provider selector. See [Mollie payments](infrastructure/30-mollie-payments.md).

### D-66: Data artifacts may be copied from the sister project; engine code and formulas may not

The owner lifted the clean-room boundary for one byte-exact copy step on 2026-11-22 (`ku-online@75f230c`) for derived data and specification artifacts, pinned by SHA-256 and byte count in `MANIFEST.json` and read through one decimal-to-integer-cents boundary, while no engine code, class, method, formula, cell-reference dump, source schema or raw workbook dump may be copied. See [clean-room provenance](eur/cleanroom/PROVENANCE.md); the still-missing documents and expanded vectors are requested in `ku-online#45`.

### D-67: Degressive AfA is an in-scope product extension, outside the 131-rule floor

The degressive AfA (`DEG-001`…`DEG-015`) is an explicit product extension reported outside the clean-room floor of 131 `EUE-*` rules: the rate is selectable from 1 % to 30 % and constant per asset, the half-year rule applies in the acquisition year, the switch to linear is allowed once, only from the second year and only with a reason, booked years are never rewritten, and the open questions of scope, useful life, GWG interaction and private use stay a documented caveat — the external review that would settle them is not performed (D-94), which is no implementation blocker. See [`degressive-afa-rules.json`](eur/cleanroom/artifacts/business-rules/degressive-afa-rules.json).

### D-68: Reuse of PHP/React implementation work from the sister project is allowed

`ku-online` PHP and React implementation work is the owner's own code and may be evaluated and reused; the clean-room boundary of D-66 covers the **Clean-Room-Basis and its spreadsheet/raw-dump artifacts only**, so fachliche Wirkung, values and roundings still come from `domain-rules.json` and the pinned artifacts while the portal keeps its own interfaces, integer-cent/minute model, brand scoping, tests and German UI, and parity vectors stay authoritative. See [D-66](#d-66-data-artifacts-may-be-copied-from-the-sister-project-engine-code-and-formulas-may-not) and [clean-room provenance](eur/cleanroom/PROVENANCE.md).

### D-69: Two installable PWAs — one for the portal, one for the bookkeeping view

Both the portal (service-worker scope `/`, manifest `/site.webmanifest`) and the bookkeeping view (scope `/steuern`, manifest `steuern/manifest.webmanifest`, name „Einnahmen Ausgaben Rechnung") are installable PWAs sharing one app shell, no second bundle and no second auth flow, caching neither `/api/` nor any authenticated response, with an unchanged CSP and one `<link rel="manifest">` that the `/steuern` view swaps while mounted — which supersedes the clause in the EAR UI contract that excluded a second service worker. See [EAR UI contract](ea/05-ui.md).

### D-70: Parity vectors may be derived locally from the pinned rule catalogue

Parity vectors may be derived **in this repository** instead of waiting for `ku-online#45`, exclusively from the pinned `domain-rules.json`, the pinned requirement documents and already pinned fixtures (never from the workbook, the Clean-Room-Basis, engine code, formulas or cell references), each naming the `EUE-*` rule and the pinned parameter value it instantiates, as data only; a derived change carries a deliberate `artifact_version` bump, updated SHA-256/byte counts and updated integrity fixtures. Issue [#23](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/23), [clean-room provenance](eur/cleanroom/PROVENANCE.md).

### D-71: The pinned OpenAPI contract is reference information, not a portal API contract

The OpenAPI document pinned in the clean-room handoff is information delivered with the handoff, never used in portal tests and not to be used productively: the portal's own contract is [`ea/06-api-contracts.md`](ea/06-api-contracts.md), and tenant/permission scopes, `Idempotency-Key`, `409`/`429` idempotency and rate-limit contracts and `POST /integrations/invoices` are not portal requirements and are not claimed as implemented. Issue [#26](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/26).

### D-72: No service-to-service scope tokens for the ku-online client

The service-token scope requirement for the ku-online client (`invoices:write`, `documents:write`, `verification:read`) is **removed**, consistent with D-71: a future server-to-server integration needs its own decision and contract, and `ModelAccessToken` stays a 24-hour magic link that is not a service-token substitute. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-73: Transient guest grants as structured abilities behind a custom guard

Transient guest rights (guest id, redeemed invites, gallery grants) are **structured Sanctum abilities** behind the custom `sanctum_transient` guard that hydrates the DB-less `User` — no dummy row, no persistent `GuestSession` — and abilities are transport, not decision: `sanitizeTransientClaims()`/`filterGuestTransientClaims()` revalidate against live invite state on every request (D-39, D-44) and roles are never copied into abilities (D-78). Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-74: Keep the guard name `api`, swap only the driver

The guard name `api` stays unchanged and only the driver changes from `jwt` to Sanctum, which keeps the roughly 541 call sites untouched while `management`/`super_admin` middleware and the `Role` model behave identically. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-75: Two httpOnly cookies with Sanctum tokens, no PHP session

Credentials are carried in two httpOnly cookies (`rp_jwt`, `rp_jwt_refresh`) holding Sanctum tokens; there is no PHP session and no `/sanctum/csrf-cookie` endpoint, and the existing double-submit CSRF strategy stays. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9) and [CSRF strategy](security/csrf-strategy.md).

### D-76: Keep `/api/auth/refresh` as a shim with unchanged windows

`/api/auth/refresh` stays a compatibility shim with the unchanged 240-minute access window and seven-day refresh window; frontend refresh handling adapts to the credential format only. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-77: Signed links move completely to HMAC — JWT package removed

`php-open-source-saver/jwt-auth` is removed entirely, including as a signature library, and every signed-link use — the seven-day shared links and offer tokens of D-48 — moves to HMAC/`URL::temporarySignedRoute` with the D-48 contract re-proved (validity, non-revocability, generic 404, no leakage) by characterization tests added before the change. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-78: Roles are never copied into stored abilities

Roles stay live database queries in `AuthorizationService` and are never copied into stored Sanctum abilities, which would create a second, drifting authority source; only transient rights travel as abilities (D-73). Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

## EÜR re-verification (issue #53)

### D-79: Keep the corrected FSVG minimum of 110,22 € (EUE-131)

Keep the corrected, internally consistent FSVG pension minimum of **110,22 €/month** for 2025/2026 (103,69 € for 2024); the ODS workbook's 101,95 € is a documented formula defect (`Freiberufliche (FSVG)` vs `Freiberufler (FSVG)`) and gets no parity fallback. Evidence: `features/eur/cleanroom/rules.json` (EUE-131) and `features/eur/cleanroom/re-verification.md`.

### D-80: Internal-only invoice takeover — no external integration API

The invoice takeover is inside the portal: the rest of the portal software may add bookings, nothing external is in scope, and there is no public import endpoint, machine credential, scope-token contract, `Idempotency-Key` requirement or rate-limit contract — the external-API pillar of issue #53 is a deliberate N/A. See D-71 and D-72.

### D-81: Externally signed PDFs — verify on upload, no public `/verify`

The portal produces the PDF, the user downloads it, signs it with an external provider and uploads it back; there is no public `/verify` endpoint, the upload verifies the signature in addition to the existing SHA-256/JWT content binding, and no QES or trust-chain claim is made while `pdfsig` stays out of the image.

### D-82: Tesseract-deu is approved for the deployment image

German Tesseract language data (`tesseract-deu`) belongs in the deployment image so receipt OCR can be implemented, and `poppler-utils` (`pdftoppm`) is approved for the same image so PDFs can be rasterised before Tesseract (#160); ImageMagick is not used for PDF rasterisation, and OCR results stay advisory metadata that never overrides bookings or server-authoritative values.

### D-83: Migrations approved for travel persistence and the WEB data model

New migrations are approved for travel-trip persistence and for the WEB data model (`business_share`, `expense_kind`, `supplier`, `WE*` receipt numbers, required fields), while the general [migration policy](../backend/AGENTS.md) stays in force: documented schema, backfill and rollback decision first, deployed migrations never modified, required seeding per the backend rules.

### D-84: PHP CMS/PAdES parser for signed-PDF upload verification

The upload-time signature check of D-81 uses a **PHP CMS/PKCS#7-PAdES parser** in the deployment image, an owner-approved dependency change like D-82, with `pdfsig` still excluded, no public `/verify`, no QES/trust-chain claim and no change to the existing SHA-256/JWT content binding — a successful check means a verifiable signature over those bytes, not a trusted signer. See [EAR data model](ea/04-data-model.md).

### D-85: Per-year asset directories with a separate private directory

The Anlagenverzeichnis is kept **per Wirtschaftsjahr** — entries duplicated per year and carried forward automatically onto one stable master record whose evidence receipts are never duplicated per year — and there are two separately managed directories: business assets book a tax-deductible depreciation, private assets produce a **Beleg der Nutzungseinlage** that documents the theoretical depreciation, a deliberate deviation from EUE-054 that routes sub-50 % assets to the private directory; the private↔business transition stays open in issue [#55](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/55). [D-130](#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) präzisiert die Grenze auf ≤ 50 % und die Planlänge der Nutzungseinlage. [D-133](#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112) ersetzt die frühere Aussage „never creates a journal expense": der Beleg bleibt zusätzlich bestehen, und der gekappte Betriebsanteil wird am 31.12. als AfA-Ausgabe gebucht. See [V071 decision](ea/04-data-model.md#schema-entscheidung-v071-anlagenverzeichnisse-je-jahr-d-85), all amounts whole cents per [`AGENTS.md`](../AGENTS.md).

### D-86: One custom Beleg per trip — no ODS-style leg rows

A trip is **one custom Beleg** carrying all its details: the one-row-per-trip model from V070 stays, no legs table and no repeated Belegnummer are added, brand-wide `receipt_no` uniqueness stays in force (EUE-077 as applied to the portal model), and the domain helpers become a product path only if a future decision adds leg rows. See [EAR data model](ea/04-data-model.md), amounts whole cents per [`AGENTS.md`](../AGENTS.md).

### D-87: Gross is the VAT base — EUE-039 prose is a typo

The VAT base is the **gross amount**: EUE-039's „Nettobetrag" contradicts its own formula and the pinned ODS passages (`A!L2`, `E!Q2`, `E1A!C8`) and is a source typo, so only the evidence wording and an explicit test change; the separate unresolved Vorsteuerabzug / KZ 066 contradiction is **not** decided and must not be implied by UI or docs. See [EAR engine](ea/03-engine.md).

### D-88: The tax-engine note is clean-room compliant and may be used

The tax engine contains only publicly accessible tax forms, so `verification/tax-engine.md` in `ku-online` may be read and used as a source for the EUE-095/EUE-103/EUE-126 formulas and cent vectors; this supersedes the stricter reading of [`PROVENANCE.md`](eur/cleanroom/PROVENANCE.md) for that document only and edits no pinned artifact.

### D-89: Asset groups are one billing unit, receipts stay on the items

An asset group is its **own master record** with a brand, a name and a whole-percent business share, and it is **one billing unit**: a business group produces exactly one EUE-055 withdrawal (KZ 9040, receipt `GR-<group id>`) over the summed acquisition costs, a private group exactly one Eigenbeleg per year over the summed linear depreciation capped at those costs, member assets produce no individual booking while grouped, the group share overrides the member shares (which stay informational), receipts stay attached to the individual assets (D-85), and grouping a booked year fails closed while detaching restores individual bookings. [D-130](#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) präzisiert die private Gruppenformel (Summe der Mitgliederbeiträge × Gruppenanteil, Ende bei kumulierten Eigenbelegen gleich der Mitgliederkosten). Issue [#57](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/57).

### D-90: A document position is an allocation; split and merge are two directions of the same link

A **position** is an enriched pivot row on the existing `ea_asset_documents` link (`label`, whole-cent `amount_cents`, `ordinal`, NULLs and no backfill for existing links, no new position master table, no group document store), so **split** allocates one `EaDocument` to N independently billed `EaAsset` items — refusing over-allocation when a `total_cents` exists (422) and reporting a partial allocation as remainder — and **merge** assigns N documents' assets to one existing group that stays one billing unit (D-89); split and merge are therefore mutually exclusive per item, not a double booking. Issue [#59](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/59), schema in [EAR data model](ea/04-data-model.md) (V074).

### D-91: FinanzOnline is filled in manually from the portal's ODS-aligned values

The Austrian declaration is entered **by hand in FinanzOnline** with the ODS *Ausfüllhilfe* from `ku-online` as the field guide: the portal is a value provider and working-paper tool that exposes every value the Ausfüllhilfe asks for in pinned-sheet form and order with visible deviations (D-79, D-85, D-86, D-89, D-90), and there is no ELSTER/FinanzOnline client, electronic submission, XML return or qualified signature in scope. Issue [#61](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/61).

### D-92: The 25.11.2026 registration wave is an incident, not an authorized pentest

The registration wave of 25.11.2026, 02:06–02:20 CET, is classified **„Nein / unklar"** — there is no authorization for a penetration test, so it is documented as a security incident from which no result is inferred; the host-side checks (accounts, source IPs, log correlation, resets) remain with the owner, and the portal's response is the hardening at `POST /api/auth/register` (exact domain blocklist, count-first per-IP and per-domain budgets, opt-in MX/DNS check, fixed German error bodies and an address-free log schema). Issue [#67](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/67), [registration hardening](auth/05-registration-hardening.md).

### D-93: GWG only in the acquisition year; private assets always linear

Immediate expensing is a **depreciation-method** rule with two boundaries: the GWG hint applies only in the asset's acquisition year (no badge and no hint in later years), and a private asset (`scope === 'nutzungseinlage'` or the `is_nutzungseinlage` flag, for a group member decided by the effective group share) is always depreciated linearly over its useful life — never GWG, never degressive — with a later group-share change linearising the open plan while booked years stay untouched and no new private↔business transition workflow introduced. Issue [#55](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/55).

### D-94: No external tax review as an acceptance gate

The external tax review is **not performed** and is therefore no longer an acceptance gate for the EÜR work; the portal still makes no claim of tax correctness, the values stay the pinned ODS/cleanroom rules and the manual FinanzOnline entry under D-91 stays the owner's responsibility. Issue [#61](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/61).

### D-95: One dialog per booking type, no generic booking form

There is **no generic „Neue Buchung" form**: each booking type has its own button and its own dialog (expense, income, invoice creation, and further types following the same pattern), those dialogs are the only entry points and a type's form is never rendered inline as a page panel; the invoice dialog uploads the issued PDF and can prepare an invoice as **unpaid** that becomes effective and paid only with an explicit payment date, and a correction is started from the invoice/booking itself, never from a standalone page form. Issue [#86](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/86), [EAR UI contract](ea/05-ui.md).

### D-96: SHA-Treffer mit abweichenden Metadaten ist ein Konflikt (superseded by D-123)

Am 2026-11-29 durch D-123 abgelöst: der SHA-Wert unterdrückt keinen Upload mehr und erzeugt keinen Konflikt; der bisherige Vertrag antwortete auf identische Bytes mit abweichendem Monat oder abweichender Belegnummer mit **409** und nannte die vorhandene Dokument-ID samt Monat/Belegnummer, war nie eine stille Umwidmung und blieb bei identischen Metadaten idempotent. Issue [#92](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/92).

### D-97: „Monat abschließen" ist ein echter Schreibschutz (teilweise superseded by D-136)

Ein abgeschlossener oder signierter Monat ist serverseitig gegen weitere Buchungen, Belege, Stunden, Wareneingänge, Anlagen und Gruppenänderungen gesperrt, der Abschluss verlangt eine Bestätigung, das Wiederöffnen ist ein eigener auditierter Endpunkt, und die bestehenden Sperrprüfungen laufen über denselben zentralen Guard; nach D-124 tritt der echte Abschluss erst nach dem Upload des signierten PDFs ein. Issue [#94](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/94).

Die Schreibsperre und der eigene Wiederöffnungs-Endpunkt sind durch [D-136](#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) superseded: steuerlich relevante Änderungen öffnen den Monat automatisch auditiert, und eine signierte Berichtigung schließt ihn wieder. Der zentrale Guard bleibt bestehen, wird aber vom Ablehnen auf das Markieren umgestellt.

### D-98: Die Rolle `accounting` nutzt den EA-Bereich

`accounting` erhält die Navigation zum EA-Bereich und Zugriff auf `/steuern` mit denselben EA-Schreibrechten wie `admin`, bleibt auf den eigenen Brand beschränkt und erhält keine Admin-Funktionen außerhalb der EA-Rechnung; Rollenmatrix und E2E-Rollentests folgen. Issue [#95](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/95).

### D-99: Reisekosten werden über die UI gebucht (superseded by D-126)

Am 2026-11-29 durch D-126 abgelöst: der Reisen-Tab ist kein reiner Speicher-Flow für eine berechnete Reise mehr, sondern erstellt Eigenbelege und die zugehörigen Buchungen; bisher war er ein geführter Flow (berechnen, prüfen, mit Pflicht-Belegnummer speichern, auflisten, löschen) mit Jahr und Monat aus dem Cockpit und einer sichtbaren `FR`-Zeile des Monatsberichts. Issue [#97](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/97).

### D-100: Wareneingang unterliegt der Belegpflicht

Wareneingänge zählen für die Signatur- und PDF-Vollständigkeit wie Journalbuchungen: ein Wareneingang ohne passenden Beleg im selben Monat blockiert Signatur und Monatsbericht, und die Fehlermeldung nennt die betroffenen Belegnummern; die Ausnahme für Systembuchungen (AfA `AV-…`, Gruppe `GR-…`) bleibt. Issue [#98](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/98).

### D-101: Kein gesonderter Änderungsbeleg für den Batch-Edit

Das Setzen des Betriebs-/Privatanteils für mehrere Anlagegüter braucht keinen zusätzlichen Änderungsbeleg — Audit-Log und das signierte, gespeicherte Monatsübersichts-PDF sind die Dokumentation — und das gilt unverändert für die Anteilsänderung je Anlagegut: die read-only Vorschau (`POST /ea/assets/share-simulation`) schreibt nichts und ist kein Beleg, erst die ausdrückliche Bestätigung übernimmt die Anteile über `PUT /ea/assets/{id}`. Issue [#113](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/113).

### D-102: Alle offenen Monate bis zum aktuellen Monat signieren

Eine Sammelaktion erfasst alle noch nicht signierten Monate bis einschließlich des aktuellen Monats, lässt vorhandene Signaturen unberührt und überspringt Monate ohne vollständige Beleglage mit Grund in der Antwort; die externe Signatur bleibt eine bewusste Handlung des Buchhalters, das Portal dokumentiert nur, was bereits signiert wurde. Issue [#114](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/114).

### D-103: Schlankes PDF als Signaturvorlage

Erzeugte EA-PDFs, die zur externen Signatur vorgesehen sind, bleiben in der Dateigröße möglichst klein und ohne dekorativen Aufwand, bei erhaltener fachlicher Vollständigkeit und Lesbarkeit. Issue [#115](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/115).

### D-104: Interaktive Validierung statt nachträglicher Warnungen

Fachliche Prüfungen gehören in das Eingabeformular und müssen dort das Speichern unvollständiger Daten verhindern — in der Form (beim Tippen/Verlassen des Feldes und beim Absenden) **und** in der API (422) für alle EA-Eingaben; ein Hinweis in einer Übersicht nach dem Speichern ist kein Ersatz, Altdaten bleiben korrigierbar, unbezahlte vorbereitete Rechnungen (`paid_at === null`) sind die einzige Ausnahme, reine Informationen (SV nur in Q2, GWG im Erwerbsjahr, Entnahme-/Eigenbeleg-Status) bleiben nicht blockierend, und die ausdrücklichen Ausnahmen (der `WEB`-Hinweis zu KZ 9100, EUE-055/056/057, Systembuchungen `AfA`/`GR-…`, die `ok:true`-Info-Checks `CODE`/`RENTAL`/`VAT`, die SV-Erinnerung) gelten fort. Issue [#116](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/116).

### D-105: Monatsabschluss mit unvollständiger Beleglage blockieren

`POST /ea/month/close` weist einen Monat mit fehlenden Belegen mit 422 und `missing_receipts`/`count` zurück, **bevor** der Status auf `closed` wechselt; bereits geschlossene Monate bleiben idempotent abschließbar, und das ist gegenüber dem ODS bewusst strenger — D-118 erweitert die Sperre von fehlenden Belegen auf jeden fehlgeschlagenen Check. Issue [#125](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/125).

[D-136](#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) superseded den Wiederöffnungsweg aus D-97: Nach einer Änderung wird der Monat automatisch dirty und die Belegprüfung gilt erneut beim Upload der signierten Berichtigung.

### D-106: Kein Beleg-Upload ohne Monat und Belegnummer

Ein hochgeladener Beleg muss `month` und `receipt_no` tragen — interaktiv vor dem Absenden geprüft, in der API mit 422 —, damit jeder Beleg die Belegnummer einer Buchung im selben Monat erfüllen kann; einen zuordnungsfreien „Inbox"-Beleg gibt es nicht, und OCR läuft erst nach dem Upload. Issue [#130](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/130).

### D-107: Kategorie ist der Name der Einnahmen-/Ausgabenart

Eine **Kategorie** ist der menschenlesbare Name der gewählten Einnahmen- oder Ausgabenart aus dem gepflegten Katalog (Zeile „Bezeichnung → E1A/E1B-Kennzahl → Standard-Betriebsanteil", EUE-007/008/009) und damit **kein Freitext und keine Belegart**: sie darf nie leer sein, wird beim Wählen der Art gesetzt, bleibt als Namens-Snapshot gespeichert, und die Kennzahl wird ausschließlich aus derselben Katalogzeile abgeleitet, niemals aus `category` allein; Systembuchungen (`AfA`, `Entnahme`, `Eigenbeleg`, `Rechnung`, `Rechnungskorrektur`) sind eine geschlossene zweite Namensklasse, alte Freitexte werden nicht still umgeschrieben, sondern mit „aus der Art übernehmen" angeboten, und D-119 korrigiert die Formulierung „ein einziges Pflichtfeld" — das Art-Select `kind_type` bleibt. Issue [#128](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/128).

### D-108: KZ 9100 ohne Wareneingang speicherbar, aber bestätigt (superseded by D-117)

Am 2026-11-29 durch D-117 abgelöst: ohne WEB-Eintrag bleibt die Buchung ein vorbereiteter Entwurf, der den Monatsabschluss blockiert; der bisherige Vertrag ließ sie nach einer einmaligen, expliziten Bestätigung speichern, zeigte danach einen sichtbaren verlinkten offenen Posten und prüfte datengetrieben (`ok: true` bei passender WEB-Belegnummer), mit dem Monatsabschluss nach D-105 als harter Grenze. Issue [#124](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/124).

### D-109: Wareneingangsart nur bei eigener Ausgabe Pflicht (superseded by D-121)

Am 2026-11-29 durch D-121 abgelöst: jede Wareneingangszeile verlangt `expense_kind`; der bisherige Vertrag erlaubte eine Zeile ohne Ausgaben-Art nur, wenn sie ausschließlich die WEB-Dokumentation einer vorhandenen A-Buchung war, verlangte die Art bei eigenem Betrag (`WE…`) oder fehlender A-Buchung (422), ließ die Art Betriebsanteil und Klassifikation bestimmen (WEB ging unabhängig davon immer in 9100, EUE-099) und hielt den schnellen Erfassungsflow über Vorbelegungen. Issue [#131](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/131).

### D-110: Betriebsanteil ist kein Teil des Kategorienamens

Der Name einer Kategorie enthält **keinen** Privat-/Betriebsanteil (nicht „Laptop 40 % privat"): der Anteil ist ein eigenes Feld je Buchungszeile, das die Katalogzeile mit `share_percent` vorbelegt und das in 5-%-Schritten überschrieben wird, während die gepinnten Referenztabellen unverändert bleiben, die Bereinigung der Namen und die Ableitung des Vorgabewerts aus dem alten Suffix in der Serviceschicht erfolgen und alte Namen nur als Alias für bestehende Buchungen und den Import erhalten bleiben; die Vorbelegung gilt nur, solange der Anteil nicht selbst eingetragen wurde — ein Kategoriewechsel überschreibt einen vorhandenen Anteil nie, weder den gespeicherten einer Buchung noch einen selbst eingetragenen im Anlegen-Dialog (#170, realer Fall N-2026-001/002). See [EAR UI contract](ea/05-ui.md).

### D-111: Eigene Kategorien anlegen und entfernen

Im Einstellungs-Tab lassen sich eigene Einnahmen-/Ausgabenkategorien aus Name, E1A/E1B-Zuordnung und Vorgabe-Betriebsanteil anlegen und wieder entfernen, wobei gespeicherte Brand-Listen autoritativ bleiben; Entfernen ändert **keine** bestehende Buchung — deren `category` ist der Namens-Snapshot aus D-107, bleibt in Altdaten sichtbar und im Bearbeiten-Dialog als Legacy-Auswahl erreichbar —, es gibt keine stille Umwidmung und keinen Backfill.

### D-112: Euro pro Stunde anzeigen, intern ganzzahlig rechnen

Die Anzeige zeigt ein menschenlesbares Ergebnis in **Euro pro Stunde**, während intern alles ganzzahlig bleibt — Geld in ganzen Cent, Zeit in ganzen Minuten, Integer-Arithmetik im State —, und die Umrechnung erst beim Rendern erfolgt. See [EAR UI contract](ea/05-ui.md).

### D-113: Wirtschaftsgutarten und Vorgabe-Nutzungsdauer je Kategorie

Die Einlage wird nach der Art des Wirtschaftsguts unterschieden — bewegliche Güter mit dem Teilwert im Einlagezeitpunkt und KZ 9130 über die Restnutzungsdauer (Sofortabschreibung unter 1.000 € netto), Gebäude mit historischen Anschaffungs-/Herstellungskosten oder niedrigerem Teilwert und 2,5 % bzw. 1,5 % über KZ 9130, Grund und Boden ohne laufende AfA und ohne Kennzahl bei der Einlage (D-128) —, und jede Ausgabenkategorie mit einer AfA-Kennzahl (9130, 9134, 9135, 9500; E1B-Präfix wird entfernt) trägt **eine** Vorgabe-Nutzungsdauer in ganzen Jahren (2–99), die das Anlagegut im betrieblichen wie im privaten Verzeichnis vorbelegt und je Gut überschreibbar bleibt; Kategorien ohne AfA-Kennzahl und Einnahmenkategorien lehnen einen Wert ab, alte Katalogzeilen lesen sich als `null`, und der Default-Betriebsanteil bleibt ein eigenes Feld je Zeile (D-110). Issue [#151](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/151).

### D-114: Gepinnte Zuordnung der Einlage-Arten

`Sacheinlagen` und `Nutzungseinlagen` sind Ausgaben mit der AfA-Kennzahl **9130** („Anlagegüter" im Kennzahlenkatalog), `Leistungstausch` existiert immer als Einnahme **und** Ausgabe und trägt in beiden Richtungen **9040**, und für alle drei Ausgaben-Arten ist der Betriebsanteil ausdrücklich **60 %** gepinnt; die am selben Tag zuerst festgelegte `9040`-Zuordnung der beiden Einlage-Arten ist überholt (bewegliche private Güter brauchen die AfA-Kennzahl), die Zuordnung gehört in die serverseitige Default-Liste statt in eine UI-Korrektur, eine gespeicherte Brand-Liste bleibt autoritativ (D-111), und bestehende Buchungen behalten ihre gewählte Kategorie und ihren Anteil. Issue [#152](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/152), [EAR API contract](ea/06-api-contracts.md).

### D-115: Leistungstausch als eigene Buchungsart mit einer Aktion

Ein Leistungstausch braucht **eine** Aktion statt zweier Buchungen: der eigene Dialog (D-95) erfasst Datum, Belegnummer, Beschreibung und je Richtung eine frei wählbare Kategorie, den Betrag und den Betriebsanteil (standardmäßig gleich, 100 %/100 %, ein Baranteil oder ein kombinierter Rechnungsbeleg erlaubt Abweichungen), und ein Speichern erzeugt in einer Transaktion genau eine Einnahme und eine Ausgabe mit derselben Belegnummer und denselben Stammdaten; die Kategorien kommen aus den verwalteten Listen, die Kennzahlen werden daraus abgeleitet (D-107), und der Monatsabschluss (D-97) blockiert beide Zeilen gemeinsam. See [EAR UI contract](ea/05-ui.md).

### D-116: Stunden tragen Datum und Uhrzeit

Stunden erfassen **Datum und Uhrzeit** statt eines Tags 1–31; Monat und Sortierung folgen dem Zeitstempel, und Altdaten mit Tag *N* werden per Migration auf den *N.* des Monats abgebildet. Issue [#119](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/119).

### D-117: KZ 9100 ohne Wareneingang bleibt ein blockierender Entwurf

Ohne WEB-Eintrag bleibt eine KZ-9100-Buchung ein **vorbereiteter Entwurf**, der sichtbar ist und den Monatsabschluss blockiert; der WEB-Eintrag mit derselben Belegnummer macht sie implizit wirksam, ohne eine zweite Zeile zu erzeugen, und eine erst im Folgezeitraum eintreffende Lieferung oder Zahlung verschiebt die Buchung in den nächsten Monat statt sie rückzudatieren. Issue [#124](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/124).

### D-118: Fehlgeschlagene Checks blockieren den Monatsabschluss

Der Monatsabschluss ist blockiert, solange ein Journal-Check `ok === false` meldet (422 mit den fehlgeschlagenen Codes, kein Statuswechsel) — die Bestätigungsvariante ist verworfen —, was D-105 von fehlenden Belegen auf alle fehlgeschlagenen Checks erweitert, während `ok:true`-Info-Checks nicht blockieren. Issue [#125](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/125).

### D-119: Kategorie ist Pflicht-Katalogauswahl, `kind_type` bleibt bindend

`category` ist **Pflicht**, aber eine Katalogauswahl und kein Freitext; `kind_type` bleibt die bindende Art und das sichtbare Select, `category` wird daraus vorbelegt, ein fehlender oder abweichender Wert wird mit 422 abgewiesen, und der Hinweistext in `JournalRules` wird korrigiert — das präzisiert D-107. Issue [#128](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/128).

### D-120: Beleg-Upload verlangt Monat und Belegnummer

`month` und `receipt_no` sind bei jedem Upload beide Pflicht (422 bei Fehlen); im gebündelten Upload läuft OCR nach denselben Pflichtfeldern, und zuordnungsfreie Inbox-Uploads gibt es nicht — das bestätigt D-106 unverändert. Issue [#130](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/130).

### D-121: Jede Wareneingangszeile braucht eine Ausgaben-Art

Jede Wareneingangszeile braucht `expense_kind`, unabhängig vom Belegnummern-Präfix (422 mit deutschem Feldfehler), der Betriebsanteil kommt weiterhin aus der Katalogzeile, WEB geht unabhängig von der Art in KZ 9100 (EUE-099), und der schnelle Flow „nur Betrag und Belegnummer" entfällt — das ersetzt D-109. Issue [#131](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/131).

### D-122: Belegnummern-Vorschlag mit den Rechnungskreisen E und A

Der Belegnummern-Vorschlag nutzt die Rechnungskreise **E** (Einnahmen) und **A** (Ausgaben) im Format `E-<YYYY>-<Nummer>` bzw. `A-<YYYY>-<Nummer>` ohne zusätzliches Kreis-Segment, bleibt überschreibbar, ändert keine importierte Nummer und keine Suche still, und gilt ab 2027 als Default, während für **2026** die Ausnahme des Owners gilt und der Vorschlag dort nicht verbindlich ist. Issue [#174](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/174).

### D-123: Keine SHA-basierte Unterdrückung wiederholter Beleg-Uploads

Die SHA-basierte Unterdrückung entfällt ganz: dasselbe PDF darf mehrfach importiert werden (eine Rechnung, mehrere Buchungszeilen, gleiche Bytes, gleicher Tag, gegebenenfalls gleicher Betrag) — kein 409, keine stille Umwidmung, kein n:m-Modell; das ersetzt D-96. Issue [#92](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/92).

### D-124: Echter Monatsabschluss nach dem signierten PDF

Der **echte** Abschluss tritt nach dem Upload des signierten PDFs ein: die Schreibpfade des Monats sind serverseitig gesperrt, das Schließen verlangt eine Bestätigung, und das Wiederöffnen ist ein definierter, auditierter Weg — das präzisiert D-97. Nachweis ist die signierte Monatsbericht-PDF (`Monatsbericht-<Jahr>-<MM>.pdf`) oder der Altname `Berichtigung-monthly-<Jahr>-<MM>.pdf`; die gesonderte Berichtigung (`Berichtigung-<Jahr>-<MM>.pdf`) dokumentiert Änderungen nach der Signatur, wird nicht umgeschrieben/backgefillt und ist selbst kein Abschlussnachweis. Issue [#94](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/94), [#268](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/268).

[D-136](#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) präzisiert D-124: Der Wiederöffnungsweg entfällt, und die signierte gesonderte Berichtigung ist für einen zuvor dirty gewordenen Monat der neue Abschlussnachweis; die Klausel „selbst kein Abschlussnachweis" ist insoweit superseded.

### D-125: `accounting` erhält Navigation und `/steuern`

Die Rolle `accounting` erhält Navigation und `/steuern` samt den im Issue benannten EA-Schreibpfaden, ohne fremde Brands und ohne Admin-Funktionen — das bestätigt D-98. Issue [#95](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/95).

### D-126: Reisen-Tab erstellt Eigenbelege und Buchungen

Der Reisen-Tab ist kein reiner Rechner mehr, sondern erstellt Eigenbelege inklusive Übernachtung (die einen eigenen Beleg haben kann) und die zugehörigen Buchungen; Monat und Jahr kommen aus dem Cockpit, D-83a wird sichtbar, und die „nur Rechner"-Variante ist verworfen — das ersetzt D-99. Issue [#97](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/97).

### D-127: Wareneingang zählt für die Belegpflicht, weitere Quellen geprüft

Wareneingang zählt für die Belegpflicht — fehlende Belege blockieren Signatur und PDF (D-100 bestätigt) —, und die zusätzlich verlangte systematische Prüfung aller monatsrelevanten Quellen mit Belegnummer ergab keine weitere offene Quelle. Issue [#98](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/98).

### D-128: Grund und Boden ist ein Sonderfall ohne AfA

Grund und Boden ist ein **Sonderfall im Modell** — ohne AfA-Kennzahl, ohne Nutzungsdauer und ohne AfA-Plan, angesetzt zu Anschaffungskosten bzw. niedrigerem Teilwert, steuerlich relevant erst bei einer späteren Veräußerung; Gebäude werden mit 2,5 % bzw. 1,5 % abgeschrieben, bewegliche Güter wie bisher, und D-113 sowie die AfA-, Eigenbeleg- und Monatsabschlussregeln bleiben unangetastet. Issue [#151](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/151).

### D-129: Deutsche, kanonische Bezeichner der Nutzungseinlage

Die internen Bezeichner des privaten Anlagenverzeichnisses sind deutsch und kanonisch: `is_nutzungseinlage` als DB-/API-/TS-Feld, `scope = 'nutzungseinlage'` als Scope-Wert und die Tab-ID `nutzungseinlagen` mit der URL `?bereich=nutzungseinlagen`. Eine UI-Kompatibilität für die alte Schreibweise ist ausdrücklich nicht erforderlich — `?bereich=private-anlagen` ist kein gültiger Link mehr, und die frühere Kennzeichnung als stabile URL ist überholt. V084 führt die Umbenennung sauber in der Datenbank durch (`ea_assets.is_private_investment` → `is_nutzungseinlage`, Scope-Werte `private` → `nutzungseinlage` in `ea_assets` und `ea_asset_years`), ohne erfundene Zeilen, ohne Geldänderung und mit `down()` als Umkehrung; eine Kompatibilitätsschicht in UI oder API entsteht nicht. [D-130](#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) ändert die Einordnungsgrenze auf ≤ 50 %, nicht die Bezeichner. Schema-/Backfill-/Rollback-Detail: [`features/ea/04-data-model.md`](ea/04-data-model.md#schema-entscheidung-v084-kanonische-bezeichner-der-nutzungseinlage-d-129).

### D-130: Nutzungseinlagen laufen bis zum kumulierten Eigenbeleg

Für eine Nutzungseinlage / private Anlagegruppe (effektiver Betriebsanteil **≤ 50 %**, bisher < 50 %) — die Einordnungsgrenze wird durch [D-131](#d-131-50-prozent-in-beiden-verzeichnissen-und-verzeichniswechsel-mit-beleg) präzisiert, die Planregeln bleiben unverändert — bestimmt die Nutzungsdauer nur die Höhe der Jahresrate `Kosten / Nutzungsdauer` (im Anschaffungsjahr ab Juli halbiert); der Eigenbeleg ist `Share::apply(Jahresrate, Anteil)`. Der Plan läuft, bis die kumulierten Eigenbelege die Anschaffungskosten erreicht haben — dynamisch `Nutzungsdauer / Anteil` Jahre (50 % verdoppelt die Nutzungsdauer, 25 % vervierfacht sie; 100 % ist ein Betriebsgut mit Festplan). Die letzte Zeile kappt den Eigenbeleg auf den offenen Rest, der Buchwert endet bei **0 ct** ohne Erinnerungscent. Betriebsgüter, Gebäude und Grund und Boden behalten unverändert ihre festen Pläne und den 1-ct-Rest. Bereits gebuchte und 1-ct-Zeilen werden nicht gelöscht, versteckt oder umgeschrieben; die Regel gilt für neu erzeugte und neu berechnete Pläne (Anlegen, Nutzungsdauer-Korrektur, Jahreswechsel, Konvertierung). Eine private **Gruppe** hat kein neues `useful_life_years`: ihre Jahres-AfA ist die Summe der Mitgliederbeiträge `Kosten / Nutzungsdauer` (halbiert im jeweiligen Anschaffungsjahr), der Gruppen-Eigenbeleg ist diese Summe mal Gruppenanteil, und der Plan endet bei kumulierten Eigenbelegen gleich der Summe der Mitgliederkosten und Buchwert 0 Cent, sofern alle Mitglieder bewegliche Güter sind; Gebäude behalten ihren festen Satzplan und können den Gruppenplan vor der Belegsumme beenden. Percentage-UI-Split und Schemaänderungen sind nicht Teil dieser Entscheidung; `minimumBusinessSharePercent()` bleibt 50 und der gepinnte EUE-054-Text unverändert, degressiv wird bei genau 50 % ausdrücklich abgelehnt (D-93). Issue [#287](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/287). Präzisiert die Einordnungsgrenze aus [D-85](#d-85-per-year-asset-directories-with-a-separate-private-directory), die Gruppenformel aus [D-89](#d-89-asset-groups-are-one-billing-unit-receipts-stay-on-the-items) und die Bezeichner aus [D-129](#d-129-deutsche-kanonische-bezeichner-der-nutzungseinlage); Details in [EAR Engine](ea/03-engine.md), [Datenmodell](ea/04-data-model.md) und [API-Vertrag](ea/06-api-contracts.md).

### D-131: 50 Prozent in beiden Verzeichnissen und Verzeichniswechsel mit Beleg

Bei einem effektiven Betriebsanteil von **genau 50 %** darf ein Anlagegut beim Anlegen in beiden Verzeichnissen eingetragen werden; unter 50 % nur in den Nutzungseinlagen, über 50 % nur im Anlagenverzeichnis. Der Client übermittelt `scope` ausschließlich bei genau 50 %; bei jedem anderen Anteil leitet der Server ihn aus dem Anteil ab (0–50 % → `nutzungseinlage`, 50–100 % → `business`, 5-%-Schritte). Innerhalb eines Verzeichnisses bleibt der Anteil auf dessen Band beschränkt; eine Anteilsänderung, die das Verzeichnis wechseln würde, weist der normale Bearbeitungspfad mit einer deutschen 422 ab.

Der Wechsel eines bestehenden Guts zwischen den Verzeichnissen läuft nur über einen eigenen, bewusst aufwendigen Pfad `POST /ea/assets/{id}/switch-directory`: die Begründung ist ein Pflichtfeld (mindestens 10 Zeichen) und der Pfad erzeugt einen **Verzeichniswechsel-Beleg** als Dokument am Stamm des Guts — eigener Nummernkreis `WECHSEL-<Jahr>-<NNN>`, PDF mit Gut, altem und neuem Verzeichnis, Anteil und Begründung, Audit-Eintrag. Der Beleg dokumentiert nur; er bucht selbst nichts. Die Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis (betrieblich: AfA und EUE-055-Entnahme; privat: Beleg der Nutzungseinlage als Dokumentation der fiktiven AfA **und** die AfA-Ausgabe des gekappten Betriebsanteils am 31.12. nach [D-133](#d-133-nutzungseinlage-bucht-den-betriebsanteil-am-3112)). Gebuchte Jahre, vorhandene Belege und vergebene Nummern bleiben byte-identisch; offene Jahre werden für das Zielverzeichnis neu geplant. Gruppenmitglieder folgen dem Gruppenanteil; eine Gruppe mit gebuchtem Jahr bleibt gesperrt. Die freie Wahl bei 50 % gilt für einzelne Anlagegüter; eine Anlagegruppe hat keinen eigenen Scope und bleibt bei 50 % eine Nutzungseinlage (D-89). Degressiv ist bei genau 50 % weiterhin unzulässig (D-93/D-130), und die Planlänge der Nutzungseinlage nach D-130 bleibt unverändert. Die alte Aussage in D-85/D-130, 50 % gehöre zwingend in die Nutzungseinlagen, ist damit insoweit überholt.

„Eigenbeleg" war nur ein Sammelbegriff für interne Belege. Die drei Arten erhalten eindeutige deutsche Namen, auch in Datenbank, API und TypeScript: der Beleg der Nutzungseinlage heißt `nutzungseinlage_beleg_*` (vormals `eigenbeleg_*` an `ea_asset_years` und `ea_asset_group_years`, UI „Beleg der Nutzungseinlage"), die monatliche Eigenausgabe heißt `interne_ausgabe` (vormals „Monats-Eigenbeleg", UI „Interne Ausgabe"), und der neue Beleg heißt `verzeichniswechsel_beleg` (UI „Verzeichniswechsel-Beleg"). Vergebene Nummern (`EB-<Jahr>-<NNN>` sowie die historischen Formen `EB-<assetId>-<Jahr>`, `EB-<Jahr>-<Monat>-<ID>` und `EBG-<groupId>-<Jahr>`) bleiben byte-identisch und werden nicht umgenummert; der alte Nummernkreis `eb` bleibt als Bestandszeile erhalten. Neue Belege erhalten eigene Kreise und Präfixe: `ne` / `NE-<Jahr>-<NNN>` für den Beleg der Nutzungseinlage, `ia` / `IA-<Jahr>-<NNN>` für die interne Ausgabe, `wechsel` / `WECHSEL-<Jahr>-<NNN>` für den Verzeichniswechsel-Beleg. Endpunkte, Klassen, Felder, Audit-Aktionen (`nutzungseinlage_beleg_created`, `interne_ausgabe_created`, `verzeichniswechsel_beleg_created`) und Typen folgen den neuen Namen — ohne Backfill historischer Audit-Zeilen, ohne Änderung abgelegter PDF-Namen/-Pfade oder gepinnter EUE-Texte und ohne Kompatibilitätsschicht. Issue [#289](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/289). Präzisiert [D-85](#d-85-per-year-asset-directories-with-a-separate-private-directory), [D-130](#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg) und die Bezeichner aus [D-129](#d-129-deutsche-kanonische-bezeichner-der-nutzungseinlage).

### D-132: EA-Upload klassifiziert nach Markerart ohne doppelten Buchungspfad

Der EA-Upload akzeptiert Dateien nach ihrer Markerart und klassifiziert sie **einmal** anhand der Markerart; bei fehlender oder ungültiger Markerart wird abgelehnt (fail closed), und einen doppelten Buchungspfad gibt es nicht. **Eigene manuell erzeugte Rechnungs-PDFs** mit gültigem signiertem, maschinenlesbarem Datenmarker werden über `EaInvoiceTakeoverService` als **genau eine** Einnahme mit `external_id = invoice:<Rechnungsnummer>` und `SOURCE_MANUAL_INVOICE` übernommen; **Angebote buchen nie**, und `A-`/`L-`-Nummern werden ausdrücklich abgelehnt, weil `SOURCE_MANUAL_INVOICE` die fiskalische Nummernprüfung umgeht. Die Übernahme ist idempotent: ein erneuter Upload desselben Payloads ist ein No-op, ein abweichender Payload ein auditierter Konflikt ohne Überschreiben. Der PDF-Download der manuellen Rechnung bleibt ein Download; der Upload kommt zusätzlich hinzu, und bereits vorbereitete Rechnungen bleiben unangetastet — kein Backfill, keine Löschung.

**Signierte Monats- und Berichtigungs-PDFs** mit `%EURDOC:`-Marker gehen in den Signaturpfad (`storeSigned`) und werden ausdrücklich **nicht** als Rechnung gebucht.

**Alle anderen Dateien** öffnen einen Vorschau-Dialog mit Zielaktionsauswahl — mindestens „Ausgabe erfassen" und „Einnahme erfassen", je nach Fall auch „Signatur hochladen" oder „Beleg zuordnen" —, der den passenden **bestehenden** Dialog mit den verfügbaren Werten vorbelegt. Es wird nichts gebucht, bevor der Nutzer im Ziel-Dialog bestätigt; OCR-Werte sind nur Vorschläge und nie Buchungsquelle, und Abbrechen hat keine Seiteneffekte.

Querschnitt: Beträge ausschließlich ganze Cent in State, API, Datenbank und JWT; deutsche Euro-Texte erst an der Anzeigegrenze; deutsche Fehlermeldungen mit konkreter Ursache (Signatur fehlt oder verändert, fremder Beleg, doppelte Nummer). Am 2026-12-02 ersetzt diese Entscheidung den bisherigen Ausschluss in [`features/ea/08-invoice-takeover.md`](ea/08-invoice-takeover.md) („dort entsteht nur ein PDF-Download und gerade keine Buchung"). Issue [#290](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/290), [#291](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/291), [#294](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/294), [#296](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/296).

### D-133: Nutzungseinlage bucht den Betriebsanteil am 31.12.

Für eine Nutzungseinlage entsteht am Jahresende zusätzlich zum **Beleg der Nutzungseinlage** eine echte AfA-Ausgabe-Buchung: `direction = expense`, `kind_type = AfA`, `category = AfA`, `e1a_code = 9130`, `month = 12`, `day = 31`, `business_share = 100` und `amount_cents = business_amount_cents = nutzungseinlage_beleg_cents` (der gekappte Betriebsanteil nach [D-130](#d-130-nutzungseinlagen-laufen-bis-zum-kumulierten-eigenbeleg), nicht `business_use_cents`); `receipt_no` ist die Nummer des Belegs der Nutzungseinlage (`NE-…`, Bestandsnummern bleiben byte-identisch). Der Beleg selbst bleibt unverändert bestehen und dokumentiert weiter die fiktive AfA; kein Bestandsbeleg wird umgeschrieben oder gelöscht. Bei **0 %** Betriebsanteil entsteht keine Buchung und kein 0-€-Eintrag — die API antwortet mit der deutschen 422 „Für dieses Jahr ist keine betriebliche Abschreibung vorhanden." und der Beleg bleibt.

Die Buchung ist idempotent über die Verknüpfung in der Jahreszeile (`ea_asset_years.ea_entry_id` bzw. für private Gruppen `ea_asset_group_years.ea_entry_id` aus V091) und entsteht **automatisch am 31.12.** des Jahres über das tägliche Kommando `ea:book-nutzungseinlagen` (abgelaufenes Jahr, am 31.12. zusätzlich das laufende); `POST /ea/assets/{id}/book-depreciation` bleibt als Nachhol-/Altjahresweg erhalten. Ein Gruppenmitglied bucht **eine Buchung je Gruppe und Jahr** über dieselbe Aktion; ein fehlendes Gruppenjahr wird mit 422 abgewiesen. Ein gebuchtes Gruppenjahr sperrt Gruppenänderungen über `hasBookedYear()`. Ein gesperrter Dezember (abgeschlossen oder signiert) wird vom Kommando übersprungen.

Diese Entscheidung ersetzt die Aussagen „never creates a journal expense" in [D-85](#d-85-per-year-asset-directories-with-a-separate-private-directory) und „privat: fiktive AfA als Beleg der Nutzungseinlage ohne Ausgabe" in [D-131](#d-131-50-prozent-in-beiden-verzeichnissen-und-verzeichniswechsel-mit-beleg); der gepinnte ODS-Wortlaut von EUE-054 in `features/eur/cleanroom/rules.json` bleibt unverändert, weil er die Quelle beschreibt. Schema-/Backfill-/Rollback-Entscheidung zu V091: [Datenmodell](ea/04-data-model.md#schema-entscheidung-v091-buchungsverknüpfung-am-gruppenjahr-d-133). Issue [#302](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/302).

### D-134: Formulare und Aktionsleisten nutzen Grid

Alle Formulare und Dialoge des Frontends strukturieren ihre Felder und ihre Buttonreihen mit CSS-Grid. Die Feldcontainer bleiben beim Standard `grid grid-cols-1 md:grid-cols-2 gap-4`; einspaltige Formulare werden ausdrücklich als `grid grid-cols-1 gap-4` gefasst statt als `space-y-*`. Buttonreihen nutzen die gemeinsamen `form-actions*`-Utilities (`form-actions` und `form-actions-3` eine Spalte auf dem Telefon, `form-actions-5` zwei Spalten auf dem Telefon und fünf Spalten ab `sm`, damit die Fünf-Aktionen-Intake-Leiste ohne alleinstehende Aktion bleibt; zwei, drei oder fünf Spalten ab `sm`, Kinder füllen ihre Zelle); `modal-action`, `flex justify-end gap-*`, `flex flex-col sm:flex-row gap-3` und künstliche Zeilenumbrüche per `w-full`-Absatz entfallen. Damit ersetzt diese Entscheidung den Flex-Teil von [`features/tech/03-frontend-architecture.md`](tech/03-frontend-architecture.md#3-uiux-rules) („Modal Actions (Mobile First)"). Tabellen-/Titelkontexte mit zeilengebundenen Kleinstbuttons und reine Filterleisten ohne Formular bleiben ausgenommen, solange sie innerhalb ihrer Zeile konsistent bleiben.

Begründung: gleiche Feld- und Buttonbreiten sowie identischer Umbruch bei 390, 768 und 1280 px; ein zentrales Muster statt duplizierter Flex-Konstrukte in jedem Dialog. Issue [#306](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/306).

### D-135: Signierte Monats-PDF schließt den Monat

Eine gespeicherte signierte Monatsbericht-PDF bedeutet fachlich: **der Monat ist abgeschlossen**. Der erfolgreiche Upload setzt deshalb atomar `ea_monthly_reports.status=closed` und `closed_at` und schreibt den `month_closed`-Audit; bereits geschlossene Monate behalten ihren Abschlusszeitpunkt. Die Regeln aus D-124 bleiben (Nachweis ist weiterhin die signierte Monatsbericht-PDF bzw. der Altname, die gesonderte Berichtigung ist kein Nachweis, Wiederöffnen bleibt ein auditierter Sonderweg), aber der getrennte bestätigungspflichtige Schließ-Schritt entfällt für den Upload-Pfad: **diese Klausel von D-124 ist hiermit superseded**. Ein Upload wird abgelehnt, solange die Beleglage unvollständig ist oder Prüfungen offen sind; damit kann eine signierte Fassung nicht mit einem offenen Monat auseinanderlaufen. Bestehende Monate mit einer qualifizierten signierten PDF werden einmalig per V093 nachgezogen (kein Backfill anderer Zeilen, `down()` leer). Die Monatsübersicht bietet vor dem Upload nur „Monat signieren" und danach den Download der signierten Fassung; der Export-Vertrag (`scope=signed` nur mit lesbaren gespeicherten Bytes, keine 200 aus dem Abschlussstatus) bleibt unverändert. Issue [#320](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/320).

[D-136](#d-136-automatisch-dirty-nach-signatur-und-berichtigung-wird-neuer-nachweis) superseded die Klausel „Wiederöffnen bleibt ein auditierter Sonderweg": es gibt keinen Wiederöffnungs-Endpunkt mehr; eine nachträgliche Änderung macht den Monat automatisch dirty, und die signierte Berichtigung schließt ihn erneut.

### D-136: Automatisch dirty nach Signatur, Berichtigung wird neuer Nachweis

Nachdem ein Monat durch eine signierte Monatsbericht-PDF abgeschlossen ist, macht **jede steuerlich relevante EA-Änderung** den Monat automatisch „dirty": `ea_monthly_reports.status` wird wieder `open`, `closed_at` wird gelöscht und ein auditierter `month_dirtied`-Eintrag hält Ursache, betroffene (Jahr, Monat)-Paare und den auslösenden Datensatz fest. Die harte 422-Schreibsperre aus D-97/D-124 entfällt für diese Pfade; ein explizites Wiederöffnen gibt es nicht mehr (`POST /ea/month/reopen` und der UI-Knopf entfallen). Ein fehlgeschlagener Schreibversuch markiert nicht dirty, und der zentrale Guard bleibt als Ort der Monatsauflösung erhalten, wird aber vom Ablehnen auf das Markieren umgestellt.

Steuerlich relevant sind insbesondere Buchungen und Belege aller Monate sowie Anlagen- und Gruppenänderungen mit Buchungswirkung. Die Monatszuordnung folgt der Buchungswirkung, nicht dem Datum der Änderung: bei einer Nutzungseinlage ist der **Dezember** jedes betroffenen Jahres maßgeblich (D-133, Buchung am 31.12.), bei einem Betriebsgut im AV der **Januar** der Folgejahre für die Buchungen auf Vorjahre; Anteile können auch unterjährig wechseln und werden dem jeweiligen Buchungsmonat zugeordnet. Eine Änderung, die mehrere Monate betrifft, markiert jeden dieser Monate dirty.

Die zuvor signierte Monats-PDF bleibt als historischer Nachweis gespeichert und herunterladbar, schließt den dirty gewordenen Monat aber nicht mehr. Die Oberfläche zeigt den Zustand „Änderungen nach Signatur" und bietet statt des ersten Signierlaufs eine **Berichtigung** an. Das Berichtigungs-PDF listet **alle** steuerlich relevanten Audit-Änderungen seit dem letzten wirksamen Nachweis – auch eine reine Anteilsänderung einer Privatanlage mit Dezember-Wirkung und eine Anteilsänderung im AV mit Januar-Wirkung – mit Zeitpunkt, Aktion, Belegnummer, Richtung, Betrag, Betriebsanteil und Beschreibung, sodass der Inhalt inhaltlich prüfbar ist.

Der Upload der signierten Berichtigung schließt den Monat atomar wieder und setzt eine neue Nachweis-Grenze; jede spätere Änderung macht ihn erneut dirty und verlangt eine neue Berichtigung. Damit ersetzt die signierte Berichtigung für einen dirty gewesenen Monat die Klausel aus D-124, dass die gesonderte Berichtigung kein Abschlussnachweis sei; der getrennte bestätigungspflichtige Schließ-Schritt entfällt entsprechend D-135 auch hier. Der Export-Vertrag (`scope=signed` nur aus lesbaren gespeicherten Bytes) bleibt unverändert. Issue [#321](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/321).

### D-137: Einheitlicher Workflow: eine Entität, zwei Status-Tracks

Die zwei Boards werden zu zwei gefilterten Views auf **eine** Entität
`workflow_items`: `project_status` und `photo_status` sind beide nullable,
mindestens einer ist gesetzt, `null` blendet die Karte im jeweiligen Board
aus. Es gibt keine dritte Ansicht, keine gemischte Spalte und kein zweites
Schreibpfad-Paar; Boards, Drag & Drop, Tabs und Rollen bleiben unverändert.
`storniert` löscht den Foto-Track, `abgebrochen` den Projekt-Track,
`abgeschlossen` deaktiviert den Foto-Track und `DELETE` entfernt die Zeile aus
beiden Boards; die Ereignisse bleiben in `workflow_events` erhalten. Jeder
Statuswechsel schreibt genau ein Ereignis mit korrektem `track`, die Chronik
erscheint im Detail-Dialog der Karte. `veröffentlicht` ist der Portfolio-Value
(nicht `portfolio_veroeffentlicht`); ein State `blogbeitrag` gibt es nicht,
der redaktionelle Lebenszyklus bleibt eine Notiz/Checkliste. `bezahlt` ist
kein Endstatus und löst keinen Cleanup mehr aus; Finalzustände sind
`abgeschlossen|storniert` bzw. `exportiert|abgebrochen`.

Track-scoped DTOs sind die Sicherheitsgrenze: der Foto-Endpoint liefert nie
`client_name`, `email`, `phone`, `package`, `price_cents` oder
`payment_status`, der Projekte-Endpoint keine Foto-Domänenfelder. Die
Frontend-Berechtigung `canAccessProjectsBoard` wird auf
`isAdmin || isSuperAdmin` korrigiert und entspricht damit dem Backend-Gate
(Projekte Admin + Super-Admin, Fotos Fotograf + Super-Admin). Die alten
Routen `/api/management/projects` und `/api/management/photo-jobs` bleiben
für eine Version als Aliase der kanonischen `/api/management/workflow/*`-
Pfade erhalten. V094 ist schema-only und ohne Backfill; `projects`,
`photo_jobs` und `workflow_logs` bleiben physisch liegen und werden erst
nach der verifizierten Produktionsübernahme in Issue
[#323](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/323)
in einem eigenen Change entfernt. Vertrag:
[`features/b2b/11-kanban-board.md`](b2b/11-kanban-board.md). Issue
[#322](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/322).

Die Aussage zum Löschen bei einem finalen Track ist durch
[D-138](#d-138-getrennte-positionsspalten-und-cleanup-aller-gesetzten-tracks)
**superseded**: ein einzelner finaler Track löst den Cleanup nicht mehr aus;
gelöscht wird nur, wenn alle gesetzten Tracks final sind. Die Finalzustände
und die Cross-Track-Regeln selbst bleiben unverändert.

### D-138: Getrennte Positionsspalten und Cleanup aller gesetzten Tracks

`workflow_items` bekommt mit V095 die zwei unabhängigen Positionsspalten
`project_position` und `photo_position` (jeweils unsigned integer, Default 0);
die geteilte Spalte `position` samt ihren Indizes entfällt. V094 ist nicht
deployt und es gibt keine Produktionszeilen, daher gibt es keinen Backfill.
Die Board-Antworten behalten bewusst den Schlüssel `position`, jetzt als Wert
der jeweiligen Track-Spalte; das Frontend bleibt unverändert.

Der Auto-Cleanup löscht ein Item hart nur, wenn **alle gesetzten Tracks**
Finalzustände sind — Grace 7 Tage, markenweit, hart, Reindex je Track mit
dessen eigener Positionsspalte, Ereignisse bleiben in `workflow_events`, und
`bezahlt` bleibt kein Finalzustand. Konkret: nur der Foto-Track final
(`photo_status` in `exportiert|abgebrochen`, Projekt-Track `null`) → löschen;
nur der Projekt-Track final (`project_status` in `abgeschlossen|storniert`,
Foto-Track `null`) → löschen; beide Tracks gesetzt und beide final → löschen;
beide Tracks gesetzt, aber nur einer final → **nicht** löschen.

Ein reiner Foto-Auftrag ohne Projekt ist zulässig und bleibt zulässig. Ein
reines Projekt ohne Foto-Track ist technisch möglich (direktes Anlegen im
Projekte-Board), aber fachlich die Ausnahme: normalerweise entsteht der
Foto-Auftrag über den Handoff aus dem Projekt. Das wird dokumentiert und
**nicht** durch einen Guard erzwungen. Ein Item darf weiterhin in beiden
Boards gleichzeitig sichtbar sein; `null` bedeutet „in diesem Board nicht
sichtbar", und mindestens ein Track ist gesetzt.

Diese Entscheidung präzisiert
[D-137](#d-137-einheitlicher-workflow-eine-entität-zwei-status-tracks) bei
Positionsspalte und Cleanup. Vertrag:
[`features/b2b/11-kanban-board.md`](b2b/11-kanban-board.md). Issue
[#322](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/322),
[#324](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/324).

### D-139: MCP-Zugänge sind widerrufbare Capability-Tokens mit Rollen-Obergrenze

Jeder authentifizierte Nutzer kann eigene MCP-Zugänge anlegen. Ein Zugang ist
ein langes, serverseitig gehashtes Opaque-Token. Es wird als Pfadsegment einer
URL (`/mcp/<secret>`) oder alternativ als `Authorization: Bearer` übergeben und
**nie** als Query-Parameter — die MCP-Auth-Spezifikation verbietet Tokens in der
Query, und im Gegensatz zur Query erscheint das Pfadsegment nicht in
Referrer-Headers. Zugriffslogs müssen den Pfad maskieren. Das Token ist
jederzeit widerrufbar und bleibt an den ausstellenden Nutzer gebunden. Der
Nutzer kann die Rechte eines bestehenden Tokens jederzeit innerhalb seiner
Rollen-Obergrenze ändern — hinzufügen wie entfernen; die Obergrenze bleibt hart.

Die URL ist **mehrfach kopierbar**: Eine ausdrückliche, selbstbediente und
auditierte Offenlegung gibt sie erneut zurück. Dafür wird eine verschlüsselte
Kopie unter `APP_KEY` gespeichert; die Authentifizierung bleibt ausschließlich
hashbasiert. Wer eine gültige Browser-Session des Ausstellers hat, kann den
Zugang offenbaren — die Session ist die Autoritätsgrenze. Widerruf und Ablauf
beenden auch die Offenlegung. In Kauf genommen wird, dass ein Datenbank-Dump
zusammen mit `APP_KEY` die Secrets enthält; dafür sind sie nicht dauerhaft
verloren, wenn ein Client neu konfiguriert werden muss.

Zur Erkennung von Missbrauch speichert der Zugang Nutzungszähler, Zeitpunkt
und Tool des letzten Aufrufs sowie die IP. Wiederholte ungültige Credentials
werden pro IP kurz gesperrt (Fail2ban); ein Token wird dafür **nie**
automatisch gelöscht oder widerrufen — sonst könnte ein Angreifer durch bloßes
Raten fremder Secrets einen legitimen Zugang lahmlegen. Zusätzlich gelten
Rate-Limits pro Token und global. Optional kann ein Zugang eine IPv4/IPv6-
Allowlist tragen; sie ist standardmäßig leer, weil Cloud-Clients wie ChatGPT
dynamische Egress-IPs nutzen und eine gesetzte Liste sie sofort blockieren
würde.

Die Rechte eines Tokens sind die **Schnittmenge** aus der Obergrenze der live
Rollen des Nutzers und den für dieses Token einzeln opt-in gewählten
Operationen. Der Nutzer kann Rechte nur innerhalb dieser Obergrenze ändern,
nie darüber hinaus; Rollen werden wie überall im Portal bei jeder Anfrage live
über `AuthorizationService` gelesen
(D-78), nie aus gespeicherten Claims. Eine Rollenänderung wirkt damit sofort
auf alle Tokens des Nutzers. Es gibt keine globale Super-Admin-Allowliste, die
über die Rollenobergrenze hinausgeht, und kein Token kann Rechte ausüben, die
der Nutzer selbst nicht hat. Der Super-Admin unterscheidet sich nur durch seine
Rollenobergrenze, nicht durch eine Sonderregel für MCP.

Kundenwirksame und destruktive Operationen sind aus dem MCP-Katalog
ausgeschlossen: keine E-Mails, Benachrichtigungen, Einladungen, Vertragsversand
oder -signatur, keine Zahlung/checkout, kein Löschen und kein Monatsabschluss.
Die ausdrückliche Form ist „Entwurf statt Versand": Ein Beleg oder eine
vorbereitete Rechnung wird als Entwurf angelegt und ist in der Buchhaltung
sichtbar; das Buchen, Versenden oder Freigeben bleibt eine separate Aktion
außerhalb des MCP-Zugangs. Ein fehlender Entwurfsstatus — etwa bei E-Mails —
ist ein eigener, zurückgestellter Arbeitspunkt und wird nicht durch ein
MCP-Token kompensiert.

Im Katalog sind auch Projektverwaltung und Fotoaufträge (Kanban-Boards)
enthalten: Anlegen, Ändern und Verschieben sowie Handoff für Super-Admins.
Hartes Löschen bleibt ausgeschlossen. Einstellungen und einmalige
Konfigurationen sind bewusst nicht Teil des MCP; sie sind keine
Arbeitsvorfälle, die ein Assistent wiederholt erledigt. Eine manuelle Rechnung
oder ein manuelles Angebot darf als PDF erzeugt und zurückgegeben werden; das
PDF wird nicht persistiert, gebucht oder versendet — ein anderer Zugang kann
es an eine E-Mail anhängen.

Diese Entscheidung ist keine Wiederbelebung des Service-to-Service-Vertrags
aus [D-71](#d-71-the-pinned-openapi-contract-is-reference-information-not-a-portal-api-contract)
und [D-72](#d-72-no-service-to-service-scope-tokens-for-the-ku-online-client):
Sie gilt ausschließlich für selbst verwaltete, widerrufbare Zugänge der eigenen
Nutzer zum eigenen Portal, nicht für eine externe Server-zu-Server-Integration.
Vertrag: [`features/mcp/01-access-tokens-and-tool-permissions.md`](mcp/01-access-tokens-and-tool-permissions.md).
Jeder Tool-Aufruf erfolgt im Namen des ausstellenden Nutzers; die Audit-Zeilen tragen dessen `user_id`, und über Tools angelegte Datensätze gehören ihm.
Issue [#326](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/326).
