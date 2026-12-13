# Mollie Payments

## Checkout contract

New positive-value, immediate online orders use Mollie's Payments API. The portal creates one payment for a persisted order and redirects the customer to the HTTPS URL returned by Mollie's hosted checkout link. It does not create catalogues, subscriptions, or standalone reusable payment links. The provider is never told a browser-supplied amount.

The invoice snapshot is written before the provider call and is the order evidence: its integer-cent `total_gross`, EUR currency, line items, license conditions, and any withdrawal-consent evidence are copied into a versioned, immutable payment-attempt snapshot. The provider amount is derived from that snapshot using exact cents; it must equal `orders.total_amount`. This project currently records net and gross as the same cents amount with a null tax rate; the Mollie path uses the persisted gross field rather than inferring that semantic from the column name `total_amount`.

The Payments API request contains only the snapshot amount in EUR, a bounded order reference, the server-generated redirect and webhook URLs, one payment method chosen by the customer from the portal-side allowlist, and minimal non-PII metadata (`order_id`, payment-attempt UUID, amount in cents, and currency). No customer address, email, license lines, or notes are sent to Mollie. An unset or unsupported method fails closed. Live availability for an Austrian business and its fees are not inferred by the application.

## Allowed payment methods (portal-side allowlist)

The allowed methods are repository configuration, never a Mollie Dashboard setting: a Dashboard toggle must not be able to enable a method that issues its own customer document. `MOLLIE_PAYMENT_METHODS` is a comma-separated list; entries are trimmed, lowercased and empty entries dropped, and the configured order is the customer-visible order with the first entry as default. Every id must match `^[a-z][a-z0-9]{1,31}$`.

The BNPL and instalment families are rejected in code: `klarna`, `in3`, `billie`, `riverty`, `voucher`, and `giftcard` require order lines and/or issue their own invoice or credit note, which the portal cannot control. A list that contains a forbidden or malformed id disables **the whole list** and therefore payment creation (`503`, no attempt); it is never silently reduced to the remaining ids. The refusal is logged with the offending id and a closed reason (`invalid_format`, `forbidden_method`); no credential or payload is logged.

The deprecated single `MOLLIE_PAYMENT_METHOD` is only a fallback when `MOLLIE_PAYMENT_METHODS` is unset or empty, so existing environments keep working with a one-entry list. An empty list and an empty legacy value disable online payment creation.

`GET /api/payment-methods` is the read-only cart view of the allowlist. It requires the same authentication as the surrounding cart endpoints, returns `{"methods": ["…"]}`, exposes no credential, and makes no provider call. An invalid configuration answers with an empty list, which the checkout then refuses with `503`. The frontend maps ids to German labels and ignores ids it does not know; the server validates every submitted id again, so an unknown id can never reach a payment.

The checkout request keeps `payment_method: "mollie"` and adds the optional `mollie_method`. Absent means the first allowlist entry, which keeps older clients working. A value outside the allowlist is rejected with `422` before an order or attempt exists. The chosen id is part of the immutable attempt snapshot (`payment_method`), so the record shows what the customer picked; a resumed attempt always sends its own snapshot value and never switches the method silently.

The Mollie hosted redirect is presentation only. It cannot set an order paid. The authenticated, owner-scoped order endpoint and the Mollie webhook/reconciliation path are the only sources of payment status for the customer UI. `paid` is the sole Mollie state that can transition an immediate order to `paid`, enqueue its invoice through the existing durable claim, and grant download eligibility. `authorized`, `open`, `pending`, failed, canceled, expired, refunded, and charged-back states do not grant access. Invoice, collective delivery-note, signed-quote, and settled-free orders retain their existing non-provider paths.

## Payment attempts and failure boundaries

`mollie_payment_attempts` is append-only in identity and order evidence. Each row belongs to exactly one order and generation and stores a UUID attempt ID, a unique per-attempt Mollie idempotency key, nullable unique Mollie payment ID, mode, credential fingerprint, exact amount/currency snapshot, hosted URL, provider status, and timestamps. The order/generation and Mollie-payment-ID unique indexes are the durable uniqueness boundaries. Existing Stripe IDs and orders are not copied, rewritten, or deleted.

