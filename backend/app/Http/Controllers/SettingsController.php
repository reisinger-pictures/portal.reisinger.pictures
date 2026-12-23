<?php

namespace App\Http\Controllers;

use App\Http\Requests\StoreBrandSettingsRequest;
use App\Jobs\InvalidateWatermarkCacheJob;
use App\Models\Gallery;
use App\Models\VolumePreset;
use App\Services\BrandSettingsService;
use App\Services\PricingStrategyResolver;
use App\Services\SettingResolver;
use App\Services\VolumePresetService;
use App\Support\BrandRegistry;
use App\Support\LicenseTermRules;
use App\Values\BrandConfig;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\Finder\Finder;

class SettingsController extends Controller
{
    /**
     * Legacy `srp_*` request spelling => the settings key it writes.
     *
     * Pure backwards compatibility with the pre-rename frontend payload, not a
     * second API (spec §3.2/§6): both spellings write the same key and are held
     * to the same rule. The read endpoint keeps serving both names.
     */
    private const LEGACY_REQUEST_SPELLINGS = [
        'srp_base_price' => 'base_price',
        'srp_setup_fee' => 'setup_fee',
        'srp_privacy_fee' => 'privacy_fee',
        'srp_extra_image_fee' => 'extra_image_fee',
    ];

    /**
     * Settings keys the endpoint writes that are *not* request names: the only
     * way a client can write them is the legacy `srp_*` spelling, so they must
     * not become an additional spelling of the API. `base_price` is
     * deliberately absent — it is a request name in its own right *and* the
     * target of `srp_base_price`.
     */
    private const LEGACY_ONLY_KEYS = [
        'setup_fee',
        'privacy_fee',
        'extra_image_fee',
    ];

    public function getSystemInfo()
    {
        // Build time = newest modification time of ANY PHP file in the backend
        // (the deployed source). Runtime-generated directories (vendor, storage,
        // node_modules, bootstrap/cache) are excluded so log writes, cache
        // flushes or composer installs never masquerade as a code deploy.
        // Cached forever for performance, but the cache is cleared on every
        // container start (php artisan cache:clear in the backend command block
        // of deploy/compose.yaml) — a deploy + restart therefore always shows the
        // fresh timestamp. Without that reset the value froze at the first
        // request and survived rclone syncs (2026-08-17 regression).
        $timestamp = Cache::rememberForever('laravel_build_time', function () {
            $finder = Finder::create()
                ->files()
                ->in(base_path())
                ->name('*.php')
                ->exclude(['vendor', 'storage', 'node_modules', 'bootstrap/cache', 'out']);
            $maxTime = 0;
            foreach ($finder as $file) {
                $time = $file->getMTime();
                if ($time > $maxTime) {
                    $maxTime = $time;
                }
            }

            return $maxTime ?: time();
        });

        $latestMigration = DB::table('migrations')->orderBy('id', 'desc')->value('migration');
        $dbVersion = DB::table('migrations')->count();
        if ($latestMigration && preg_match('/V(\d+)__/', $latestMigration, $matches)) {
            $dbVersion = (int) $matches[1];
        }

        return response()->json([
            'laravel_build_time' => date('c', $timestamp),
            'php_version' => phpversion(),
            'laravel_version' => app()->version(),
            'db_version' => $dbVersion,
        ]);
    }

