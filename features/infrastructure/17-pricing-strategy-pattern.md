# Pricing Strategy Pattern — Current Architecture

> **Status:** Current SOLL (reviewed 2026-09-24). The former SRP portal and
> `Brand::SRP` were removed; the volume strategy is now a generic pricing mode.
> The historical origin is retained in
> [`16-srp-volume-pricing.md`](16-srp-volume-pricing.md). The canonical preset
> details are in [`27-volume-licensing-presets.md`](27-volume-licensing-presets.md).

## 1. Scope and current terms

The application has two pricing strategies:

- **Scope licensing** — item-by-item B2B pricing through
  `LicenseUseCase` and `LicenseModifier` records.
- **Volume licensing** — quantity-based pricing using a configurable
  `VolumePreset`.

The runtime brand is currently `rp` only. Names such as `srp_*` in settings,
request payloads, comments, or older documents are compatibility/history labels;
they do not describe a second live brand or a second current pricing model.

The brand-level default is the `pricing_strategy` setting, optionally overridden
per brand by the `brand_config.pricing_strategy` overlay (see §3.1). A gallery can
override that mode with `galleries.licensing_mode`, and a volume gallery can
select a concrete `galleries.volume_preset_id` (or `null` for the brand default).
These columns and the preset tables are part of V025/V029 and are live contracts,
not a planned F2 design.

## 2. Strategy contract

`App\Contracts\PricingStrategy` currently exposes:

```php
public function calculateCart(array $items, User $user, ?string $couponCode = null): array;
public function supportsCoupons(): bool;
```

`PricingService::calculateItemPriceCents()` remains a compatibility wrapper
that delegates to the injected strategy for a single item. Checkout itself uses
`calculateCart()` so it can calculate a complete server-authoritative cart.

### 2.1 `ScopeLicensingStrategy`

- Looks up the selected use case and modifiers for each non-quote item.
- Applies the user's flat-rate/tier and modifier surcharges.
- Preserves the `guardBrand()` defense against cross-brand catalog injection.
- Quote items are zero-priced.
- `supportsCoupons()` is `false`; scope pricing does not apply a coupon.

### 2.2 `VolumeLicensingStrategy`

- Receives a `VolumePreset` with any number of ordered tiers
  (`min_quantity`, `price_cents`).
- Counts non-quote items, selects the highest qualifying tier, and charges the
  base-tier amount less an itemized retroactive tier discount.
- Quote items are zero-priced and do not count toward the tier.
- Coupon calculations for `max_items` and `photo_package` use a separate
  effective-price item representation based on the qualifying tier. The
  invoice item lines remain at the base price and show the volume discount as
  separate `tier_breakdown` lines.
- The implementation also handles non-monotonic/duplicate tier data without
  allowing a volume step to increase the total; the invoice breakdown remains
  consistent with `totalCents`.
- `supportsCoupons()` is `true`; `CouponService` is applied after volume
  pricing.
- Volume-priced items are persisted with the supported `original` entitlement
  tier. `volume` is a pricing-mode label, not a downloadable resolution tier.

## 3. Resolution and mixed carts

### 3.1 Brand default

The brand default is resolved by a single choke point,
`App\Services\PricingStrategyResolver` (`app/Services/PricingStrategyResolver.php`).
It is the only place that queries the settings table for the `pricing_strategy`
key; every consumer reads through it, so the public endpoint, the gallery mode
and the runtime strategy binding can never disagree.

For a given brand the effective mode is resolved in this order:

1. **Brand overlay** — `brand_config.pricing_strategy`, the per-brand DB
   override written through the brand-settings admin UI (F3 pattern, see
   [`22-brand-settings-overlay.md`](22-brand-settings-overlay.md)). It is the
   strongest source: a super-admin set it deliberately for that brand.
2. **Settings row** — the brand-scoped `pricing_strategy` setting row.
3. **`rp` row as brand fallback** — the same row of the canonical B2B brand, for
   every brand that is not `rp` itself (mirrors `SettingResolver::get()`).
4. **Default** — `scope_licensing`.

A stored value that is not `scope_licensing` or `volume_licensing` is ignored and
the resolution falls through to the next source — an unknown value must never
leak into the mode, because every consumer treats the mode as a closed set.

`AppServiceProvider::register()` binds the default `PricingStrategy` from
`PricingStrategyResolver::resolve()`; the value `volume_licensing` selects the
volume strategy. The config feature flag is descriptive only; the database
setting (and its brand overlay) controls the runtime resolution.

### 3.2 Gallery overrides

`Gallery::effective_licensing_mode` is resolved in this order:

1. `galleries.licensing_mode`, when set (`scope_licensing` or `volume_licensing`).
2. The brand default of the **gallery's own brand**, resolved by
   `PricingStrategyResolver` (§3.1). The gallery's brand wins over the active
   request brand, so the mode is correct even when the gallery is rendered
   while another brand is the active context; a legacy gallery with a null
   `brand` falls back to the active brand.
3. `scope_licensing` when nothing is configured.

For volume mode, `VolumePresetService::resolveForGallery()` chooses the
gallery's `volume_preset_id` when valid, otherwise the brand default preset.

