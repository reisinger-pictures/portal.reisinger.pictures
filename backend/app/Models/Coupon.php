<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Enums\Brand;
use App\Models\Concerns\SoftDeletable;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * Coupon / Discount Code Model (SRP-01).
 *
 * Supports fixed-amount and percentage discount types.
 * Coupons are brand-isolated and can be scoped globally, to a gallery,
 * to a meta-gallery (gallery group), or to a photographer's galleries.
 *
 * Money units (owner decision 2026-09-28: every monetary amount is cents, in
 * storage and in the API, whole-euro amounts included). `value` is one column
 * with a unit defined by `type`, never by the column alone: a count of cents
 * for `fixed`, a percentage for `percentage`, an unused placeholder `0` for
 * `photo_package`. The column stays `decimal(10,2)` (V018) because one field
 * was kept deliberately; a count of cents has no fraction, and V044 converted
 * the stored `fixed` rows from euros.
 *
 * @property int $id
 * @property string $brand
 * @property string $code
 * @property string $type fixed|percentage|photo_package
 * @property float $value Cents for `fixed`, percent for `percentage`, 0 for `photo_package`.
 * @property int|null $max_items
 * @property int|null $package_quantity Photo-package: number of photos (N)
 * @property int|null $package_price_cents Photo-package: flat price Y in cents
 * @property string $scope_type global|gallery|meta_gallery|photographer|organisation
 * @property int|null $scope_id
 * @property int|null $max_uses_global
 * @property int|null $max_uses_per_account
 * @property int $used_count
 * @property int|null $created_by
 * @property string|null $expires_at
 * @property bool $active
 * @property Carbon|null $created_at
 * @property Carbon|null $updated_at
 */
class Coupon extends Model
{
    use HasFactory, SoftDeletable;

    /**
     * Named ICU nondeterministic collation created by V057. It compares coupon
     * codes case- and accent-insensitively, and the V057 index applies it to
     * `RTRIM(code)` so trailing spaces behave like MariaDB's PAD SPACE
     * `utf8mb4_unicode_ci` column collation.
     */
    public const CODE_COLLATION = 'coupons_code_ci';

    protected $table = 'coupons';

    protected $fillable = [
        'brand',
        'code',
        'type',
        'value',
        'max_items',
        'package_quantity',
        'package_price_cents',
        'scope_type',
        'scope_id',
        'max_uses_global',
        'max_uses_per_account',
        'used_count',
        'created_by',
        'expires_at',
        'active',
    ];

    protected $casts = [
        'value' => 'float',
        'max_items' => 'integer',
        'package_quantity' => 'integer',
        'package_price_cents' => 'integer',
        'scope_id' => 'string',
        'max_uses_global' => 'integer',
        'max_uses_per_account' => 'integer',
        'used_count' => 'integer',
        'created_by' => 'string',
        'active' => 'boolean',
        'expires_at' => 'datetime',
        'brand' => AsBrand::class,
    ];

    // ──────────────────────────────────────────────
    //  Relations
    // ──────────────────────────────────────────────

    public function usageByUser(): HasMany
    {
        return $this->hasMany(CouponUserUsage::class, 'coupon_id');
    }

    public function createdByUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    // ──────────────────────────────────────────────
    //  Scopes
    // ──────────────────────────────────────────────

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }

    public function scopeByBrand(Builder $query, Brand|string $brand): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', $brand instanceof Brand ? $brand->value : $brand);
    }

    /**
     * Match `coupons.code` with the same equality the active engine uses for
     * the per-brand unique invariant.
     *
     * MariaDB compares through the column's `utf8mb4_unicode_ci` collation,
     * which ignores case, accents and trailing spaces. PostgreSQL compares
     * through the ICU nondeterministic collation created by V057 and trims
     * trailing spaces first, so case, accents and PAD SPACE behaviour fold
     * exactly as they do in the unique index. SQLite has no such collation;
     * its V056 `LOWER()` index and this fallback keep the case-only, NO PAD
     * approximation that SQLite-only tests run against.
     */
    public function scopeWhereCodeMatches(Builder $query, string $code): Builder
    {
        $baseQuery = $query->getQuery();
        $driver = $baseQuery->getConnection()->getDriverName();
        $qualifiedCode = $baseQuery->from.'.code';

        return match ($driver) {
            'pgsql' => $query->whereRaw(
                'RTRIM('.$qualifiedCode.') COLLATE "'.self::CODE_COLLATION.'" = RTRIM(?)',
                [$code],
            ),
            'mysql', 'mariadb' => $query->where($qualifiedCode, $code),
            default => $query->whereRaw('LOWER('.$qualifiedCode.') = LOWER(?)', [$code]),
        };
    }

    public function scopeForCreator(Builder $query, User $user): Builder
    {
        return $query->where('coupons.created_by', $user->id);
    }

    // ──────────────────────────────────────────────
    //  Validation Helpers
    // ──────────────────────────────────────────────

    public function isExpired(): bool
    {
        if ($this->expires_at === null) {
            return false;
        }

        return Carbon::parse($this->expires_at)->isPast();
    }

    public function isGloballyMaxedOut(): bool
    {
        if ($this->max_uses_global === null) {
            return false;
        }

        return $this->used_count >= $this->max_uses_global;
    }

    public function isPerAccountMaxedOut(int|string $userId): bool
    {
        if ($this->max_uses_per_account === null) {
            return false;
        }

        $usage = CouponUserUsage::where('coupon_id', $this->id)
            ->where('user_id', $userId)
            ->first();

        if ($usage === null) {
            return false;
        }

        return $usage->used_count >= $this->max_uses_per_account;
    }

    public function isValid(): bool
    {
        if (! $this->active) {
            return false;
        }

        if ($this->isExpired()) {
            return false;
        }

        if ($this->isGloballyMaxedOut()) {
            return false;
        }

        return true;
    }
}
