<?php

declare(strict_types=1);

namespace App\Models\Concerns;

use App\Models\User;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Facades\Log;

/**
 * Soft delete with an actor trail.
 *
 * `deleteBy()` records who closed the row before Laravel's SoftDeletes writes
 * `deleted_at`; `restoreBy()` clears both columns through the normal restore
 * lifecycle so model events (and therefore Scout re-indexing) still fire.
 * Neither path sends mail or performs any destructive side effect.
 */
trait SoftDeletable
{
    use SoftDeletes;

    public function deletedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'deleted_by');
    }

    /**
     * Close the row for normal queries without destroying it or its relations.
     */
    public function deleteBy(?User $actor): ?bool
    {
        $this->deleted_by = $actor?->getKey();
        $this->save();

        $deleted = $this->delete();

        Log::info('soft_delete.deleted', [
            'model' => static::class,
            'id' => (string) $this->getKey(),
            'deleted_by' => $actor === null ? null : (string) $actor->getKey(),
        ]);

        return $deleted;
    }

    /**
     * Clear both soft-delete columns and fire the regular restoring/restored
     * events. The actor is audit metadata only; the stored attribution is
     * deliberately erased so a restored row looks like an ordinary row.
     */
    public function restoreBy(?User $actor = null): bool
    {
        $this->deleted_by = null;

        $restored = $this->restore();

        if ($restored) {
            Log::info('soft_delete.restored', [
                'model' => static::class,
                'id' => (string) $this->getKey(),
                'restored_by' => $actor === null ? null : (string) $actor->getKey(),
            ]);
        }

        return $restored;
    }
}
