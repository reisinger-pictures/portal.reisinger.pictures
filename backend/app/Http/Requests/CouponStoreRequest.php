<?php

namespace App\Http\Requests;

use App\Models\Coupon;
use App\Models\Org;
use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Illuminate\Contracts\Validation\Validator;
use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Str;

class CouponStoreRequest extends FormRequest
{
    public function authorize(): bool
    {
        return true;
    }

    protected function failedValidation(Validator $validator): void
    {
        throw new HttpResponseException(
            response()->json(['success' => false, 'error' => $validator->errors()->first()], 422)
        );
    }

    public function rules(): array
    {
        $user = $this->user();
        $svc = app(AuthorizationService::class);
        $isPhotographer = $user && $svc->isPhotographer($user) && ! $svc->isSuperAdmin($user) && ! $svc->isAdmin($user);

        $scopeTypes = $isPhotographer
            ? 'in:gallery,meta_gallery,photographer'
            : 'in:global,gallery,meta_gallery,photographer,organisation';

        $rules = [
            'code' => 'required|string|max:50',
            'type' => 'required|string|in:fixed,percentage,photo_package',
            // Cents for `fixed`, percent for `percentage` (see the `type` rule).
            // The bound is the column's `decimal(10,2)` ceiling of
            // 99999999.99 minus one unit, i.e. the largest amount that still
            // rounds without leaving the column. The previous rule
            // (`max:9999999.99`) was written for euros; in cents it would have
            // capped a fixed discount at 99 999,99 € and silently rejected
            // larger-but-valid ones. A `percentage` value is capped at 100
            // separately in `withValidator`, so this bound only ever governs
            // the money branch.
            'value' => 'nullable|numeric|min:0|max:99999999',
            'max_items' => 'nullable|integer|min:1|max:999',
            'package_quantity' => 'nullable|integer',
            // Cents, like the column it fills. `integer` rather than `numeric`:
            // a price that is not a whole number of cents is not a price the
            // system can represent, and silently rounding it here would make
            // the stored amount differ from the amount that was sent.
            'package_price_cents' => 'nullable|integer|min:0',
            'scope_type' => 'required|string|'.$scopeTypes,
            'scope_id' => 'nullable|string|required_if:scope_type,gallery,meta_gallery',
            'max_uses_global' => 'nullable|integer|min:1',
            'max_uses_per_account' => 'nullable|integer|min:1',
            'expires_at' => 'nullable|date',
            'active' => 'boolean',
            // Server-owned redemption counter; clients must never seed or reset it.
            'used_count' => 'prohibited',
        ];

        if ($isPhotographer) {
            $rules['max_uses_global'] = 'prohibited';
        }

        return $rules;
    }

    protected function prepareForValidation(): void
    {
        $route = $this->route();
        if (! $route) {
            return;
        }

        $action = $route->getActionName();

        if (str_contains($action, 'storeGalleryCoupon')) {
            $this->merge([
                'scope_type' => 'gallery',
                'scope_id' => $route->parameter('id'),
            ]);
        } elseif (str_contains($action, 'storeGroupCoupon')) {
            $this->merge([
                'scope_type' => 'meta_gallery',
                'scope_id' => $route->parameter('id'),
            ]);
        }
    }

    public function withValidator($validator): void
    {
        $validator->after(function ($validator) {
            $req = $this;
            $data = $req->all();

            // The unit of `value` is defined by `type`: a percentage here, a
            // count of cents for `fixed` (see the `value` rule). A 100 % cap on
            // the money branch would be a bug, not a safety net — 100 cents is
            // a legitimate 1 € discount.
            if (($data['type'] ?? null) === 'percentage' && ($data['value'] ?? 0) > 100) {
                $validator->errors()->add('value', 'Percentage value must not exceed 100.');
            }

            // `value` is required for fixed/percentage coupons; it is unused for photo_package.
            if (in_array($data['type'] ?? null, ['fixed', 'percentage'], true)
                && (! isset($data['value']) || $data['value'] === '')) {
                $validator->errors()->add('value', 'Value is required for fixed and percentage coupons.');
            }

            // photo_package requires package_quantity (≥1) and package_price_cents (≥0).
            if (($data['type'] ?? null) === 'photo_package') {
                if (! isset($data['package_quantity']) || $data['package_quantity'] === '' || (int) ($data['package_quantity'] ?? 0) < 1) {
                    $validator->errors()->add('package_quantity', 'Package quantity must be at least 1.');
                }
                // Absent is the only case left here: `min:0` on the rule already
                // rejects a negative price with the field name in the message.
                if (! isset($data['package_price_cents']) || $data['package_price_cents'] === '') {
                    $validator->errors()->add('package_price_cents', 'Package price must not be negative.');
                }
            }

            $brandValue = BrandRegistry::currentId();
            $code = $data['code'] ?? null;

            // Codes are case- and accent-insensitive per brand, and trailing
            // spaces are ignored like MariaDB's PAD SPACE collation.
            // `whereCodeMatches()` uses the engine-native comparison: the V057
            // ICU collation plus RTRIM on PostgreSQL, the column collation on
            // MariaDB, and V056's `LOWER()` fallback on SQLite. Brand scoping is
            // unchanged: the index and this query both include `brand`.
            if (is_string($code) && $code !== '') {
                // Trashed rows still occupy the unique `(brand, code)` index,
                // so a reuse attempt must answer 422 (not a 500 on insert)
                // until the 30-day purge removes the row.
                $query = Coupon::withTrashed()->where('brand', $brandValue)
                    ->whereCodeMatches($code);
                if ($query->exists()) {
                    $validator->errors()->add('code', 'A coupon with this code already exists for this brand or in its trash.');
                }
            }

            if (($data['scope_type'] ?? null) === 'organisation') {
                $scopeId = $data['scope_id'] ?? null;
                $orgExists = is_string($scopeId)
                    && Str::isUuid($scopeId)
                    && Org::where('id', $scopeId)->where('brand', $brandValue)->exists();
                if (! $orgExists) {
                    $validator->errors()->add('scope_id', 'Org not found for this brand.');
                }
            }
        });
    }
}
