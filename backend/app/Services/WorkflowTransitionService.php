<?php

namespace App\Services;

use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;
use Illuminate\Database\Eloquent\Builder;

/**
 * The single write path for workflow status changes.
 *
 * Explicit changes and implicit cross-track clears each produce exactly one
 * event per changed track column. Position-only moves never reach this
 * service and therefore never produce an event.
 */
class WorkflowTransitionService
{
    public function applyStatus(
        WorkflowItem $item,
        string $track,
        string $newStatus,
        ?User $actor,
        WorkflowPositionService $positions,
        Builder $positionQuery,
    ): void {
        $column = WorkflowPositionService::columnForTrack($track);
        $this->assertKnownStatus($track, $newStatus);

        if ($track === 'photo' && $item->project_status === ProjectStatus::ABGESCHLOSSEN->value) {
            abort(422, 'photo_track_disabled');
        }

        $oldStatus = $item->{$column} === null ? null : (string) $item->{$column};

        $otherColumn = WorkflowPositionService::columnForTrack($track === 'project' ? 'photo' : 'project');
        $clearedOtherFrom = null;

        if ($track === 'project'
            && in_array($newStatus, [ProjectStatus::ABGESCHLOSSEN->value, ProjectStatus::STORNIERT->value], true)
            && $item->{$otherColumn} !== null) {
            $clearedOtherFrom = (string) $item->{$otherColumn};
            $item->{$otherColumn} = null;
        }

        if ($track === 'photo'
            && $newStatus === PhotoJobStatus::ABGEBROCHEN->value
            && $item->{$otherColumn} !== null) {
            $clearedOtherFrom = (string) $item->{$otherColumn};
            $item->{$otherColumn} = null;
        }

        if ($item->{$column} === null) {
            $item->{$column} = $newStatus;
        }

        if ($item->project_status === null && $item->photo_status === null) {
            abort(422, 'workflow_item_needs_a_track');
        }

        /** @var array<string, array{0: string|null, 1: string|null}> $changes */
        $changes = [];
        if ($oldStatus !== $newStatus) {
            $item->{$column} = $newStatus;
            $changes[$column] = [$oldStatus, $newStatus];
        }
        if ($clearedOtherFrom !== null) {
            $changes[$otherColumn] = [$clearedOtherFrom, null];
        }

        if ($changes === []) {
            return;
        }

        $item->save();

        foreach ($changes as $changedColumn => [$from, $to]) {
            WorkflowEvent::create([
                'track' => WorkflowPositionService::trackForColumn($changedColumn),
                'item_id' => $item->getKey(),
                'from_status' => $from,
                'to_status' => $to,
                'user_id' => $actor?->getKey(),
            ]);
        }

        // The old status column loses one row on every change (including an
        // implicit clear); close the hole in that owner's column. A newly
        // filled column is positioned by the caller.
        foreach ($changes as $changedColumn => [$from]) {
            if ($from !== null) {
                $positions->reindexOwnerColumn(
                    (clone $positionQuery)->where($changedColumn, $from),
                    WorkflowPositionService::trackForColumn($changedColumn),
                    (string) $item->owner_id,
                );
            }
        }
    }

    private function assertKnownStatus(string $track, string $status): void
    {
        $allowed = $track === 'project'
            ? array_column(ProjectStatus::cases(), 'value')
            : array_column(PhotoJobStatus::cases(), 'value');

        if (! in_array($status, $allowed, true)) {
            abort(422, 'invalid_workflow_status');
        }
    }
}