An attempt row is committed before the remote create. Retries with a known Mollie payment reuse its persisted hosted URL; create recovery may resend the same request and key only while Mollie's one-hour cache window and the same credential fingerprint are known to apply. A 409, a credential change, or an unknown create after the one-hour window is ambiguous: do not create a replacement payment. Keep the order pending and expose a retryable support state. The attempt is deliberately never resolved automatically and no UI path creates a replacement: support checks it in the Mollie Dashboard, and a verified payment still settles through the webhook or `mollie:reconcile-payments`. Retries after a verified failed, canceled, or expired payment may use a new generation, with a bounded attempt count. An open, pending, or authorized attempt blocks replacement.

Classic Mollie webhooks contain only an untrusted payment ID. The handler retrieves the payment using the configured server credential and validates payment ID, attempt/order/brand identity, test/live mode, exact gross cents, and EUR currency before changing state. It binds a missing local payment ID only when the fetched payment metadata identifies an existing creating attempt and all snapshot checks pass. Unknown IDs are acknowledged without exposing order data. Transient provider, database, or mail-queue failures return a retryable response. Duplicate/reordered events and the checkout-return race converge through row locks, unique indexes, conditional state transitions, and the durable invoice-mail claim.

The bounded `mollie:reconcile-payments` command retrieves known nonterminal attempts, applies the same identity and state rules as the webhook, and reports ambiguous attempts and duplicate paid attempts. It runs every five minutes with `withoutOverlapping()` and the shared `onOneServer()` scheduler lock. Attempts with no known payment ID and no safe idempotency retry are never retried automatically. If two different Mollie attempts for one order are verified paid, access/mail is granted at most once; the extra payment is logged for urgent operator action and must be refunded in the Mollie Dashboard. Refunds and chargebacks revoke download eligibility through the order's existing `refunded` or `disputed` status handling; a later stale `paid` notification must not reopen access, except a verified paid payment whose charged-back amount is back to exactly zero (a won/reversed dispute), which restores `paid` through the same settlement path while every other non-pending state stays terminal. A partial chargeback (greater than zero but smaller than the payment amount) is recorded like a partial refund — into `refunded_amount_cents` without double-counting any refunded portion, with a `partial_chargeback` warning — and the order keeps its status; no new status is introduced.

