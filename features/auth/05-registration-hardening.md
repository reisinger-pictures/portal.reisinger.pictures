---
domain: auth
topic: registration-hardening
status: removed
---

# Registration (removed)

`POST /api/auth/register`, `POST /api/auth/forgot-password`,
`POST /api/auth/reset-password` and the login lockout were removed together
with the password login on 2026-12-18. The web login is SSO-only
([SSO über Authentik](06-sso-oidc.md)).

Accounts are provisioned by the IdP, by an admin or through an invite.
Passwordless entry uses the activation magic link
(`GET /api/auth/magic/validate` + `POST /api/auth/magic/consume`, see
[Magic Links](02-magic-links.md) §4/§5 and `ActivationTokenService`), which
also applies the deferred organisation auto-join after the e-mail address is
proven.

The former registration-hardening contract (`RegistrationGuardService`,
`REGISTRATION_*` environment keys, D-92) has no code path left and its
configuration was removed with the endpoint. The implementation remains in git
history.

## Owner Decisions

### D-92: The 25.11.2026 registration wave is an incident, not an authorized pentest

The registration wave of 25.11.2026, 02:06–02:20 CET, is classified **„Nein / unklar"** — there is no authorization for a penetration test, so it is documented as a security incident from which no result is inferred; the host-side checks (accounts, source IPs, log correlation, resets) remain with the owner, and the portal's response is the hardening at `POST /api/auth/register` (exact domain blocklist, count-first per-IP and per-domain budgets, opt-in MX/DNS check, fixed German error bodies and an address-free log schema). Issue [#67](https://github.com/reisinger-pictures/portal.reisinger.pictures/issues/67), [registration hardening](05-registration-hardening.md).
