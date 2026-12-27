---
domain: auth
topic: roles-and-access
status: active
---

# Technical Concept: Roles & Access Management

## 1. Authentication Concept
- **Three credential classes, no JWT package:** The `api` guard keeps its name. A browser authenticates with the opaque, server-side session cookie (§8); an explicit `Authorization: Bearer` credential resolves through the Sanctum transient trust path (D-73/D-74) and is the backend contract for the Lightroom plugin and other API/machine clients; MCP does not use that Sanctum path but its own revocable opaque secret (`mcp_access_tokens`, D-139), presented in the URL or as a bearer header at `/api/mcp`. The Lightroom plugin obtains its bearer token from the profile's API-token management (§8, #484). `php-open-source-saver/jwt-auth`, its config and its legacy driver were removed in Phase 4 (D-77). The API uses no PHP session and there is no `/sanctum/csrf-cookie`; CSRF for mutations stays double-submit, [D-77](01-roles-and-access.md#d-77-signed-links-move-completely-to-hmac--jwt-package-removed).
- **Storage & XSS Prevention:** Credentials are NEVER sent in the JSON body or stored in `localStorage`. The browser holds exactly one credential: the opaque secret in the host-only, `HttpOnly`, `SameSite=Lax` cookie `rp_session` (production `__Host-rp_session`, which additionally requires `Secure` and `Path=/`). The server stores only its SHA-256 hash. `rp_jwt`/`rp_jwt_refresh` are legacy names of the JWT era and are no longer issued to browsers; [D-75](../security/csrf-strategy.md#d-75-two-httponly-cookies-with-sanctum-tokens-no-php-session) is superseded by the browser session (§8). **Narrow exception:** one-time entry tokens travel in a JSON body because that body is never persisted and the token is useless after one use — the magic-link consume request (`POST /api/auth/magic/consume` with `{token}`) and the once-only plaintext in the `POST /api/auth/tokens` response (§8). Neither is stored client-side; the API-token plaintext exists only in the response the user copies.
- **Credential precedence:** An `Authorization` header always wins, by its mere presence: a request carrying one resolves only its bearer value, and a malformed or empty bearer is unauthenticated instead of falling back to the cookie. Without the header, the browser session cookie decides who the caller is; a request without either is anonymous. There is no cookie-to-header promotion anymore, and no guard state is inherited across requests.
- **No silent refresh for browsers:** The browser session slides on use (idle window) up to a hard absolute cap, so there is no access/refresh cookie pair and no `/api/auth/refresh` for the browser anymore. Short-lived bearer tokens issued by `AuthTokenService` keep the 240-minute window (`auth.migration.access_ttl`); self-service personal access tokens from `/api/auth/tokens` are long-lived (365 days, §8); D-76 is superseded.
- **Session Lifetime:** Customers get 12 hours idle and 7 days absolute; admins get 72 hours idle and 30 days absolute (`auth.browser.*` in `backend/config/auth.php`, overridable via `AUTH_BROWSER_*`). The idle window slides on activity and is capped by the absolute deadline; after that a re-login is required.

## 2. Role System
Roles are strictly separated.
- **Super Admin (`is_super_admin`):** Highest privilege level. Can manage billing details, system settings, payouts, watermark SVG, license catalog, and Org-wide configurations. Has implicit access to all galleries and resources without explicit permission checks. Used in `infrastructure/10-frontend-brand-tenant-isolation.md` for Org-unrestricted access.
- **Admin (`is_admin`):** Broad management access. Manages users, roles, and global settings (watermark). Can view statistics for ALL galleries across the system. Does **not** have implicit super-user access to private galleries or files.
- **Accounting (`accounting`):** Bookkeeping staff with access restricted to the EAR endpoints (`/api/management/ea/*`). Has no access to gallery, billing, user or other management areas; EAR settings changes remain `super_admin`-only. `super_admin` holds this capability implicitly (like the admin capability). Not an org-delegable role — bookkeeping is a studio capability, not a customer-account permission. See [Roles & RBAC](03-roles-and-rbac.md).
- **Photographer (`is_photographer`):** Operational user. Can create/edit/delete galleries, upload photos, manage metadata, send invites, and view statistics ONLY for their *own* galleries or when they are added to a specific gallery.
- **Client (`is_client`):** Standard registered user. Has explicit access to specific galleries. 
  - In *Selection Galleries*: Can view, rate, and comment.
  - In *Delivery Galleries*: Can view, download, and edit IPTC metadata (if the gallery allows it and the user has the `can_edit_metadata` flag).
- **Guest (Transient Access):** Unregistered or unregistered-equivalent users accessing the system via Magic Links. Their access rights travel as transient claims on the browser session (or as structured Sanctum abilities for machine clients) and are hydrated for a DB-less user through the Sanctum transient trust path (D-73), not as persistent database user records and not as JWT claims. The claims are transport only: `sanitizeTransientClaims()` / `filterGuestTransientClaims()` revalidate them against live invite state on every request (D-39/D-44).
- **Pending:** Users who have registered an account but have no assigned roles or gallery mappings yet.
- **Registered users with roles and magic links:** Users who have registered an account must have access based on their role and additionally must temporarily have the permissionset of the accessed magic link.

## 3. Domain Mapping (Evaluation & Revocation)
- Used for B2B clients (e.g., editorial offices).
- If a user registers with a specific email domain (e.g., `@firma.com`), they are automatically mapped to a specific `Role` and `GalleryGroup`.
- **Constraint:** Domain Mapping grants access *only* to `delivery` galleries within the mapped group, never to `selection` galleries.
- **Revocation Behavior (Important):** - The access to Delivery galleries is evaluated **dynamically** on every request (`getAllowedGalleryIds()`). If you delete a domain mapping, the user *instantly* loses access to those galleries.
  - However, the `Role` and the `GalleryGroup` assignment granted during registration are synced persistently to the user's database record (`user_roles`, `user_gallery_groups`). Deleting the mapping does **not** revoke the Role or the Group assignment automatically. This requires manual adjustment in the User Management UI.

## 4. IDOR Protection
- Every controller method accessing a specific resource (e.g., a photo or a gallery) MUST verify that the authenticated user's ID (or transient claim) is linked to that resource via the `getAllowedGalleryIds()` logic.
- **Narrow exception — the caller's own notification subscription (D-45, 2026-10-20).** `NotificationController::toggleGalleryOptIn()` verifies the link through `canAccessGallery()` (which resolves `getAllowedGalleryIds()`) whenever a request would **create** a subscription row: without a verified link that request is refused with `403`. A request for a gallery the caller is **already subscribed to** is answered from the caller's own subscription row instead — it touches only that row of the caller and grants nothing: it either removes the row (a revoke) or refreshes its `updated_at` (a repeated subscribe). It never creates a row that does not exist and never grants access. The exception exists because a subscription outlives the access that justified it (the membership that justified the subscription can be revoked), and the caller must be able to revoke what is left. It does not widen any access: the creation of a subscription row stays fully guarded, and the row of another user is never read or written.
- **Narrow exception — the caller's own group notification subscription (D-46, 2026-10-21).** `NotificationController::toggleGroupOptIn()` verifies the link through the group membership (`user_gallery_groups`) whenever a request would **create** a subscription row: without a verified membership that request is refused with `403` — unchanged from before the decision. A request for a group the caller is **already subscribed to** is answered from the caller's own subscription row instead — it touches only that row of the caller and grants nothing: it either removes the row (a revoke) or refreshes its `updated_at` (a repeated subscribe). It never creates a row that does not exist and never grants access, and the row of another user is never read or written. The exception exists for the same reason as for the gallery subscription: the subscription outlives the membership that justified it, and the caller must be able to revoke what is left.
- **The two subscription contracts are pinned end-to-end.** Since 2026-10-21 the
  Playwright specs walk the real client flow and prove both halves of D-45 and
  D-46: an opt-in **never** keeps the gallery or the group reachable after the
  membership that justified it is revoked, and the subscription **outlives**
  that membership, stays visible (with the name redacted) and can be revoked
  again. `frontend/tests/e2e/client/notification-subscription.spec.ts`; the
  subscriber count of the „E-Mail senden" dialog is pinned in
  `frontend/tests/e2e/admin/galleries/gallery-notified-count.spec.ts`. The
  revert-to-red proof is in the commit that introduced them: with the
  pre-D-45/D-46 write path the specs fail, with the current path they pass.

## 5. Read-time re-validation of persistent grants (D-39)
- A persistent client grant (`user_galleries`, `user_gallery_groups`) is **re-validated on every read**, not only when it is granted. A grant that became unsafe after it was issued is fail-closed and hands out nothing.
- **Direct grants:** a selection gallery never travels through a persistent client grant. Only a delivery gallery does.
- **Group grants:** a group grant resolves the whole subtree of the granted group. When that subtree holds a selection gallery, the grant is refused as a whole — the delivery galleries of that subtree are handed out neither. The same holds for a grant on an *ancestor* of that unsafe group: it carries the same broad subtree permission.
- The group rule is the same one the new-grant path applies (`getOrgAssignableGalleryGroupIds()`), so a group grant that could not have been issued cannot survive on disk. Both paths share one computation. The direct-assignment writers are narrowed to delivery galleries by D-43, so a direct grant that could not have been issued does not survive either.
- **Paths that are not client grants keep their behaviour:** the transient invite claim (the way a client legitimately reaches a selection gallery to rate it), the photographer surface (`photographer_galleries`, `photographer_gallery_groups`, the unrestricted gallery list), the organization scope (a delivery-only projection) and the cross-brand Super-Admin, whose management access never depends on a client grant.
- The exemption is narrow: only a **cross-brand** Super-Admin (persisted, brand `null`, Super-Admin) is exempt. A brand-bound admin or a brand-bound Super-Admin is bound by the re-validation, so a legacy selection assignment of such an actor no longer appears in `getAllowedGalleryIds()`.
- **Consequence for a brand-bound admin:** the client-facing gallery view of a legacy selection assignment disappears (`GET /api/galleries/{slug}` → 403) while the management surface (`canManageGallery()`) stays. An actor without such an assignment already got that refusal before the re-validation, so it removes an inconsistency rather than opening a gap.
- The reserved-null-brand checks are applied **before** the re-validation (early returns); the brand scoping filter is applied after it and is unaffected by it.

## 6. The read path: resolve once, do not cache

The read path (`AuthorizationService::getAllowedGalleryIds()`) is on every request of the SPA
(`/api/auth/me` runs on each load). It resolves two things that used to be resolved repeatedly
per gallery and per request. Both changes are **performance only** — the access decision itself
is unchanged, and a test proves it (the set-based filter and the per-gallery walk must select the
same galleries). Measured: the brand filter goes from **35** statements and **30** chain lookups
to **7** and **2** for 15 galleries (and from 11/6 to 7/2 for 3), `/api/auth/me` from **30**
statements with **3** scope reads to **22** with **1**, the org detail endpoint from 29/2 to
25/1. The pinned baselines carry the numbers.

- **The brand filter resolves the group chain set-based.** The complete tree of every candidate
  gallery is loaded at once (the candidate groups plus their ancestor closure) and the brand
  decision is taken in memory. The number of statements depends on the **depth** of the group
  tree, not on the number of galleries. The two paths are pinned against each other: an
  equivalence test computes the set the **per-gallery** walk produces and requires the
  set-based filter to select exactly the same galleries — including the edge cases (a gallery
  without a group, a gallery whose group row is missing, a null brand somewhere in the chain, a
  foreign-brand ancestor, a chain deeper than the depth limit). A change that lets the two
  diverge turns that test red.
- **The management path resolves the group chain set-based too.** `canManageGalleryGroup()`
  (the rename/delete path, the access sync, the group request) resolved the chain of the
  group and of **every gallery of its subtree** per gallery: one `GalleryGroup::find()` per
  level, plus one `Gallery::find()` per gallery. The subtree's groups and their ancestor
  closure are now loaded **once**, the gallery list is loaded **once**, and the role
  decisions (super-admin, admin, photographer) are taken **before** the loop — they are
  actor-scoped, not gallery-scoped. What stays in the loop is genuinely per gallery: the
  gallery's own brand, the chain of *its* group (read from the loaded map, no statement),
  its own restriction rule and its own assignment. Measured: a subtree with one restricted
  gallery 18 → 10 statements, a gallery in a nested group 20 → 10, a three-gallery subtree
  40 → 12. The number of statements no longer grows with the **group-chain lookups** of
  the subtree — the chain of a gallery is no longer resolved per gallery. The **total**
  still grows with the number of galleries, by one statement per restricted gallery (the
  personal-assignment check) and one per gallery whose own restriction is inherited (the
  model's group load). Measured, own restriction: 1 gallery 10, 3 galleries 12, 10
  galleries 19 statements (before: 18, 40, 117).
  **Scope:** this is **not** a read path — the callers are `GalleryController:91/445`,
  `GroupRequest:44`, `GalleryService:459`, one group per call. The gain is **0–10
  statements per call** (≈8–10 in the typical restricted-gallery case) and grows with the
  subtree (98 statements for ten galleries) — measured, not a target. It applies only to a
  photographer who holds no personal assignment to the **target** group and whose subtree
  holds galleries: the loop over the subtree is skipped only for a photographer who holds
  the target group itself — an assignment to an ancestor or a descendant does not skip it.
  What the baseline actually buys is the proof that the **group-chain lookups** no longer
  scale with the subtree, and that the decisions of the per-gallery walk are reproduced.
  **The remaining per-gallery cost** is (a) the personal-assignment check
  (`photographer_galleries`), one statement per restricted gallery, and (b) the gallery's
  own restriction rule (`Gallery::effective_restricted_photographers`), which reads the
  gallery's group and its parent chain per gallery (1 + the group's depth) when the
  gallery's own flag is null. (b) belongs to the model, not to the brand chain, and was
  deliberately not reimplemented here.
- **The org group scope is resolved once per request.** `getOrgGroupScope()` reads the
  `gallery_group_org` pivot and walks the subtree; it is memoized per org id **inside the
  request**. The memo lives in a `scoped` container store, so the invalidation reaches every
  instance of the service — a directly constructed service cannot hold a stale scope either.
  The store is flushed with the other scoped instances: by Laravel before every queue job, and
  in the HTTP path by this deployment's request model (a fresh application instance per request
  under php-fpm). A long-lived worker that reuses one application instance would have to flush
  the scoped instances itself.
