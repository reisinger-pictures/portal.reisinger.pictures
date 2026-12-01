# Content Security Policy

## Status: Implemented (2026-10-21) — the production policy is now readable in this repository

## The policy

The production policy is served by Caddy in front of the portal (the
`Content-Security-Policy` response header, `proxy-stack`'s `Caddyfile`). Its
text is mirrored here in one machine-readable place, so it can be reviewed
without access to the host:

```
default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src 'self' https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'
```

The authoritative copy is [`deployment/content-security-policy.txt`](../../deployment/content-security-policy.txt) — the file, not this prose. The canonical source stays the Caddy volume of `proxy-stack`; this repository holds a **readable mirror** plus a drift check (see below).

## What each directive means for this application

| Directive | Why the application needs it |
|---|---|
| `default-src 'self'` | Everything is served from the portal's own origin (the SPA and the API are same-origin, see [`csrf-strategy.md`](csrf-strategy.md)). |
| `script-src 'self' https://challenges.cloudflare.com` | The portal serves its own bundle only. The Cloudflare origin carries the Turnstile widget script, which the risk-based challenge loads (the challenge itself is off in production, D-55). Stripe.js is no longer loaded anywhere — new online payments use Mollie's hosted page, which is a top-level navigation, not an embedded script (D-63, #60). |
| `style-src 'self' 'unsafe-inline'` | React's inline `style` attributes and imperative style writes need it: `frontend/src/ui/components/KanbanBoard.tsx:58`, `frontend/src/ui/components/WysiwygEditor.tsx:339`, `frontend/src/logic/brandRegistry.ts:45`. Tailwind compiles at build time and injects no runtime style. |
| `img-src 'self' data: https:` | `data:` for the generated previews (the watermark preview is a `data:` URI). The galleries deliver same-origin via `/api/media/…` (`backend/app/Models/Photo.php:177`), so the `https:` allowance has **no consumer in the code** — it is a leftover that the portal does not need and does not use. |
| `font-src 'self'` | The portal serves its own fonts; no third-party font host. |
| `connect-src 'self' https://challenges.cloudflare.com` | Every API call is same-origin, including the Mollie checkout create and the return-page status read. The Cloudflare origin is the challenge's own network traffic. No browser code talks to a payment provider directly any more. |
| `frame-src 'self' https://challenges.cloudflare.com` | The Turnstile frame and the portal's own same-origin EA document/PDF previews. The Stripe card iframe and its 3DS/SCA frames are gone with the frontend integration. Preview responses carry exactly one `X-Frame-Options: SAMEORIGIN`: the backend sets it with `HeaderBag::set()` (`SetSecurityHeaders`), which replaces any earlier value, and the edge fragment (`caddyfile/conf/20-portal.caddy`) declares `header X-Frame-Options SAMEORIGIN` without the appending `+`. Conflicting values make the browser fall back to `DENY`, which blocks the portal's own previews; `SAMEORIGIN` still prevents third-party framing. |
| `object-src 'none'` | No plugins, no `<object>`, no `<embed>`. |
| `base-uri 'self'` | A `<base>` tag may not redirect the relative URLs. |
| `form-action 'self'` | Forms may only post to the portal's own origin — no form-action hijacking into a third party. |

## Stripe origins removed (2026-11-16, #60)

Once the frontend carried no Stripe code, the three Stripe origins in the policy
became dead allowances that only widened what an injected script could load. They
are gone: `js.stripe.com` from `script-src` and `frame-src`, `*.stripe.com` from
`connect-src` and `frame-src`. Stripe is now removed completely (no account, no
credential, no code), so no provider origin is needed at all. Mollie needs **no**
new origin — the portal sends the customer to Mollie's hosted page as a top-level
navigation and reads the payment status server-side, so nothing is framed,
scripted or fetched from the provider in the browser.

Measured after the rollout: the served header, the mirror and the Caddyfile agree
(`./scripts/check-csp-policy.sh` exit 0), and loading `/`, `/impressum` and
`/widerruf` in a real browser produces no `Refused to …` console entry — only the
401s of the unauthenticated API probes a guest always makes.

## Other policies in this repository

This document describes the **page** policy the portal serves. Two other CSPs exist and are not covered by the mirror:

- **The uploaded watermark SVG** is served with its own, stricter policy: `backend/app/Http/Controllers/SettingsController.php:110` answers that download with `default-src 'none'; style-src 'unsafe-inline'; sandbox` — the SVG is user-uploaded, so it must not be able to pull anything. It is the only `Content-Security-Policy` in the backend.
- **The invoice and the contact sheet carry no CSP.** They are PDFs delivered with `Content-Type` and `Content-Disposition` only (`backend/app/Http/Controllers/ModelContactSheetPublicController.php:94`). A PDF is not a document that a browser renders in the page context, so the page policy does not apply to it.
- **The E2E environment has no CSP at all** (see the blind spot below).

## Enabling Turnstile requires a policy change

The card-testing protection can enable Cloudflare Turnstile as a risk-based
challenge. The widget loads its script from Cloudflare
(`frontend/src/ui/client/components/TurnstileWidget.tsx:5`) and renders in a
Cloudflare frame, so the policy must allow `https://challenges.cloudflare.com`
in `script-src`, `frame-src` and `connect-src`.

**Done on 2026-10-22** (owner decision D-55): the Caddyfile of the
`proxy-stack` repository now allows that origin in the three directives, the
mirror in `deployment/content-security-policy.txt` follows, and the drift check
below proves that host and repository say the same thing (exit 0 measured
after the rollout). The challenge itself stays **off**: the production
configuration has no `TURNSTILE_SITE_KEY` and no `TURNSTILE_SECRET`, so the
risk-based branch does not run. The remaining conditions of the rollout
contract — the payment-provider dashboard checks for the provider in use (today
Mollie, D-63), the data-protection approval for Cloudflare as a processor, and
the siteverify check — are unaffected by the policy change; the policy was the
one purely technical prerequisite.

## The E2E suite is structurally blind for CSP violations

This is a property of the test environment, and it is **not** a defect of the application:

- The CI and local E2E servers run Vite's dev server, and `frontend/vite.config.ts` sets **no** `headers` key — so the suite runs **without any CSP header at all**.
- The production policy lives in the Caddy volume of `proxy-stack`, not in this repository (until 2026-10-21 it was in no file of this repository at all). A copy had to be *guessed*, and a wrong guess produces more than a thousand failures that say nothing about the product.

**What is checked instead:** the renderer test enforces the concrete invariant in an `Image` mock — the allowlist `['data:', 'https:']` — and rejects everything else with an `error`. Two additional tests pin the mock itself. That is the substitute for the missing header: the suite proves the concrete rule instead of re-creating the environment.

**Remaining blind spot:** other future CSP blocks (scripts, fonts, `connect-src`) stay invisible for E2E. The precondition for closing that gap is a policy text that is readable in the repository — which this document provides. Adding the header to the E2E environment is then a deliberate step (not a guess), and it belongs to the owner together with `proxy-stack`, because the policy is served from there.

## Drift check

The mirror can drift from the host. One command proves they still agree:

```sh
./scripts/check-csp-policy.sh
```

It reads the policy from the host (the Caddy container's `Caddyfile` plus all `conf/*.caddy` fragments imported by `import conf/*.caddy`) and compares it with `deployment/content-security-policy.txt`. Since 2026-11 the page policy lives in a fragment, not in the main `Caddyfile`; a separate snippet fragment declares `frame-ancestors 'none'`. The check therefore compares the mirror against the whole set of declared CSP headers (order-independent). Exit 0 means the mirror is among them; exit 1 means the host serves no matching policy — then the mirror is updated here (and the change is reviewed like any other contract change).

The check follows the same pattern as [`check-license-pricing.sh`](../../scripts/check-license-pricing.sh) and [`check-seeded-settings.sh`](../../scripts/check-seeded-settings.sh): it runs from the checkout against the host, it needs no secret, and it is read-only.

The same command also checks the edge's `X-Frame-Options` contract against the local fragment: exactly one `header X-Frame-Options SAMEORIGIN`, no `DENY` and no appending `header +`. That part needs no ssh, so `./scripts/check-csp-policy.sh --local-only` runs in CI without host access; the CSP comparison itself still reads the host. The fragment in this repository is a readable contract mirror, not the deployed config: the Caddy volume of `proxy-stack` stays authoritative, and a change to the edge header must be applied there too.

## Manual check of the preview flow

The E2E servers are the backend and Vite only, with no Caddy in front, so a browser test there cannot produce the edge header. The rendered preview is therefore verified on production:

1. Open `https://portal.reisinger.pictures/steuern?bereich=belege&jahr=2026&monat=12` and choose "Vorschau" for `SVS Vorschreibung 2026 Q4.pdf`. The dialog renders the PDF and the console contains no `Refused to display … in a frame` entry.
2. Read the response headers (or use DevTools → Network → the preview request → Response Headers):

   ```sh
   curl -sS -D - -o /dev/null -b '<session-cookie>' \
     'https://portal.reisinger.pictures/api/management/ea/documents/42/preview' \
     | grep -i '^x-frame-options:'
   ```

   Expected: exactly one line, `x-frame-options: SAMEORIGIN`.