The same command also re-reads verified paid attempts for late refunds and chargebacks that arrived without a webhook and without anyone opening the order (#3). It reads `amount_refunded` / `amount_charged_back` through the authenticated provider credential and applies them through `applyVerifiedPayment()`, the same seam as the webhook, so the cumulative refund write and its late-refund correction remain idempotent (unique `payout_corrections_refund_identity_unique`, monotonic stored amount). To bound provider traffic there is no creation-date cutoff (#470, owner decision 2026-12-13): every still-paid attempt whose last verified read is older than `MOLLIE_REFUND_RECONCILE_INTERVAL_DAYS` (default 3) is eligible, however old it is, so a refund on a years-old payment whose webhook was missed is still corrected. Each run re-reads at most the command's bounded batch (`--limit`, default 200), stalest `last_reconciled_at` first, and every verified read advances `last_reconciled_at`, so a large history drains over successive runs instead of one unbounded pass. A manual refund in the Mollie Dashboard is therefore verified and recorded by the scheduled reconciliation even when no webhook for that payment ID is ever delivered.

## Schema decision (V053)

The existing order columns cannot safely represent more than one provider attempt, distinguish an unknown remote create from a completed create, retain a payment ID after a replacement attempt, or enforce provider-ID uniqueness. V053 therefore adds only `mollie_payment_attempts`, rather than repurposing the Stripe PaymentIntent column or widening an order row with a single Mollie ID. It has a restrictive FK to `orders`, a unique `(order_id, generation)` key, unique attempt and idempotency UUIDs, and a unique nullable provider payment ID. Its snapshot is immutable after insert; mutable status/URL/payment-ID/reconciliation timestamps are the only application-managed updates.

There is no backfill: the table is exclusively for newly-created Mollie attempts. The Stripe provider columns were **dropped in V054** (AD-2) after the 2026-11-17 measurement below proved them empty; they are no longer part of the schema. V053's rollback is intentionally empty; dropping an attempt ledger could erase financial reconciliation evidence. Rolling application code back leaves the additive table unused and does not alter invoice or order data.

## Customer UI contract

The cart offers exactly one online option, "Online-Zahlung", which is the default; the invoice option stays role-gated and unchanged. When the allowlist contains more than one method the cart shows a radio list with German labels under that option, preselects the first entry, and sends the selected id as `mollie_method`; unknown ids from the endpoint are ignored. When exactly one method is allowed there is no extra click and no visible change from the single-method cart. There is still no provider selector and no Stripe option. Submitting a payable cart posts the payment method `mollie` and, when the server answers with a `checkout_url`, performs a top-level navigation to it. The browser accepts only an HTTPS URL on `mollie.com` or a `*.mollie.com` host and otherwise refuses to navigate, keeps the cart, and shows a German error — the server performs the same check, so a tampered response cannot redirect the customer.

The cart and its checkout identity survive the redirect: returning without paying resumes the same order and attempt instead of creating a second payment. The chosen `mollie_method` is part of that identity, so picking a different method on the same cart starts a new checkout with a new idempotency key instead of resuming the earlier payment; the previous `pending_payment` order and its open payment stay untouched and are settled or left to reconciliation on their own. The return URL is `/checkout/return?order_id=…`; that view polls the owner-scoped `GET /api/orders/{id}/payment-status` with a bounded number of attempts and derives its state only from the server's order/attempt status (`paid`, ambiguous, failed/canceled/expired, still open). The redirect parameters are never evidence: an untouched order that comes back pending is shown as pending, never as paid. Invoice and delivery-note orders are reported through the existing order views, not through this return page.

## Cutover and operations

Stripe is removed: no account, no credential, no `stripe/stripe-php` package,
no webhook route, no reconciliation command and no Stripe config key. There is
no parallel operation of two providers and no provider selector. The retired
Stripe columns were dropped in V054 (AD-2); with no stored provider marker and
no other online provider, every positive pending order is a Mollie claim.
`CheckoutIdempotencyService::scopeToProvider()` uses the Mollie attempt ledger,
not a provider id, to keep an online claim out of the non-immediate scope. No
code path can create a Stripe PaymentIntent any more. The owner confirmed that the Stripe flow was never used
and that no Stripe payment is open, so no drain of pending Stripe payments was
required and no money path depends on the removed code.

Measured on the production stack on 2026-11-17, **before V054 dropped the columns**
(read-only, via SSH on the host):

```sh
docker exec portal_db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mariadb -uroot portal_db \
  -N -e "SELECT CONCAT(\"orders=\", COUNT(*)) FROM orders; \
         SELECT CONCAT(\"users=\", COUNT(*)) FROM users; \
         SELECT CONCAT(\"mollie_payment_attempts=\", COUNT(*)) FROM mollie_payment_attempts; \
         SELECT CONCAT(\"orders.stripe_payment_intent_id=\", COUNT(*)) FROM orders WHERE CHAR_LENGTH(COALESCE(stripe_payment_intent_id, \"\")) > 0; \
         SELECT CONCAT(\"orders.stripe_fee_cents=\", COUNT(*)) FROM orders WHERE COALESCE(stripe_fee_cents, 0) <> 0; \
         SELECT CONCAT(\"users.stripe_customer_id=\", COUNT(*)) FROM users WHERE CHAR_LENGTH(COALESCE(stripe_customer_id, \"\")) > 0; \
         SELECT CONCAT(\"payout_pools.stripe_fee_cents=\", COUNT(*)) FROM payout_pools WHERE COALESCE(stripe_fee_cents, 0) <> 0;"'
```

Result: `orders=0`, `users=1`, `mollie_payment_attempts=0`, and all four
Stripe-column counts `0` (`COUNT(*)` returns `0` even on an empty table). No
production row carries a Stripe customer id, PaymentIntent id or Stripe fee,
which is why V054 dropped the four columns (AD-2). This answers the data half
of issue #2: there is nothing to disclose as historical Stripe personal data.
The remaining question there — whether the new Mollie-only privacy text is
sufficient — is a legal confirmation, not a code finding; it stays with #2.

The command above is the **pre-drop** evidence and cannot be re-run once the
drop migration is deployed. Verify the post-drop state instead — the frontier
migration recorded in AD-2 shows `Ran`, and no matching columns remain. The
`portal_db`/`mariadb` command below is historical MariaDB-era evidence: the
`db` service is no longer in the repository stack, so run the equivalent check
against `portal_db_pg`/`psql` (D-64). The measured pre-drop counts above remain
valid as history:

```sh
docker exec portal_backend sh -c 'php artisan migrate:status | grep -i pending'
docker exec portal_db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mariadb -uroot portal_db \
  -N -e "SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS \
         WHERE TABLE_SCHEMA = \"portal_db\" \
           AND COLUMN_NAME IN (\"stripe_customer_id\", \"stripe_payment_intent_id\", \"stripe_fee_cents\");"'
```

The expected output is empty from both commands. The production migration
**frontier** is recorded only in AD-2; the V054 references above are
schema-decision anchors, not a frontier copy.

Before live activation, the owner must confirm Mollie account activation and
the supported payment methods for the Austrian business, verify current
transaction fees and any optional charges, configure separate test/live
credentials, set the fee-approved method list in `MOLLIE_PAYMENT_METHODS`, and
perform an authorized Mollie test-mode smoke. The Mollie Dashboard must not be
used to enable a method that the repository allowlist does not contain; BNPL
ids are rejected even if the Dashboard offers them. The removed Stripe side
needs no drain step: its four columns were measured empty and dropped in V054
(AD-2), so nothing remains to drain or to keep.
The deploy/restart and live cutover require separate authorization. Missing
Mollie configuration disables Mollie payment creation; no fallback to another
provider or client-side payment is allowed.

The webhook URL is mandatory in every environment and must be an HTTPS URL; it is checked for presence and scheme when the payment is created, and its reachability is proven only by Mollie at that point: a missing, blank, malformed or plain-HTTP value disables payment creation (`503`, no order, no invoice number, no attempt) instead of degrading to no webhook. Do not IP-allowlist Mollie webhooks. The API key is server-only and test/live keys are selected explicitly; never log a key, request/response body, email, or payment payload. The customer redirect uses `BrandRegistry::frontendUrl()` for the order's persisted brand and an owner-scoped status lookup. It is validated as HTTPS (HTTP is allowed only in local/testing), and the returned Mollie checkout URL is accepted only from the HTTPS Mollie checkout host. The flow is a top-level navigation, not an embedded frame, so it requires no new CSP script, frame, or connect origin; the provider origins the previous integration needed (Stripe) were already removed once the frontend stopped loading Stripe.js (#60, [`../security/content-security-policy.md`](../security/content-security-policy.md)).

The refusal is early on purpose: Mollie validates `MOLLIE_WEBHOOK_URL` when the payment is created and answers HTTP 422 for a URL it cannot reach, so a missing or plain-HTTP value would otherwise surface late and as an unexplained provider error. There is no `APP_URL` fallback; the checkout refuses before an order, an invoice snapshot and an attempt exist, and logs `credentials_missing`, `methods_missing`, `webhook_url_missing` or `webhook_url_invalid`. Only presence and scheme are checked here — an HTTPS-shaped but stale URL (`https://<old-tunnel>/…`) passes this refusal, and then Mollie answers 422, an attempt row is written and the caller gets `503` anyway; that case is an operator defect, not a silent success. The same rule applies locally: a local stack needs a public HTTPS tunnel for the webhook, and without one the provider-dependent E2E specs skip by name.

The refusal applies to creation only. A resume of an already-created payment hands out its persisted hosted link, and a paid order replays its paid response, both without any webhook or method configuration — `mollie:reconcile-payments` settles such an order the same way, and a configuration defect in the creation path must never strand money that was already collected. Those paths need the server credential alone.

Credential rotation qualifies the resume (#471): the persisted hosted link is handed out only when the attempt's stored mode and credential fingerprint still match the currently configured key. On a mismatch — a rotated, replaced or missing key — the link is not returned (the owner payment-status poll likewise omits it, without marking the attempt ambiguous); the attempt is marked ambiguous with the same support response as an unresolved create, the order stays `pending_payment`, and no replacement payment is created. A webhook fetch that answers 404 under the new key keeps its existing `unknown_payment` handling; once the attempt is ambiguous, that outcome changes nothing further.

## Self-test

`POST /api/management/settings/mollie-check` is the super-admin diagnostic for the Mollie wiring. It answers the operator's question — *can this installation take a payment right now, and in which mode?* — without shell access. The route sits in the `super_admin` middleware group (`auth:api` → `management` → `super_admin`, so `401`/`403` for anyone else), takes no request body, and always answers `200` with `{"checks": [...]}`: one provider or configuration failure is a finding, never an exception and never a `500`. Each finding is `{"key", "status", "message"}` with a German message and a status of `ok` (checked and correct), `warn` (notable, not blocking), or `fail` (broken or inconsistent).

The five findings, in their fixed order:

| `key` | What it tells the operator |
|-------|----------------------------|
| `key_mode` | Whether `MOLLIE_KEY` is set and which mode its prefix carries (`test`/`live`, via `MolliePaymentService::mode()`). Pure configuration, no network; the key value is never printed. A missing or unrecognizable key is a finding, not a `500`. |
| `webhook_url` | Whether `MOLLIE_WEBHOOK_URL` is set, HTTPS and shaped like a URL with a host. Mandatory in every environment: a missing or plain-HTTP value disables payment creation with `503`. The configured URL and the accepted/rejected verdict are both reported — a URL is not a secret. |
| `methods` | The resolved allowlist from `MOLLIE_PAYMENT_METHODS` (or the deprecated single-value fallback): non-empty, every id well-formed, and no `FORBIDDEN_PAYMENT_METHODS` entry. A forbidden (Klarna/in3/Billie/Riverty/…) or malformed id fails the whole list closed and arms the same `503`; the message names the offending id. |
| `account` | Exactly one authenticated provider call through `MolliePaymentService::account()` (the current profile, `GET /v2/profiles/me` through the SDK). Reports the profile id, its mode, and its status: verified is `ok`, unverified or unknown is `warn`, `blocked` is `fail`. The profile mode is informational only — Mollie reports `live` for the profile even when the key is a test key (measured 2026-11-16), so the status decides. A provider rejection is a `fail` with the mapped reason (`request_failed`, `provider_error`, …) and no raw provider text; a missing key fails here too, without calling Mollie. |
| `readiness` | The same boolean the checkout gate uses, `MolliePaymentService::canCreatePayment()` — credential, usable HTTPS webhook URL and at least one allowed method. `ok` means a payment can be created right now; `fail` names the blocking reason from `configurationIssue()`. |

No secret appears in a message: the key is never printed (only its mode), and every assembled sentence passes through a `test_…`/`live_…` redaction. The profile id (`pfl_…`) is deliberately reportable, so an operator can see *which* profile is wired. The diagnostic is read-only: it creates no payment, order, attempt, or invoice.

The branches are pinned in `backend/tests/Feature/MolliePaymentCheckControllerTest.php` with the SDK faked at the `MolliePaymentService` seam (`Tests\Support\FakesMollie`, `MockMollieClient`), so every status — missing key, plain-HTTP webhook, forbidden method, provider `401`, unverified profile, healthy configuration — is deterministic and offline. The browser-side `frontend/tests/e2e/admin/settings/mollie-check.spec.ts` only asserts what the environment guarantees (the card for a super-admin, its absence for a normal admin, click-only execution, five ordered findings with a valid status vocabulary and a non-empty message, and the key absent from the page); provider- and webhook-dependent statuses are deliberately not asserted there, because the E2E stack carries a test key but no `MOLLIE_WEBHOOK_URL`.

## Verification boundary

Provider fakes prove the installed SDK request/response contract without real credentials. Backend concurrency is separately exercised on PostgreSQL, the production engine (D-64); the earlier MariaDB-based measurement is historical evidence from before the cutover. SQLite's in-memory transaction behavior is not evidence of row-lock concurrency. Tests must cover all provider states, exact snapshot identity, unknown/forged/reordered events, create ambiguity and idempotency expiry, retry limits, historical order replay, and at-most-once fulfillment.

The browser side is covered in two layers. `frontend/src/ui/__tests__/CheckoutReturnView.test.tsx` drives every return state (paid, failed, ambiguous, unconfirmed, error, missing reference) against a mocked status endpoint, and `ClientCartView.test.tsx` asserts the hosted redirect, the refusal of a foreign checkout host, and that the cart and checkout identity survive a return without payment. `frontend/tests/e2e/client/checkout-return.spec.ts` then exercises the return route against the real backend without any API mock: a missing reference, an unknown order, and another customer's order must all end in an unreadable state, never in `paid`. No card data and no provider credential are involved.

Journeys that must actually create and complete a Mollie payment cannot run on a stack without a Mollie test account and a reachable webhook: the server refuses to create a payment and answers `503`. They carry `test.skip(!mollieCheckoutConfigured(), …)` from `frontend/tests/e2e/helpers/MollieE2E.ts`, which reads the same `MOLLIE_KEY`, `MOLLIE_PAYMENT_METHODS` (or the deprecated `MOLLIE_PAYMENT_METHOD`) and HTTPS `MOLLIE_WEBHOOK_URL` the E2E backend uses, so configuring a test account and a tunnel re-enables them without a code change. Those specs are `client/turnstile-checkout.spec.ts`, `client/card-testing-quota-denied.spec.ts` and `client/quote-checkout.spec.ts`; each asserts the redirect to the hosted checkout as its terminal step. The provider-neutral sibling is `client/card-testing-idempotency.spec.ts`: it stubs the hosted page and asserts the portal's own identity contract — a replayed key resumes the same attempt, a changed fingerprint answers `409` — so it needs no provider account. Completing a payment inside the hosted page is not automated: the invoice, mail and access grant of a paid order are proven by the backend fakes and the return-view tests, not by a browser.

One manual round trip against the real provider did complete a payment (#55, 2026-11-16, test mode, `creditcard` with the card iframe filled by Playwright, temporary public HTTPS tunnel for the webhook). What it measured, and what it disproved:

- **The webhook arrives as `application/x-www-form-urlencoded`.** `ProtectApiMutations` accepted JSON and the listed multipart paths only, so the first paid payment's webhook was answered with `415` — Mollie called twice within seconds and gave up, and the order settled only because the buyer's return page re-read the payment with the API. The path is now a trusted ingress that additionally accepts a form body (`MutationContentTypeBoundaryTest`, and every `MollieWebhookTest` case sends the real shape).
- **The webhook alone settles the order.** With `**/checkout/return*` aborted in the browser, the payment still turned `paid`, the invoice snapshot was written and the invoice mail was sent. The settlement is therefore not a property of the buyer coming back.
- **Duplicate delivery is idempotent.** Three repeated webhook POSTs for the same paid payment answered `200` and left exactly one invoice snapshot, one mail and `paid`.
- **`mollie:reconcile-payments` converges without acting.** It inspected 12 open attempts, settled none and marked none ambiguous.
- **Cancel is refused while the provider says it cannot cancel.** An open `creditcard` and an open `paybybank` payment both report `isCancelable=false` at Mollie; the admin cancel transition answers `502` with a named reason and leaves the order at `pending_payment`. The happy path (provider allows the cancel) stays covered by the faked-SDK PHPUnit tests.


## Owner Decisions

### D-26: Mollie self-test coverage

`POST /api/management/settings/mollie-check` always returns the five strict checks `key_mode`, `webhook_url`, `methods`, `account` and `readiness`; E2E asserts only the environment-independent contract and provider-dependent statuses are tested in PHPUnit against the faked SDK seam. See [Mollie payments](30-mollie-payments.md).

### D-63: Mollie collects the payment; the portal issues the invoice and offers only non-BNPL methods

Mollie is a payment collector only: the portal writes the `invoice_snapshots` row before the provider call, renders the invoice itself, enqueues the invoice mail only after a verified `paid` and sends no order lines; the BNPL/instalment families are rejected at configuration time, the allowed methods are an explicit portal-side allowlist where only methods demonstrably cheaper than credit card are admitted and a payment that cannot issue order lines is never offered, `MOLLIE_WEBHOOK_URL` must be set, HTTPS and reachable in every environment (otherwise `503`, no attempt, no fallback), and there is one online payment option with no provider selector. See [Mollie payments](30-mollie-payments.md).