- **The memo is dropped by every write that can revoke a delegation.** A write to the
  `gallery_group_org` pivot or to the `gallery_groups` tree invalidates the memo. The
  invalidation is wired on the database connection **and** on the query event, so that neither a
  forgotten dispatcher listener (the query-counting test helpers remove those) nor a replaced
  connection can leave a stale scope behind.
- **There is deliberately no cache across requests.** A cached scope would hand out a delegation
  that was revoked in the meantime — a detached group, a changed tree, a moved gallery. That is
  a fail-open, so the service stays stateless across requests and only the repeated resolution
  *within* one request is removed.

The baselines are pinned in `OrgScopeQueryBaselineTest`, `BrandFilterChainQueryBaselineTest`
and `GalleryGroupManageQueryBaselineTest`. They pin a **measured** state, not a target: a
deliberate change of the cost is expected to turn them red and to update them in the same
change. The management baseline pins the **decisions** of its fixture cases against a
reproduction of the per-gallery walk *and* the statement count per case, so an optimisation
that changes an access decision and one that only changes the cost are distinguishable.
It pins the four rules of the loop that a mutation could silently drop — the gallery's own
brand, the unrestricted gallery, the photographer's group subtree in both directions, and
the chain of the gallery's own group (the last one an access-widening mutation that no
other test in the repository caught) — and the measured scaling pairs
(1 gallery 18 → 10, 3 galleries 40 → 12, 10 galleries 117 → 19).

