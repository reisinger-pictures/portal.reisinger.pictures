<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Enums\Brand;
use App\Models\Concerns\SoftDeletable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * One workflow entity with two optional status tracks.
 *
 * There is deliberately no ModelStatusGuard on the track columns: the unified
 * cross-track rules clear the other track by writing null. All status writes
 * are validated in WorkflowTransitionService instead.
 */
class WorkflowItem extends Model
{
    use HasFactory, HasUuids, SoftDeletable;

    protected $attributes = [
        'project_position' => 0,
        'photo_position' => 0,
        'total_count' => 0,
        'selected_count' => 0,
    ];

    protected $fillable = [
        'brand',
        'owner_id',
        'assignee_id',
        'project_status',
        'photo_status',
        'project_position',
        'photo_position',
        'name',
        'client_name',
        'email',
        'phone',
        'package',
        'price_cents',
        'payment_status',
        'title',
        'lightroom_catalog',
        'total_count',
        'selected_count',
        'target_gallery_id',
        'notes',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'price_cents' => 'integer',
        'total_count' => 'integer',
        'selected_count' => 'integer',
        'project_position' => 'integer',
        'photo_position' => 'integer',
        'project_status' => 'string',
        'photo_status' => 'string',
        'payment_status' => 'string',
    ];

    public function scopeForBrand(Builder $query, string|Brand|null $brand): Builder
    {
        if ($brand === null) {
            return $query->whereNull('brand');
        }

        return $query->where('brand', $brand instanceof Brand ? $brand->value : $brand);
    }

    public function owner(): BelongsTo
    {
        return $this->belongsTo(User::class, 'owner_id');
    }

    public function assignee(): BelongsTo
    {
        return $this->belongsTo(User::class, 'assignee_id');
    }

    public function targetGallery(): BelongsTo
    {
        return $this->belongsTo(Gallery::class, 'target_gallery_id');
    }

    public function events(): HasMany
    {
        return $this->hasMany(WorkflowEvent::class, 'item_id');
    }
}