### 3.2.1 Public pricing endpoint vs. full price parameters

Four endpoints serve this resolution, split by what they may disclose
(owner decisions D-27/D-28/D-32/D-62):

- **`GET /api/settings/license-pricing` — public, deliberately minimized.** It
  returns exactly `pricing_strategy` and `volume_pricing`
  (`{preset_id, preset_name, tiers[]}`) for a supplied `gallery_id`. This is
  what the buy flow (photo page, cart, gallery view) reads. The effective mode
  is public by construction — `Gallery::effective_licensing_mode` is already
  resolved in the gallery tree the buy flow renders — and the tier table is the
  price *schedule* the client must display.
- **`GET /api/settings/license-terms` — `auth:api` + `super_admin`.** It carries
  every internal price parameter (`price_*`, `calc_*`, `srp_*`, `mult_*`,
  `base_price`, licence texts). Only the management UI (settings form, shooting
  calculator) reads it, and both callers are already super-admin gated.
- **`GET /api/settings/license-catalog` — public by design, throttled**
  (`throttle:api`, owner decision D-32). It is the *published customer price
  list*, not an internal parameter look-up: it projects `license_use_cases`
  (`name`, `description`, `base_price`, `flatrate_tier`, `is_commercial`) and
  `license_modifiers` (`name`, `description`, `percent_surcharge`,
  `is_included_in_flatrate`) through `LicenseUseCaseResource` /
  `LicenseModifierResource`. Those two resources carry no internal parameter.
  Two consumers read it through `useLicenseCatalog()`: the client license
  selector (`frontend/src/ui/client/components/LicenseSelectorCard.tsx` —
  `catalog.use_cases`, `uc.flatrate_tier`, `m.percent_surcharge`) and the
  management editor
  (`frontend/src/ui/management/components/LicenseCatalogSettings.tsx`, reachable
  via `PricingSettingsTabs.tsx`, which also renders `is_commercial` and
  `sort_order`). Both read the same public payload, so the management path
  discloses nothing extra. This is the same class as the
  deliberately public `volume_pricing` from D-28 — the customer must see the
  price they are asked to pay — in contrast to D-27, where the *calculation*
  parameters live.
- **`GET /api/settings/calculator-terms` — public by design, throttled**
  (`throttle:api`, owner decision D-62). It returns exactly the nine inputs of
  the package calculator: `calc_base_price`, `calc_hourly_rate`,
  `calc_images_per_hour`, `calc_outdoor_images_per_hour`,
  `calc_flatrate_multiplier`, `srp_base_price`, `srp_setup_fee`,
  `srp_privacy_fee`, `srp_extra_image_fee`. Money leaves the endpoint as JSON
  integer cents (the `srp_*` names map to the unprefixed settings keys, as in
  `license-terms`); counts and the multiplier keep the stored string typing.
  It carries no licence texts and none of the internal `price_*`/`mult_*`/
  `term_*` keys under their own names. The four `srp_*` values are the public
  projection of the unprefixed package-price rows (`base_price`, `setup_fee`,
  `privacy_fee`, `extra_image_fee`) — the customer-facing package prices, not
  the licence-calculation internals, which stay behind the super-admin gate.
  The consumer is the build of the static website, which derives the published
  package prices from these inputs; the response carries a short
  `Cache-Control: public, max-age=60`.

The two *pricing* endpoints (`license-pricing`, `license-terms`) resolve the
gallery through the same shared `SettingsController::resolveLicensePricingContext()`
and project the preset through `SettingsController::volumePricingPayload()`, so a
gallery cannot resolve to a different mode or preset depending on which of them is
called. `license-catalog` and `calculator-terms` do not resolve a gallery at all.

### 3.3 Checkout grouping

`CheckoutService` does not force every cart item through the brand-level binding.
It groups items by `(effective licensing mode, volume preset)` and calculates
each group with the matching strategy. This permits a mixed cart containing
scope and volume galleries, including different volume presets. The resulting
line items, tier breakdowns, and totals are merged before the order is created.

A signed quote token bypasses the normal strategy calculation after its
signature, expiry, and positive server-authoritative amount have been verified.

## 4. Coupons and pricing modes

The 2026-08-04 decision decoupled coupon **UI and management availability**
from the brand's pricing mode: the navigation and coupon forms are not hidden
because a gallery uses volume or scope pricing. That does not mean both
strategies currently calculate the same discount:

- `VolumeLicensingStrategy::supportsCoupons()` is `true`; fixed, percentage,
  and `photo_package` coupons are applied after volume pricing.
- `ScopeLicensingStrategy::supportsCoupons()` is `false`; checkout does not
  resolve or increment a coupon for a scope-only group. A coupon must not be
  silently consumed without a discount.
- Mixed carts apply the coupon only to the combined volume subtotal. Checkout
  validates the scoped coupon against all non-quote volume items and applies
  it once at order level; scope-only groups remain outside the discount. A
  checkout that requests a coupon for a volume group revalidates it and fails
  closed if it is invalid.
- A valid discount that reduces a positive cart to exactly zero follows the
  settled-free order path; it is not sent through PaymentIntent creation.