## 7. Sanctum-Token-Speicher (V066) — JWT → Sanctum migration

> **Historical migration record (2026-12 note).** This section documents the
> JWT→Sanctum migration of Portal #9. The browser cookie transport it describes
> (D-75/D-76: two `rp_jwt` cookies) is superseded by the opaque browser session
> (§8): browsers now hold `rp_session`, and `rp_jwt`/`rp_jwt_refresh` are legacy
> names that are no longer issued. The Sanctum bearer path for the Lightroom
> plugin, MCP and machine clients remains. The narrative below keeps the state
> and the reasoning of that migration.

Phase 1 of Portal #9 added this storage table as a **schema-only, additive change**.
Phases 3/4 then flipped the `api` guard to `sanctum_transient` and removed
`php-open-source-saver/jwt-auth` entirely
([D-77](01-roles-and-access.md#d-77-signed-links-move-completely-to-hmac--jwt-package-removed)).
The guard name stays `api` and only its driver changed (D-74); the two httpOnly
cookies keep their names and the 240-minute/7-day windows (D-75/D-76); roles stay
live DB queries, never stored abilities (D-78). The table below is unchanged by
the later phases — there is nothing to backfill, since JWT cookies were never
token rows. `backend/tests/Feature/Auth/LegacyAuthContractTest.php` now pins the
Sanctum cookie/guest contract and the `/api/auth/refresh` shim; the two old
JWT-wire-format pins were adapted to it.

**Why the table is needed.** [D-73](01-roles-and-access.md#d-73-transient-guest-grants-as-structured-abilities-behind-a-custom-guard)
models transient guest rights (guest id, redeemed invites, gallery grants) as
structured Sanctum abilities transported by the custom guard `sanctum_transient`;
[D-75](../security/csrf-strategy.md#d-75-two-httponly-cookies-with-sanctum-tokens-no-php-session)
carries the tokens in two httpOnly cookies (`rp_jwt`, `rp_jwt_refresh`) with no PHP
session and no `/sanctum/csrf-cookie`. Sanctum needs this table to store the token
records those mechanisms reference. Abilities remain **transport, not decision**:
`sanitizeTransientClaims()` / `filterGuestTransientClaims()` keep revalidating against
live invite state on every request (D-39/D-44), and roles stay live DB queries in
`AuthorizationService`, never stored abilities (D-78). The guard name `api` stays and
only its driver changes (D-74); `/api/auth/refresh` stays a shim with the unchanged
240-minute/7-day windows (D-76); no service-to-service scope tokens are introduced
(D-72, consistent with D-71).

**Schema decision.** `V066__create_personal_access_tokens.php` creates one new table
`personal_access_tokens` based on Sanctum's standard schema (as shipped in
`vendor/laravel/sanctum/database/migrations/`): `id`, `tokenable_type` (string),
`tokenable_id` (string), a composite `tokenable_type,tokenable_id` index, `name` (text),
`token` (string 64, unique), `abilities` (text, nullable), `last_used_at` (timestamp,
nullable), `expires_at` (timestamp, nullable, indexed), and `created_at`/`updated_at`.
Column and index creation is guarded with `Schema::hasTable` / `Schema::hasIndex` so a
replay is safe. No existing table, column or index is altered. The canonical migration
frontier and its measured count live only in [AD-2](../tech/07-architectural-decisions.md).

The one deliberate deviation from the Sanctum stock migration is `tokenable_id`:
`morphs('tokenable')` would create an `unsignedBigInteger` column, but portal actor IDs
are 36-character UUIDs (`users.id` via `HasUuids`) or, for DB-less guests,
`guest_<uuid>` (42 characters — `InviteController::redeem`, `ActorIdentity`). A bigint
column rejects those values on PostgreSQL and silently corrupts them on MySQL. A
`string` column holds both forms; Sanctum resolves the morph through `morphTo`
independently of the column type. This keeps [D-73](01-roles-and-access.md#d-73-transient-guest-grants-as-structured-abilities-behind-a-custom-guard)'s
DB-less guest identity possible without a synthetic `users` row.

**No backfill.** There is nothing to copy: existing JWT cookies are not token rows, and
tokens are issued fresh after the cutover. Seeding the table would create credentials
outside the login/refresh flow, so none is performed.

**Rollback.** `down()` is deliberately empty — `backend/AGENTS.md` states `down()` is
never executed, and a rollback of this additive table must not drop data written after
the migration. Reversibility here means the change adds a table without touching any
existing state.

## 8. Browser session, API tokens and magic-link exchange

One credential per client class; none of them carries authority by itself.

- **Browser session (opaque, server-side).** The browser holds one random
  secret in the `rp_session` cookie (production `__Host-rp_session`). The
  `browser_sessions` row is keyed by its SHA-256 hash and carries the actor
  (`user_id`, or a DB-less `guest_id` for invite guests), the host brand it was
  opened on, the auth level (`sso`, `activation`, `invite`, `org_invite`, `e2e`),
  the transported transient claims and both deadlines. It stores no authority:
  the account is re-read per request, roles stay live database queries (D-78)
  and every transient claim is revalidated against live invite state
  (D-39/D-44). A session presented on another brand's host, for a revoked or
  expired row, for a reserved null-brand actor, for a deleted account or for a
  guest without an active invite is refused and its row revoked.
- **API tokens (bearer).** The Lightroom plugin and machine clients keep
  Sanctum tokens in `personal_access_tokens` (`Authorization: Bearer`); MCP
  does not go through this Sanctum path but uses its own revocable opaque
  credential (`mcp_access_tokens`, D-139). The browser session cookie is never
  accepted as an MCP credential. The bearer path is the backend contract; the
  plugin obtains its token from the API-token management in the profile (§8).
- **SSO/OIDC.** The only interactive web login: the IdP identifies the person,
  the portal then opens the browser session. The OIDC ID token is a real JWT
  and is never the session credential ([SSO/OIDC](06-sso-oidc.md)).
- **Magic-link exchange.** The activation link is a one-time entry token
  exchanged for a browser session rather than a session itself: `GET` only
  checks that the token is known, unconsumed and unexpired, binds it to the
  browser with a short-lived `rp_magic_tx` transaction cookie and never consumes
  it; `POST` consumes the token atomically and opens the session, and only there
  are the brand, account and admin-address checks applied. At rest only a token
  hash is stored; a replayed or already-consumed token is rejected. The exchange
  is implemented for the activation flow only; model-access and personal magic
  links are not wired to it yet. Gallery invite links stay repeatable access
  grants until revoked and are not one-time tokens
  ([Magic links](02-magic-links.md)).

**API token management (Bearer, #484).** A registered account administers its
own Bearer credentials under `/api/auth/tokens` (`auth:api` plus
`throttle:api`): `GET` lists only its own tokens (`id`, `name`, `created_at`,
`last_used_at`, `expires_at`) without any token value, never shows legacy
`refresh` rows and returns the server-owned `default_name` for the profile form;
`POST` issues one token with no abilities and a 365-day expiry
(`AUTH_API_TOKEN_TTL_DAYS`, default 365, forwarded by the Compose file) under a
caller-chosen name (max 64 characters, default `Lightroom Plugin`; `refresh` is
reserved) and returns the plaintext exactly once, and
`DELETE /api/auth/tokens/{id}` revokes one own token. Both writes are owned by
`AuthTokenService`, and a revocation is audited as one structured
`api_token.revoked` log line (token id, name, user id — never the token value).
Minting requires the browser session: a Bearer credential may
list and revoke but must not mint an independent successor, so revoking a
leaked token really ends that credential graph. Revocation of an own legacy
`refresh` row is allowed even though it is never listed; a foreign or unknown
id answers 404. DB-less guests get 403: the token store belongs to persisted
accounts, and only a SHA-256 hash is ever stored. Abilities are transport only
(D-78), so an empty ability list grants no wildcard authority to any future
`auth:sanctum` consumer; the `api` guard resolves the actor from the token's
morph and maintains `last_used_at` on use.

**MCP token administration (D-139).** The self-service MCP routes under
`/api/mcp` split by credential: `GET /api/mcp/tokens`,
`GET /api/mcp/catalog` and `DELETE /api/mcp/tokens/{id}` accept the Bearer
credential, but `POST /api/mcp/tokens`, `PUT /api/mcp/tokens/{id}` and
`POST /api/mcp/tokens/{id}/secret` are browser-session-only. A Bearer
credential may list and revoke but must not mint an independent successor or
read a secret back: otherwise a leaked Bearer token could bootstrap an MCP
credential that survives its own revocation. The three routes refuse any
request carrying an `Authorization` header, but Laravel's middleware priority
runs `auth:api` before the browser-session middleware: a valid Bearer is
refused with 403 and a German message pointing to the browser session, while a
malformed or invalid Bearer is already unauthenticated (401) and never falls
back to the browser cookie. The check is header presence, independent of
whether the bearer value is valid, and no MCP credential is issued, changed or
revealed in either case.

**Lifecycle.**

- **Sliding idle, hard absolute:** activity extends the idle deadline at most
  every `auth.browser.touch_interval` (5 min) and never beyond the absolute
  deadline; expiry needs no cleanup write to be effective, the resolver refuses
  it.
- **Rotation:** login and privilege changes (merged invite claims) issue a new
  secret and invalidate the old row, so a fixated or pre-grant id cannot be
  replayed. Consuming a one-time activation link revokes every prior browser
  session of the account first.
- **Revocation:** logout revokes the presented session and clears the cookie
  (idempotent); account-wide revocation is available to administrative flows;
  a guest session loses its credential when its last invite is revoked.
- **Brand binding:** the session belongs to the host brand that opened it; a
  cookie leaked to another brand's host is useless there.

## Related
- [Magic Links & Invites](../auth/02-magic-links.md) � transient access for guests overriding role model
- [Roles & Access Management (Single Org)](../auth/03-roles-and-rbac.md) � enterprise RBAC evolution of the role system
- [Audit Logs & GDPR](../delivery/02-audit-logs.md) � access logging and data minimization
- [Frontend Brand & Org Isolation](../infrastructure/10-frontend-brand-tenant-isolation.md) � Super Admin Org-unrestricted access

## Owner Decisions

### D-39: Re-validate existing gallery grants on read

Re-validate existing gallery grants against the current selection-gallery and subtree safety when they are read, not only when granted: a grant that became unsafe is fail-closed and loses access.

### D-40: One sorted lock set in `OrgController::syncUsers`

Lock the org row, the actor row and the member rows in one sorted set so two concurrent syncs of one org cannot deadlock, with the org→user order shared by invite redemption, the deferred reset auto-join and `OrgController::destroy()`; the org row serialises syncs of one org rather than every `users.org_id` write, and the proof needs two real database connections. See [review closure](../security/2026-10-18-review-closure.md) and `backend/tests/scripts/org-sync-deadlock-postgres-probe.sh`.

### D-43: The direct gallery assignment offers delivery galleries only

A direct gallery assignment to a user may carry delivery galleries only: a newly requested non-delivery gallery is rejected by the API and not offered in the UI, an already assigned gallery is not silently revoked by an unrelated save, and a selection gallery reaches a client through an invite.

### D-44: A re-resolved actor keeps its validated transient claims

When media delivery and the photo download re-resolve a registered actor from the database, they carry the transient claims the request's token was validated with onto it, and the authorization layer re-validates them against the live invite state; a token carrying gallery claims without invite provenance is carried as it is.

### D-72: No service-to-service scope tokens for the ku-online client

The service-token scope requirement for the ku-online client (`invoices:write`, `documents:write`, `verification:read`) is **removed**, consistent with D-71: a future server-to-server integration needs its own decision and contract, and `ModelAccessToken` stays a 24-hour magic link that is not a service-token substitute. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-73: Transient guest grants as structured abilities behind a custom guard

Transient guest rights (guest id, redeemed invites, gallery grants) are **structured Sanctum abilities** behind the custom `sanctum_transient` guard that hydrates the DB-less `User` — no dummy row, no persistent `GuestSession` — and abilities are transport, not decision: `sanitizeTransientClaims()`/`filterGuestTransientClaims()` revalidate against live invite state on every request (D-39, D-44) and roles are never copied into abilities (D-78). Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-74: Keep the guard name `api`, swap only the driver

The guard name `api` stays unchanged and only the driver changes from `jwt` to Sanctum, which keeps the roughly 541 call sites untouched while `management`/`super_admin` middleware and the `Role` model behave identically. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-76: Keep `/api/auth/refresh` as a shim with unchanged windows

> **Superseded (2026-12) by the opaque browser session.** The browser no longer
> uses an access/refresh cookie pair and has no `/api/auth/refresh`; its session
> slides by idle window under a hard absolute cap (§8). The 240-minute
> `auth.migration.access_ttl` window remains for short-lived bearer tokens
> issued by `AuthTokenService`; self-service personal access tokens are
> long-lived (§8). The decision below stays as history.

`/api/auth/refresh` stays a compatibility shim with the unchanged 240-minute access window and seven-day refresh window; frontend refresh handling adapts to the credential format only. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-77: Signed links move completely to HMAC — JWT package removed

`php-open-source-saver/jwt-auth` is removed entirely, including as a signature library, and every signed-link use — the seven-day shared links and offer tokens of D-48 — moves to HMAC/`URL::temporarySignedRoute` with the D-48 contract re-proved (validity, non-revocability, generic 404, no leakage) by characterization tests added before the change. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).

### D-78: Roles are never copied into stored abilities

Roles stay live database queries in `AuthorizationService` and are never copied into stored Sanctum abilities, which would create a second, drifting authority source; only transient rights travel as abilities (D-73). Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9).
