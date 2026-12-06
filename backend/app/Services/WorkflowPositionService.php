<?php

namespace App\Services;

use App\Enums\Brand;
use App\Models\User;
use App\Models\WorkflowItem;
use Closure;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/**
 * Serializes unified board ordering changes and keeps each owner's track
 * column dense (0..n-1). Both tracks live on the same rows; the lock is still
 * brand-wide so a handoff and a move cannot interleave.
 */
class WorkflowPositionService
{
    private const LOCK_TTL_SECONDS = 30;

    private const LOCK_WAIT_SECONDS = 10;

    /**
     * @return array{project: string, photo: string}
     */
    private const TRACK_COLUMNS = [
        'project' => 'project_status',
        'photo' => 'photo_status',
    ];

    public static function columnForTrack(string $track): string
    {
        return self::TRACK_COLUMNS[$track]
            ?? throw new InvalidArgumentException("Unknown workflow track: {$track}");
    }

    public static function trackForColumn(string $column): string
    {
        $track = array_search($column, self::TRACK_COLUMNS, true);

        return $track === false
            ? throw new InvalidArgumentException("Unknown workflow status column: {$column}")
            : (string) $track;
    }

    /**
     * Run a board mutation under one brand-wide ordering lock.
     */
    public function transaction(string|Brand|null $brand, Closure $callback): mixed
    {
        $brandId = $brand instanceof Brand ? $brand->value : $brand;
        $lockName = 'board-position:'.rawurlencode($brandId ?? '__legacy_null__');

        try {
            return Cache::lock($lockName, self::LOCK_TTL_SECONDS)
                ->block(self::LOCK_WAIT_SECONDS, function () use ($brandId, $callback): mixed {
                    return DB::transaction(function () use ($brandId, $callback): mixed {
                        $this->lockRows($brandId);

                        return $callback();
                    }, 3);
                });
        } catch (LockTimeoutException) {
            abort(409, 'Board ordering is busy. Please retry.');
        }
    }

    /**
     * Append an item to a dense track column and return the new position.
     * The supplied builder must already be brand/owner/status-scoped by the
     * caller; ordering must not broaden that scope.
     */
    public function appendPosition(Builder $query, string $track): int
    {
        $column = self::columnForTrack($track);
        $this->reindexColumn($query, $track);

        return (int) (clone $query)->whereNotNull($column)->count();
    }

    /**
     * Move an item inside a track column, preserving the relative order of
     * the remaining items and clamping an oversized position to the end.
     */
    public function positionItem(
        Builder $query,
        Model $item,
        string $track,
        ?int $requestedPosition,
    ): Model {
        $column = self::columnForTrack($track);

        $targetQuery = (clone $query)
            ->whereNotNull($column)
            ->where($item->getKeyName(), '!=', $item->getKey());
        $targetCount = (int) (clone $targetQuery)->count();
        $effectivePosition = $requestedPosition === null
            ? $targetCount
            : min(max($requestedPosition, 0), $targetCount);

        $item->position = $effectivePosition;
        // A position-only move intentionally counts as board activity and
        // refreshes updated_at; the business-age semantics stay documented in
        // features/b2b/11-kanban-board.md.
        $item->save();

        $this->reindexColumn($query, $track, (string) $item->getKey(), $effectivePosition);

        return $item;
    }

    /**
     * Reindex the item's other track after a move in one track. Both tracks
     * share the same row and position, so a move also reorders the other
     * track's rows; its owner/status column follows the current positions.
     */
    public function reindexOtherTrack(WorkflowItem $item, string $changedTrack): void
    {
        $otherTrack = match ($changedTrack) {
            'project' => 'photo',
            'photo' => 'project',
            default => throw new InvalidArgumentException("Unknown workflow track: {$changedTrack}"),
        };
        $column = self::columnForTrack($otherTrack);
        $status = $item->{$column};

        if ($status === null) {
            return;
        }

        $this->reindexColumn(
            WorkflowItem::query()
                ->forBrand($item->brand)
                ->where('owner_id', $item->owner_id)
                ->where($column, $status),
            $otherTrack,
        );
    }

    /**
     * Reindex one track status column as 0..n-1. The builder must already be
     * scoped to one status value. The pinned item is inserted at the requested
     * index; id is the final tie-breaker.
     */
    public function reindexColumn(
        Builder $query,
        string $track,
        ?string $pinnedItemId = null,
        ?int $pinnedPosition = null,
    ): void {
        $items = (clone $query)
            ->whereNotNull(self::columnForTrack($track))
            ->orderBy('position')
            ->orderBy('created_at')
            ->orderBy('id')
            ->lockForUpdate()
            ->get();

        $pinned = null;
        if ($pinnedItemId !== null) {
            $pinned = $items->first(
                static fn (Model $item): bool => (string) $item->getKey() === $pinnedItemId,
            );

            if ($pinned === null) {
                throw new \LogicException('Pinned board item was not found in its target column.');
            }
        }

        $ordered = $items
            ->reject(static fn (Model $item): bool => $pinned !== null && (string) $item->getKey() === $pinnedItemId)
            ->values()
            ->all();

        if ($pinned !== null) {
            $insertAt = $pinnedPosition === null
                ? count($ordered)
                : min(max($pinnedPosition, 0), count($ordered));
            array_splice($ordered, $insertAt, 0, [$pinned]);
        }

        foreach ($ordered as $position => $item) {
            if ((int) $item->position !== $position) {
                $item->position = $position;
                $item->saveQuietly();
            }
        }
    }

    /**
     * Reindex one status column owned by one user. Visibility through an
     * assignee does not grant permission to renumber other owners' columns.
     * The builder must already be scoped to one status value.
     */
    public function reindexOwnerColumn(Builder $query, string $track, string $ownerId): void
    {
        $ownerQuery = (clone $query)->where('owner_id', $ownerId);

        $this->reindexColumn($ownerQuery, $track);
    }

    private function lockRows(string|Brand|null $brand): void
    {
        // A column can be empty, so a stable brand-compatible user row anchors
        // the lock. Every board mutation for the brand locks the same row.
        $anchor = User::query()
            ->where(function (Builder $query) use ($brand): void {
                if ($brand === null) {
                    $query->whereNull('brand');

                    return;
                }

                $query->where('brand', $brand)->orWhereNull('brand');
            })
            ->orderBy('id')
            ->lockForUpdate()
            ->first(['id']);

        if ($anchor === null) {
            User::query()
                ->orderBy('id')
                ->lockForUpdate()
                ->first(['id']);
        }

        // WorkflowItem rows carry both tracks; one scan covers every column.
        WorkflowItem::query()
            ->forBrand($brand)
            ->orderBy('id')
            ->lockForUpdate()
            ->get(['id']);
    }
}