The current coupon data model and API details are maintained in
[`../ecommerce/08-srp-coupon-system.md`](../ecommerce/08-srp-coupon-system.md).
The old document's SRP host/brand assumptions are historical; the live
contract is brand-scoped coupon management on the configured `rp` brand.

## 5. Presets and legacy settings

`VolumePresetService` creates one default preset per brand and seeds it from
legacy `srp_price_per_image_tier*`/`srp_tier_threshold*` values when present.
The legacy rows are left in place for compatibility and are not the preferred
configuration path. New writes use the V029 `volume_presets` and
`volume_preset_tiers` tables, with gallery assignment through
`galleries.volume_preset_id`.

The per-brand pricing strategy is editable in the admin UI: the "Preisstrategie"
select of the brand-settings card (super-admin only) writes the brand overlay
`brand_config.pricing_strategy` through
`PUT /api/management/brand-settings/{brand}`. The select carries the **overlay**
value, not the effective mode — an admin who never touches it creates no
overlay, and the settings row stays authoritative. The effective mode and its
source are shown as a read-only hint. Full contract:
[`22-brand-settings-overlay.md`](22-brand-settings-overlay.md).

## 6. Decision history

1. **2026-07-01:** The strategy pattern was introduced with scope licensing and
   the then-SRP volume model.
2. **2026-07-14 (historical implementation step; its commit reference is not
   present in this checkout):** The SRP portal and `Brand::SRP` were removed. The
   volume implementation remained as a generic mode; the brand setting became
   the runtime selector.
3. **2026-07-14:** Gallery-level licensing mode and volume-preset assignment were
   implemented. The old “planned F2” description in earlier revisions is
   historical, not current.
4. **2026-08-04 (`2394999`):** Coupon UI/management was decoupled from pricing
   mode. The backend strategy capability remains explicit as described in §4.
5. **2026-08-13:** V029 introduced configurable, arbitrary-tier volume presets;
   see [`27-volume-licensing-presets.md`](27-volume-licensing-presets.md).
6. **2026-10-21:** The brand pricing strategy became editable per brand. The
   brand-settings overlay (`brand_config.pricing_strategy`) is the strongest
   source of the brand default, and `PricingStrategyResolver` is the single
   resolution point (§3.1).

## 7. Related documents

- [`16-srp-volume-pricing.md`](16-srp-volume-pricing.md) — historical SRP
  origin and migration context.
- [`27-volume-licensing-presets.md`](27-volume-licensing-presets.md) — current
  preset data model, API, and frontend contract.
- [`21-brand-config-driven.md`](21-brand-config-driven.md) — current single-brand
  configuration and the boundary between config and DB settings.
- [`../ecommerce/09-stripe-checkout-flow.md`](../ecommerce/09-stripe-checkout-flow.md)
  — checkout/order state machine (the document's provider section is retired;
  online payments run through [Mollie](30-mollie-payments.md)).

## Owner Decisions

### D-27: Full license terms access

`GET /api/settings/license-terms` requires `auth:api`, `throttle:api`, then `super_admin`, in that order (anonymous `401`, authenticated non-super-admin `403`). See [pricing strategy](17-pricing-strategy-pattern.md) and [volume licensing presets](27-volume-licensing-presets.md).

### D-28: Public license pricing projection

`GET /api/settings/license-pricing` stays public and returns only `pricing_strategy` and `volume_pricing` from the same context resolution and volume-pricing projection as the privileged endpoint. See [pricing strategy](17-pricing-strategy-pattern.md).

### D-30: Management access to full pricing terms

Gate every UI consumer of the full license-terms payload to super-admin users.

### D-31: Website license-terms import (superseded by D-62)

Superseded on 2026-11-01 by D-62: the website no longer imports the full terms and never holds portal credentials — it reads the nine package-calculator inputs from the public `calculator-terms` endpoint, while the full parameter set stays super-admin only (D-27).

### D-32: Public license catalog

`GET /api/settings/license-catalog` stays public with `throttle:api` and projects customer-facing catalog prices only, never internal calculation parameters. See [pricing strategy](17-pricing-strategy-pattern.md).

### D-62: Public calculator terms endpoint

`GET /api/settings/calculator-terms` stays public with `throttle:api` and serves exactly the nine package-calculator inputs under their public `calc_*`/`srp_*` wire names — deliberately public because the derived prices are published — while the full payload and its unprefixed internal keys remain `super_admin` only (D-27). See [pricing strategy](17-pricing-strategy-pattern.md).

### D-47: The brand overlay wins over the settings row for the pricing strategy

The per-brand pricing strategy is written through the brand-settings overlay (`brand_config.pricing_strategy`) and resolved in exactly one place (brand overlay → the brand's own settings row → the canonical `rp` row → `scope_licensing`), where `pricing_strategy` deliberately has no config default, unknown values are ignored, every direct read goes through the resolver, and the editor shows the mode in force with its source but carries the overlay value, never the effective one; the gallery's own `licensing_mode` still wins. See [pricing strategy](17-pricing-strategy-pattern.md) and [brand settings overlay](22-brand-settings-overlay.md).

## FTP import
