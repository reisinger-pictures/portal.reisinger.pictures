<?php

namespace App\Services;

use App\Enums\Brand;
use App\Models\Setting;
use App\Support\BrandRegistry;

/**
 * Brand-scoped settings resolver.
 *
 * Settings isolation uses the `brand` column on the `settings` table.
 * Reads scope by (key, brand), falling back to the canonical B2B ('rp')
 * row when no brand-specific row exists.
 */
class SettingResolver
{
    public function get(string $key, mixed $default = null): mixed
    {
        return $this->getForBrandWithFallback($key, BrandRegistry::currentOrDefault()->value, $default);
    }

    /**
     * Read a shared setting for an explicit brand, keeping the canonical B2B
     * fallback without consulting the ambient request brand.
     */
    public function getForBrandWithFallback(string $key, string $brand, mixed $default = null): mixed
    {
        $value = $this->getForBrand($key, $brand);
        if ($value !== null) {
            return $value;
        }

        // Fallback: B2B row ('rp' is the canonical/default brand for shared keys).
        if ($brand !== Brand::B2B->value) {
            return $this->getForBrand($key, Brand::B2B->value, $default);
        }

        return $default;
    }

    /**
     * Read a setting for ONE brand, without the canonical `rp` fallback.
     *
     * Catalogs such as `ea_kinds` are authoritative per brand: if the brand has
     * no stored list, the caller must see its own pinned defaults — never a
     * copy of another brand's list (F7, review round 2).
     */
    public function getForBrand(string $key, string $brand, mixed $default = null): mixed
    {
        return Setting::where('key', $key)->where('brand', $brand)->value('value') ?? $default;
    }

    /**
     * Read a setting value WITHOUT applying the brand scope — i.e. the raw key as stored.
     * Used for keys that are intentionally global (not brand-scoped).
     */
    public function getRaw(string $key): mixed
    {
        return Setting::where('key', $key)->value('value');
    }

    public function set(string $key, mixed $value): void
    {
        $brand = BrandRegistry::currentOrDefault()->value;
        Setting::updateOrCreate(
            ['key' => $key, 'brand' => $brand],
            ['value' => $value]
        );
    }
}
