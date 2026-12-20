# CSRF Strategy

## Status: Implemented with review requested (2026-10-23)

## Architecture

- The React SPA and `/api/*` are same-origin in production.
- The SPA uses `credentials: 'include'` and the API issues one host-only,
  `HttpOnly; SameSite=Lax` browser session cookie: `rp_session` locally and in
  tests, `__Host-rp_session` in production (the `__Host-` prefix requires
  `Secure`, `Path=/` and no `Domain`). `rp_jwt` and `rp_jwt_refresh` are legacy
  names of the JWT era; the browser no longer receives them. API clients
  (Lightroom plugin, machines) authenticate with an explicit Sanctum bearer
  token instead; MCP does not use that Sanctum path but its own revocable
  opaque secret (`mcp_access_tokens`, D-139). How the Lightroom plugin obtains
  its bearer token is still open (Issue
  [#484](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/484)).
- Laravel trusts only the direct proxy peer for `X-Forwarded-For` and
  `X-Forwarded-Proto`; it deliberately does not trust `X-Forwarded-Host`.
  Vite's local proxy changes `Host`, so local browser origins are compared with
  the configured `app.frontend_url` as well as the effective request origin.
- There is no application `config/cors.php` allowlist. The production API is
  same-origin; cross-origin browser access is not part of the client contract.

## Unsafe-request contract

All `/api/*` methods other than `GET`, `HEAD`, and `OPTIONS` are treated as
unsafe:

1. If `Origin` or `Referer` is supplied, each supplied value must parse to the
   effective request origin or the origin configured by `app.frontend_url`.
   Invalid, `null`, and cross-origin values are rejected with `403`. If both
   headers are present, both must match.
2. An unsafe request with the browser session cookie (`rp_session` /
   `__Host-rp_session`) must include a valid same-origin check and the CSRF
   token described below. A missing/invalid origin, cookie token, or header
   token fails closed with `403`, even if an Authorization header is also
   present.
3. Cookie-less requests without Origin/Referer remain available to non-browser
   API clients using bearer credentials or high-entropy token-link credentials.
   Any supplied cross-origin Origin/Referer is still rejected. This preserves
   existing server/plugin and token-link flows without allowing browser form
   submissions to cross the boundary.
4. A mutation body must be `application/json`. `multipart/form-data` is accepted
   only on the existing file endpoints:
   `/api/management/upload`, `/api/management/settings/watermark`,
   `/api/management/invoices/extract-offer`,
   `/api/model-registration/{token}`, and `/api/model-profil/{token}`.
   Form-encoded, text, and other mutation bodies are rejected with `415`. The
   boundary governs what a body may be, not whether one exists: a request with
   no `Content-Type` and an empty body (body-less `DELETE`, zero-payload `POST`)
   is allowed, while a request with no `Content-Type` but a non-empty body is
   still rejected with `415`.
5. The payment-provider webhook ingress is exempt from browser-origin and
   cookie-token checks because the provider does not authenticate with a browser
   session: Mollie's classic webhook carries only an untrusted payment id that the
   server re-fetches with its own server credential, so the request body is input,
   never authority. The secret-gated internal FTP event ingress is similarly
   exempt because it authenticates its caller with `FTP_EVENT_SECRET`. Both still
   require JSON content.

## CSRF token protocol

- API responses set a host-only, `SameSite=Lax`, JavaScript-readable
  `XSRF-TOKEN` cookie. Its value is a nonce signed with `APP_KEY`; it is
  stateless and requires no database/session state. Its signature is bound to
  the SHA-256 hash of the presented browser session secret, so a token minted
  for one session cannot be replayed with another (without a session cookie the
  binding is the empty string: pre-login requests and public mutations). It
  expires with the longest browser-session window
  (`max(auth.browser.absolute_ttl, auth.browser.admin_absolute_ttl)` in
  `backend/config/auth.php`) and is re-issued on every API response, so a
  still-valid session never runs into a missing token.
- Cookie-authenticated unsafe requests must echo that value in the
  `X-XSRF-TOKEN` header. The server checks the signature, expiry, and constant-
  time equality between cookie and header.
- `frontend/src/api.ts` reads the cookie and adds the header to unsafe JSON,
  multipart, download-mutation, and refresh requests. It does not add a custom
  header to safe reads. Direct login, registration, and logout requests in
  `frontend/src/logic/useAuth.ts` use the same shared helper.
- Scripted browser clients that authenticate with the browser session cookie
  instead of a bearer token are held to the same contract: they must send a
  matching `Origin`/`Referer` and the `X-XSRF-TOKEN` header. The E2E helpers do
  exactly that (`frontend/tests/e2e/helpers/BrowserAuthHeaders.ts`); a harness
  call that carries a folded `Cookie` header uses `browserAuthHeaders()`, while
  the standalone Playwright `request` fixture — whose own cookie jar holds the
  browser session after a harness login — uses
  `browserAuthHeadersFromRequest()`, which reads the token from that jar and
  mints one through `GET /api/ping` when the jar has none yet. The backend
  tests use `Tests\TestCase::csrfCredentials()`, which mints the token through
  a real API response.
- Login is protected even before a browser session cookie exists: a browser-supplied
  cross-origin `Origin`/`Referer` is rejected, and an HTML form cannot satisfy
  the JSON-only mutation boundary. The token is additionally sent whenever the
  SPA already has one.

## Review note

The defensive contract for this round intentionally permits a cookie-less
request with no Origin/Referer so non-browser bearer-token and token-link clients
continue to work. Browser unsafe requests carry Origin or Referer and are
validated; cookie-authenticated unsafe requests additionally require the
signed double-submit token. The multipart allowlist is limited to the five
currently used upload paths above. Owner review is requested to confirm these
two compatibility boundaries; neither is silently expanded to other API
routes.

## Defense-in-depth

- `SameSite=Lax` prevents cookies on cross-site subresource/form requests in
  supporting browsers, but is not treated as the sole CSRF control.
- `HttpOnly` keeps browser session credentials inaccessible to JavaScript.
- The API is JSON-only except for the explicit multipart upload paths.
- Route authentication and role authorization remain required where specified;
  they are independent of the CSRF checks.

## Owner Decisions

### D-75: Two httpOnly cookies with Sanctum tokens, no PHP session

> **Superseded (2026-12) by the opaque browser session.** The browser now holds
> one host-only `rp_session` cookie (production `__Host-rp_session`) whose
> server-side session is stored in `browser_sessions`; `rp_jwt`/
> `rp_jwt_refresh` are legacy names and are no longer issued to browsers. What
> still holds from this decision: no PHP session, no `/sanctum/csrf-cookie`
> endpoint, and the double-submit CSRF strategy. The text below stays as the
> historical record.

Credentials are carried in two httpOnly cookies (`rp_jwt`, `rp_jwt_refresh`) holding Sanctum tokens; there is no PHP session and no `/sanctum/csrf-cookie` endpoint, and the existing double-submit CSRF strategy stays. Issue [#9](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/9) and [CSRF strategy](csrf-strategy.md).
