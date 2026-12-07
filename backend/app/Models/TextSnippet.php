<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Enums\Brand;
use App\Models\Concerns\SoftDeletable;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Laravel\Scout\Searchable;

class TextSnippet extends Model
{
    use HasFactory, HasUuids, Searchable, SoftDeletable;

    public const UPDATED_AT = null;

    protected $fillable = [
        'title',
        'shortcut',
        'content_html',
        'brand',
    ];

    protected $casts = ['brand' => AsBrand::class];

    /**
     * Scope to the current brand (host-derived). See spec §3.3 / §3.4.
     */
    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }

    public function toSearchableArray()
    {
        return [
            'id' => $this->id,
            'title' => $this->title,
            'shortcut' => $this->shortcut,
            'content_html' => strip_tags($this->content_html),
        ];
    }

    /**
     * Defer the search-index side effect to the 30-day purge: a soft-deleted
     * row keeps its index entry, and Scout removes it only on force delete.
     * The model's SoftDeletingScope still hides it from normal searches.
     */
    public function wasSearchableBeforeDelete(): bool
    {
        return ! $this->trashed();
    }
}