    public function getWatermarkSvg()
    {
        $pfx = BrandRegistry::prefix();
        $path = Storage::disk('photos')->path('_watermarks/'.$pfx.'watermark.svg');
        if (! file_exists($path)) {
            $path = Storage::disk('photos')->path('_watermarks/watermark.svg');
        }
        if (! file_exists($path)) {
            abort(404);
        }

        // The SVG is user-uploaded; serve it with a restrictive CSP + nosniff so
        // a malicious SVG can never execute script when opened directly.
        return response()->file($path, [
            'Content-Type' => 'image/svg+xml',
            'Cache-Control' => 'no-cache, no-store, must-revalidate',
            'Content-Security-Policy' => "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    public function getWatermark(SettingResolver $resolver)
    {
        $pfx = BrandRegistry::prefix();
        $disk = Storage::disk('photos');

        return response()->json([
            'has_svg' => $disk->exists('_watermarks/'.$pfx.'watermark.svg'),
            'opacity' => (float) $resolver->get('watermark_opacity', 0.15),
        ]);
    }

    public function updateWatermark(Request $request, SettingResolver $resolver)
    {
        // The buckets are stored under fixed `.png` names and decoded as PNG
        // on delivery, so they are held to PNG + a ceiling: the largest bucket
        // is a 2000px canvas render, and 10 MiB matches the portal-wide upload
        // ceiling while staying inside the 20 MiB raster-inspect budget.
        $request->validate([
            'opacity' => 'nullable|numeric|min:0.05|max:1.0',
            'svg' => 'nullable|file|mimes:svg|max:512',
            'bucket_500' => 'nullable|file|mimes:png|max:10240',
            'bucket_1000' => 'nullable|file|mimes:png|max:10240',
            'bucket_2000' => 'nullable|file|mimes:png|max:10240',
            'bucket_500_sel' => 'nullable|file|mimes:png|max:10240',
            'bucket_1000_sel' => 'nullable|file|mimes:png|max:10240',
            'bucket_2000_sel' => 'nullable|file|mimes:png|max:10240',
        ], [
            'bucket_500.mimes' => 'Bitte laden Sie eine PNG-Datei hoch.',
            'bucket_500.max' => 'Die Datei darf maximal 10 MB groß sein.',
            'bucket_1000.mimes' => 'Bitte laden Sie eine PNG-Datei hoch.',
            'bucket_1000.max' => 'Die Datei darf maximal 10 MB groß sein.',
            'bucket_2000.mimes' => 'Bitte laden Sie eine PNG-Datei hoch.',
            'bucket_2000.max' => 'Die Datei darf maximal 10 MB groß sein.',
            'bucket_500_sel.mimes' => 'Bitte laden Sie eine PNG-Datei hoch.',
            'bucket_500_sel.max' => 'Die Datei darf maximal 10 MB groß sein.',
            'bucket_1000_sel.mimes' => 'Bitte laden Sie eine PNG-Datei hoch.',
            'bucket_1000_sel.max' => 'Die Datei darf maximal 10 MB groß sein.',
            'bucket_2000_sel.mimes' => 'Bitte laden Sie eine PNG-Datei hoch.',
            'bucket_2000_sel.max' => 'Die Datei darf maximal 10 MB groß sein.',
        ]);

        if ($request->has('opacity')) {
            $resolver->set('watermark_opacity', $request->opacity);
        }

        $disk = Storage::disk('photos');
        $dir = '_watermarks';
        if (! $disk->exists($dir)) {
            $disk->makeDirectory($dir);
        }

        $pfx = BrandRegistry::prefix();
        if ($request->hasFile('svg')) {
            $disk->putFileAs($dir, $request->file('svg'), $pfx.'watermark.svg');
        }
        if ($request->hasFile('bucket_500')) {
            $disk->putFileAs($dir, $request->file('bucket_500'), $pfx.'master_500.png');
        }
        if ($request->hasFile('bucket_1000')) {
            $disk->putFileAs($dir, $request->file('bucket_1000'), $pfx.'master_1000.png');
        }
        if ($request->hasFile('bucket_2000')) {
            $disk->putFileAs($dir, $request->file('bucket_2000'), $pfx.'master_2000.png');
        }
        if ($request->hasFile('bucket_500_sel')) {
            $disk->putFileAs($dir, $request->file('bucket_500_sel'), $pfx.'master_selection_500.png');
        }
        if ($request->hasFile('bucket_1000_sel')) {
            $disk->putFileAs($dir, $request->file('bucket_1000_sel'), $pfx.'master_selection_1000.png');
        }
        if ($request->hasFile('bucket_2000_sel')) {
            $disk->putFileAs($dir, $request->file('bucket_2000_sel'), $pfx.'master_selection_2000.png');
        }

        // Cache-Busting: Lösche alle generierten Wasserzeichen-Bilder asynchron
        // im Hintergrund. Der Job prüft beide Löschvorgänge und wird bei einem
        // verbleibenden Verzeichnis erneut versucht; ein terminaler Fehler wird
        // über den Queue-Failure-Handler protokolliert.
        InvalidateWatermarkCacheJob::dispatch();

        return response()->json(['success' => true]);
    }

    /**
     * Public brand configuration for the current brand.
     * Used by the frontend to resolve theme, feature flags, portal name, etc.
     */
    public function getBrandConfig()
    {
        $config = BrandRegistry::configOrDefault();

        // `features.sso_oidc` is the brand switch; the deployment master
        // switch (OIDC_ENABLED) decides whether the SSO button can work at
        // all. Expose the effective value so the frontend never renders a
        // button that the backend would answer with `sso_disabled`.
        $features = $config->features;
        $features['sso_oidc'] = $config->hasFeature('sso_oidc')
            && (bool) config('services.oidc.enabled', false);

        return response()->json([
            'id' => $config->id,
            'name' => $config->name,
            'theme' => $config->theme,
            'portal_name' => $config->portalName,
            'impressum_url' => $config->impressumUrl,
            // Öffentlicher Kontaktweg für Impressum und Widerruf (RT-04):
            // die Absenderadresse der Marke ist bereits öffentlich
            // (Impressum-Pflichtangabe) und wird hier nur lesbar gemacht.
            'from_address' => $config->fromAddress,
            'logo_path' => $config->logoPath,
            'features' => (object) $features,
            'primary_color' => $config->primaryColor,
            'secondary_color' => $config->secondaryColor,
        ]);
    }

    /**
     * Nur Super-Admin; enthält ALLE Preisparameter (calc_*, srp_*, mult_*,
     * price_*, base_price) — NICHT öffentlich.
     *
     * The anonymous buy flow reads the deliberately minimized
     * {@see getLicensePricing()}; this endpoint keeps the complete contract for
     * the management UI (settings form, shooting calculator) whose caller is
     * already gated to `super_admin`.
     */
    public function getLicenseTerms(Request $request, SettingResolver $resolver)
    {
        [$pricingStrategy, $preset] = $this->resolveLicensePricingContext($request);

        return response()->json([
            'editorial' => $resolver->get('term_editorial'),
            'commercial' => $resolver->get('term_commercial'),
            '1_year' => $resolver->get('term_1_year'),
            'unlimited' => $resolver->get('term_unlimited'),
            'territory_national' => $resolver->get('term_territory_national'),
            'territory_international' => $resolver->get('term_territory_international'),
            'mult_commercial' => $resolver->get('mult_commercial'),
            'mult_unlimited' => $resolver->get('mult_unlimited'),
            'mult_international' => $resolver->get('mult_international'),
            'web' => $resolver->get('term_web'),
            'print' => $resolver->get('term_print'),
            'original' => $resolver->get('term_original'),
            // Money leaves this endpoint as a JSON **integer** in cents:
            // the API typing is documented in
            // features/infrastructure/28-settings-key-meaning.md, and every
            // monetary amount is cents (cents rule,
            // AGENTS.md §5). `settings.value` is a `text` column, so these are
            // stored as the text `'8000'` and projected here — per key, via
            // moneyInCents(), never as a blanket cast over the response. The
            // factors, the counts and the licence texts in the same payload
            // keep the stored string, because their typing is exactly what
            // tells a consumer which is which.
            'price_web' => $this->moneyInCents($resolver, 'price_web'),
            'price_print' => $this->moneyInCents($resolver, 'price_print'),
            'price_original' => $this->moneyInCents($resolver, 'price_original'),
            'base_price' => $this->moneyInCents($resolver, 'base_price'),
            'calc_base_price' => $this->moneyInCents($resolver, 'calc_base_price'),
            'calc_hourly_rate' => $this->moneyInCents($resolver, 'calc_hourly_rate'),
            'calc_images_per_hour' => $resolver->get('calc_images_per_hour'),
            'calc_outdoor_images_per_hour' => $resolver->get('calc_outdoor_images_per_hour'),
            'calc_flatrate_multiplier' => $resolver->get('calc_flatrate_multiplier'),
            'srp_base_price' => $this->moneyInCents($resolver, 'base_price'),
            'srp_setup_fee' => $this->moneyInCents($resolver, 'setup_fee'),
            'srp_privacy_fee' => $this->moneyInCents($resolver, 'privacy_fee'),
            'srp_extra_image_fee' => $this->moneyInCents($resolver, 'extra_image_fee'),
            'pricing_strategy' => $pricingStrategy,
            'volume_pricing' => $this->volumePricingPayload($preset),
        ]);
    }

    /**
     * Öffentlich **by design** (D-62): die neun Parameter des Paket-Rechners,
     * damit der Build der statischen Website sie ohne super-admin-Login laden
     * kann.
     *
     * Carries exactly the nine calculator parameters and nothing else — no
     * licence texts and none of the `price_*`/`mult_*`/`base_price` internals
     * that stay behind the super-admin gate of {@see getLicenseTerms()}. The
     * derived prices are already published on the website, so these inputs are
     * public by construction. Money is projected per key through
     * {@see moneyInCents()} and stays `null` when the row is absent; the counts
     * and the multiplier keep the stored string typing.
     *
     * The short public TTL is deliberate: the website builds against this
     * payload, so a cached response may lag a settings change by at most a
     * minute.
     */
    public function getCalculatorTerms(SettingResolver $resolver)
    {
        return response()->json([
            'calc_base_price' => $this->moneyInCents($resolver, 'calc_base_price'),
            'calc_hourly_rate' => $this->moneyInCents($resolver, 'calc_hourly_rate'),
            'calc_images_per_hour' => $resolver->get('calc_images_per_hour'),
            'calc_outdoor_images_per_hour' => $resolver->get('calc_outdoor_images_per_hour'),
            'calc_flatrate_multiplier' => $resolver->get('calc_flatrate_multiplier'),
            // The `srp_*` wire names of the same four money keys the full
            // endpoint serves: the settings rows are unprefixed.
            'srp_base_price' => $this->moneyInCents($resolver, 'base_price'),
            'srp_setup_fee' => $this->moneyInCents($resolver, 'setup_fee'),
            'srp_privacy_fee' => $this->moneyInCents($resolver, 'privacy_fee'),
            'srp_extra_image_fee' => $this->moneyInCents($resolver, 'extra_image_fee'),
        ])->header('Cache-Control', 'public, max-age=60');
    }

    /**
     * Öffentlich; bewusst minimiert auf Lizenz-Modus + Mengenrabatt-Staffel;
     * enthält keine internen Preisparameter.
     *
     * Carries exactly `pricing_strategy` and `volume_pricing`. The effective
     * mode is public by construction (`Gallery::effective_licensing_mode` is
     * already resolved in the gallery tree the buy flow renders), and the tier
     * table is the price *schedule* the client must display, not the internal
     * `price_*`/`calc_*`/`mult_*` parameters behind it.
     */
    public function getLicensePricing(Request $request)
    {
        [$pricingStrategy, $preset] = $this->resolveLicensePricingContext($request);

        return response()->json([
            'pricing_strategy' => $pricingStrategy,
            'volume_pricing' => $this->volumePricingPayload($preset),
        ]);
    }

    /**
     * Resolve the effective pricing strategy plus (in volume mode) the volume
     * preset for the requesting gallery/brand.
     *
     * Shared by {@see getLicensePricing()} and {@see getLicenseTerms()} so the
     * two endpoints can never resolve a gallery to a different mode, brand-guard
     * or preset. The gallery lookup, brand guard and legacy-null fallback below
     * are the semantics both must keep.
     *
     * The brand default itself comes from `PricingStrategyResolver` (brand
     * overlay → settings row → B2B fallback → default), so the endpoint and
     * the runtime strategy binding can never disagree.
     *
     * @return array{0: string, 1: VolumePreset|null}
     */
    private function resolveLicensePricingContext(Request $request): array
    {
        $galleryId = $request->query('gallery_id');

        $pricingStrategy = app(PricingStrategyResolver::class)->resolve();
        $gallery = null;

        if ($galleryId !== null) {
            $gallery = Gallery::find($galleryId);
            if ($gallery !== null) {
                $galleryBrand = BrandRegistry::normalizeId($gallery->brand);
                $parentTreeMatches = $gallery->gallery_group_id === null
                    || BrandRegistry::galleryGroupTreeMatchesCurrent($gallery->galleryGroup()->first());

                // Keep the established legacy-null gallery fallback for the
                // gallery's own brand, but never let a foreign/null parent
                // influence this host's licensing terms or volume preset.
                if (($galleryBrand !== null && ! BrandRegistry::resourceMatchesCurrent($galleryBrand))
                    || ! $parentTreeMatches) {
                    $gallery = null;
                } else {
                    $pricingStrategy = $gallery->effective_licensing_mode;
                }
            }
        }

        $presetService = app(VolumePresetService::class);
        $preset = $pricingStrategy === PricingStrategyResolver::VOLUME_LICENSING
            ? $presetService->resolveForGallery($gallery)
            : null;

        return [$pricingStrategy, $preset];
    }

    /**
     * Project a resolved volume preset into the wire shape of `volume_pricing`.
     *
     * Wire contract: `preset_id` is the `volume_presets.id` primary key and is
     * serialised as a JSON *number*. The frontend treats it as an opaque
     * identifier and only stringifies it for the `mode|preset` group key;
     * stringifying it here would break the numeric contract documented in
     * features/infrastructure/27-volume-licensing-presets.md. `null` when the
     * effective strategy is not `volume_licensing`.
     */
    private function volumePricingPayload(?VolumePreset $preset): ?array
    {
        if ($preset === null) {
            return null;
        }

        return [
            'preset_id' => (int) $preset->id,
            'preset_name' => $preset->name,
            'tiers' => $preset->tiers->map(fn ($tier) => [
                'min_quantity' => (int) $tier->min_quantity,
                'price_cents' => (int) $tier->price_cents,
            ])->values(),
        ];
    }

    /**
     * One money field of the licence-terms response, as a JSON integer.
     *
     * Applied per key, not across the response: a blanket cast would type the
     * dimensionless factors, the image counts and the licence texts as money
     * too, and the typing is the only thing on the wire that says which is
     * which.
     *
     * A missing setting stays `null` rather than becoming `0`. A `0` here is a
     * price — a free base price, a free quote — and silently manufacturing one
     * out of an absent row is a worse failure than a `null` a client has to
     * handle. The write path (`LicenseTermRules::RULES`, `integer|min:500`) is what
     * keeps the column numeric, so no non-numeric value can reach this cast
     * through the application.
     */
    private function moneyInCents(SettingResolver $resolver, string $key): ?int
    {
        $value = $resolver->get($key);

        return $value === null ? null : (int) $value;
    }

    /**
     * R-01: Bankverbindung & Impressum — NUR authentifiziert (ClientOrdersView, Management).
     * Getrennt von den Lizenzbedingungen: Lizenztexte sind public-safe, Billing-/Firmendaten
     * sind sensibel und dürfen anonym nicht exponiert werden.
     */
    public function getBillingDetails(SettingResolver $resolver)
    {
        return response()->json([
            'bank_iban' => $resolver->get('bank_iban', ''),
            'bank_bic' => $resolver->get('bank_bic', ''),
            'bank_holder' => $resolver->get('bank_holder', ''),
            'company_street' => $resolver->get('company_street', ''),
            'company_zip' => $resolver->get('company_zip', ''),
            'company_city' => $resolver->get('company_city', ''),
            'company_country' => $resolver->get('company_country', ''),
            'company_email' => $resolver->get('company_email', 'hello@reisinger.pictures'),
            // Company details used by the EAR view. Same brand-scoped settings
            // store as the Impressum fields above, so there is no second source.
            'steuernummer' => $resolver->get('steuernummer', ''),
            'finanzamt' => $resolver->get('finanzamt', ''),
            'uid' => $resolver->get('uid', ''),
            'rechtsform' => $resolver->get('rechtsform', ''),
            'branchenkennzahl' => $resolver->get('branchenkennzahl', ''),
        ]);
    }

    public function updateLicenseTerms(Request $request, SettingResolver $resolver)
    {
        // R-01 (naming/SRP): nur Lizenzbedingungen + Preisfaktoren. Bank-/Firmendaten gehören
        // in updateBillingDetails() (separater Endpunkt).
        // `srp_*` request keys are kept for frontend backward-compat but mapped to unprefixed,
        // brand-scoped settings keys on write (spec §3.2/§6).
        //
        // The request contract is derived from LicenseTermRules::RULES so that every
        // settings key carries exactly one rule and every spelling that writes
        // it runs through that rule: a key only reachable through a legacy
        // spelling is not a request name of its own, and a legacy spelling
        // inherits the rule of the key it writes. Deriving both from one table
        // is what keeps `base_price` and `srp_base_price` from drifting apart
        // again — and the 422 is still reported under the name the client sent.
        $rules = LicenseTermRules::RULES;
        foreach (self::LEGACY_ONLY_KEYS as $settingsKey) {
            unset($rules[$settingsKey]);
        }
        foreach (self::LEGACY_REQUEST_SPELLINGS as $spelling => $settingsKey) {
            $rules[$spelling] = LicenseTermRules::RULES[$settingsKey];
        }

        $validated = $request->validate($rules);

        // Map legacy `srp_*` request keys to unprefixed brand-scoped settings keys.
        foreach ($validated as $key => $value) {
            if ($value === null) {
                continue;
            }
            $resolver->set(self::LEGACY_REQUEST_SPELLINGS[$key] ?? $key, $value);
        }

        return response()->json(['success' => true]);
    }

    /**
     * R-01: Bankverbindung & Impressum speichern (nur Lizenzbedingungen-unabhängige Felder).
     */
    public function updateBillingDetails(Request $request, SettingResolver $resolver)
    {
        $validated = $request->validate([
            'bank_holder' => 'nullable|string',
            'bank_iban' => 'nullable|string',
            'bank_bic' => 'nullable|string',
            'company_street' => 'nullable|string',
            'company_zip' => 'nullable|string',
            'company_city' => 'nullable|string',
            'company_country' => 'nullable|string',
            'company_email' => 'nullable|string',
            'steuernummer' => 'nullable|string|max:64',
            'finanzamt' => 'nullable|string|max:128',
            'uid' => 'nullable|string|max:64',
            'rechtsform' => 'nullable|string|max:128',
            // EUE-004: die ÖNACE-Kennzahl ist eine Dezimalzahl im gepinnten
            // Bereich 11–990 (domain-rules.json, Branchenkennzahl Minimum/Maximum).
            // `numeric|between` prüft den Zahlenwert; `min`/`max` würden bei
            // einem String die Zeichenlänge meinen und den Bereich nicht
            // absichern. ConvertEmptyStringsToNull lässt ein leeres Feld zu.
            'branchenkennzahl' => 'nullable|numeric|between:11,990',
        ], [
            'branchenkennzahl.numeric' => 'Die Branchenkennzahl muss eine Zahl zwischen 11 und 990 sein.',
            'branchenkennzahl.between' => 'Die Branchenkennzahl muss zwischen 11 und 990 liegen.',
        ]);

        foreach ($validated as $key => $value) {
            if ($value !== null) {
                $resolver->set($key, $value);
            }
        }

        return response()->json(['success' => true]);
    }

    /**
     * F3 (Step 2): read all configurable brand settings for every brand.
     *
     * Returns, per brand, the whitelist of editable fields, the config defaults,
     * the persisted DB overrides and the effective (merged) values.
     */
    public function getBrandSettings()
    {
        $service = app(BrandSettingsService::class);
        $resolver = app(PricingStrategyResolver::class);
        $brandIds = array_keys(config('brands', []));

        $brands = [];
        foreach ($brandIds as $id) {
            $brands[] = [
                'id' => $id,
                'editable_fields' => BrandSettingsService::OVERRIDABLE,
                'defaults' => $this->defaultFieldsForBrand($id),
                'overrides' => $service->overridesFor($id),
                'effective' => $this->effectiveFieldsForBrand($id),
                // Which source produced `effective.pricing_strategy`: the
                // brand overlay, the settings row or the built-in default.
                'pricing_strategy_source' => $resolver->source($id),
            ];
        }

        return response()->json(['brands' => $brands]);
    }

    /**
     * F3 (Step 2): persist (or reset) a partial set of brand overrides.
     *
     * Only whitelisted keys sent in the payload are honored; a `null` value
     * resets that key back to the config default. Writes require the
     * `super_admin` middleware (defense-in-depth via the request too).
     */
    public function updateBrandSettings(string $brand, StoreBrandSettingsRequest $request)
    {
        $payload = [];
        foreach (BrandSettingsService::OVERRIDABLE as $key) {
            if ($request->has($key)) {
                $payload[$key] = $request->input($key);
            }
        }

        $service = app(BrandSettingsService::class);
        // Pass audit=false: we emit a single, user-attributed audit line below
        // and clear the brand-config cache manually (the service gates its own
        // cache-clear on the audit flag).
        $changed = $service->apply($brand, $payload, false);

        if ($changed !== []) {
            BrandRegistry::clearCache();
            Log::info('Brand settings updated', [
                'user' => $request->user()?->id,
                'brand' => $brand,
                'changed' => $changed,
            ]);
        }

        return response()->json([
            'success' => true,
            'effective' => $this->effectiveFieldsForBrand($brand),
        ]);
    }

    /**
     * Project the whitelisted fields from a BrandConfig (the effective result).
     */
    private function effectiveFieldsForBrand(string $brandId): array
    {
        $config = BrandRegistry::configForBrand($brandId);
        if (! $config instanceof BrandConfig) {
            return [];
        }

        return [
            'name' => $config->name,
            'portal_name' => $config->portalName,
            'impressum_url' => $config->impressumUrl,
            'primary_color' => $config->primaryColor,
            'secondary_color' => $config->secondaryColor,
            'frontend_url' => $config->frontendUrl,
            'from_address' => $config->fromAddress,
            'from_name' => $config->fromName,
            'accounting_email' => $config->accountingEmail,
            'features' => $config->features,
            'pricing_strategy' => app(PricingStrategyResolver::class)->effectiveForBrand($brandId),
        ];
    }

    /**
     * Project the whitelisted fields from the raw config default (no DB overlay).
     */
    private function defaultFieldsForBrand(string $brandId): array
    {
        $data = config("brands.$brandId", []);

        return [
            'name' => $data['name'] ?? $brandId,
            'portal_name' => $data['portal_name'] ?? $brandId,
            'impressum_url' => $data['impressum_url'] ?? null,
            'primary_color' => $data['primary_color'] ?? '#1E5631',
            'secondary_color' => $data['secondary_color'] ?? '#A4B494',
            'frontend_url' => $data['frontend_url'] ?? null,
            'from_address' => $data['from_address'] ?? null,
            'from_name' => $data['from_name'] ?? null,
            'accounting_email' => $data['accounting_email'] ?? null,
            'features' => $data['features'] ?? [],
            // The config default, not the overlay: `buildFromArray()` uses this
            // value as the *starting* value of the merged `BrandConfig`, and
            // the DB overlay (`brand_config.pricing_strategy`) overwrites it
            // afterwards. The config key is therefore no fallback of the
            // resolution itself — `PricingStrategyResolver` consults overlay →
            // settings row → `rp` fallback → built-in default, and never this
            // value. Reading it here keeps the readout truthful: a brand whose
            // config carries a `pricing_strategy` shows that value as its
            // default instead of a hardcoded `null` that contradicts it.
            'pricing_strategy' => $data['pricing_strategy'] ?? null,
        ];
    }
}
