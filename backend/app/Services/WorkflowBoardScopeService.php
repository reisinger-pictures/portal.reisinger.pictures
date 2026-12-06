<?php

namespace App\Services;

use App\Models\User;
use App\Models\WorkflowItem;
use Illuminate\Database\Eloquent\Builder;

/**
 * Brand, visibility and relationship rules for the unified workflow boards.
 *
 * The brand checks are delegated to BoardScopeService so the unified boards
 * cannot drift from the established isolation rules. Both tracks share one
 * entity, so a single query builder serves both board views.
 */
class WorkflowBoardScopeService
{
    public function __construct(
        private readonly BoardScopeService $boardScope,
        private readonly AuthorizationService $authorization,
    ) {}

    public function brand(): string
    {
        return $this->boardScope->brand();
    }

    public function assertActorBrand(User $actor): void
    {
        $this->boardScope->assertActorBrand($actor);
    }

    /**
     * Items of one track visible to the actor in the active brand.
     */
    public function query(User $actor, string $track, ?string $brand = null): Builder
    {
        $this->assertActorBrand($actor);

        $query = WorkflowItem::query()
            ->forBrand($brand ?? $this->brand())
            ->whereNotNull(WorkflowPositionService::columnForTrack($track));

        if (! $this->authorization->isSuperAdmin($actor)) {
            $query->where(function (Builder $visible) use ($actor): void {
                $visible->where('owner_id', $actor->getKey())
                    ->orWhere('assignee_id', $actor->getKey());
            });
        }

        return $query;
    }

    public function findVisible(User $actor, mixed $id, string $track): WorkflowItem
    {
        /** @var WorkflowItem $item */
        $item = $this->query($actor, $track)->findOrFail($id);

        return $item;
    }

    /**
     * Only relationship fields explicitly present are validated. Null is
     * accepted so the frontend can clear an assignee or a target gallery.
     *
     * @param  array<string, mixed>  $data
     */
    public function validateRelationships(User $actor, array $data, ?string $brand = null): void
    {
        $relationships = array_intersect_key(
            $data,
            array_flip(['assignee_id', 'target_gallery_id']),
        );

        $this->boardScope->validateRelationships($actor, $relationships, $brand);
    }

    public function validateAssignee(User $actor, mixed $assigneeId, ?string $brand = null): void
    {
        $this->validateRelationships($actor, ['assignee_id' => $assigneeId], $brand);
    }

    public function validateTargetGallery(User $actor, mixed $galleryId, ?string $brand = null): void
    {
        $this->validateRelationships($actor, ['target_gallery_id' => $galleryId], $brand);
    }
}
