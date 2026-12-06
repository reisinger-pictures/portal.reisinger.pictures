<?php

namespace App\Services;

use App\Models\LightroomCatalog;
use App\Models\User;
use App\Models\WorkflowEvent;
use App\Models\WorkflowItem;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Support\Collection as SupportCollection;
use Illuminate\Support\Facades\Auth;

/**
 * Explicit allow-lists for the two board responses.
 *
 * Model::toArray() is never used: the photo payload must not expose any
 * customer field of the shared workflow item, and the project payload must
 * not expose photo-domain fields.
 */
class WorkflowPayloadService
{
    /**
     * @return array<string, mixed>|list<array<string, mixed>>
     */
    public function project(WorkflowItem|Collection $items): array
    {
        if ($items instanceof WorkflowItem) {
            return $this->projectItem($items);
        }

        return $items->map(fn (WorkflowItem $item): array => $this->projectItem($item))->all();
    }

    /**
     * @return array<string, mixed>|list<array<string, mixed>>
     */
    public function photo(WorkflowItem|Collection $items): array
    {
        $ownCatalogNames = $this->ownCatalogNames();

        if ($items instanceof WorkflowItem) {
            return $this->photoItem($items, $ownCatalogNames);
        }

        return $items
            ->map(fn (WorkflowItem $item): array => $this->photoItem($item, $ownCatalogNames))
            ->all();
    }

    /**
     * @return array<string, mixed>
     */
    private function projectItem(WorkflowItem $item): array
    {
        return [
            'id' => $item->getKey(),
            'status' => $item->project_status,
            'position' => (int) $item->project_position,
            'owner' => $this->user($item->owner),
            'assignee' => $this->user($item->assignee),
            'created_at' => $item->created_at?->toJSON(),
            'other_track_status' => $item->photo_status,
            'notes' => $item->notes,
            'client_name' => $item->client_name,
            'email' => $item->email,
            'phone' => $item->phone,
            'package' => $item->package,
            'price_cents' => $item->price_cents === null ? null : (int) $item->price_cents,
            'payment_status' => $item->payment_status,
            'events' => $this->events($item, 'project'),
        ];
    }

    /**
     * @param  SupportCollection<string, string>  $ownCatalogNames
     * @return array<string, mixed>
     */
    private function photoItem(WorkflowItem $item, SupportCollection $ownCatalogNames): array
    {
        $catalog = $item->lightroom_catalog;

        return [
            'id' => $item->getKey(),
            'status' => $item->photo_status,
            'position' => (int) $item->photo_position,
            'owner' => $this->user($item->owner),
            'assignee' => $this->user($item->assignee),
            'created_at' => $item->created_at?->toJSON(),
            'other_track_status' => $item->project_status,
            'notes' => $item->notes,
            'title' => $item->title,
            'lightroom_catalog' => $catalog,
            'lightroom_catalog_is_mine' => $catalog !== null
                && $catalog !== ''
                && $ownCatalogNames->has((string) $catalog),
            'total_count' => (int) $item->total_count,
            'selected_count' => (int) $item->selected_count,
            'target_gallery_id' => $item->target_gallery_id,
            'events' => $this->events($item, 'photo'),
        ];
    }

    /**
     * @return array{id: string|null, name: string|null}|null
     */
    private function user(?User $user): ?array
    {
        if ($user === null) {
            return null;
        }

        return [
            'id' => $user->getKey(),
            'name' => $user->name,
        ];
    }

    /**
     * @return list<array<string, mixed>>
     */
    private function events(WorkflowItem $item, string $track): array
    {
        $events = $item->relationLoaded('events')
            ? $item->events->where('track', $track)->sortBy('id')->values()
            : $item->events()->where('track', $track)->orderBy('id')->get();

        return $events
            ->map(static fn (WorkflowEvent $event): array => [
                'id' => $event->id,
                'track' => $event->track,
                'from_status' => $event->from_status,
                'to_status' => $event->to_status,
                'user_name' => $event->user?->name,
                'created_at' => $event->created_at?->toJSON(),
            ])
            ->all();
    }

    /**
     * @return SupportCollection<string, string>
     */
    private function ownCatalogNames(): SupportCollection
    {
        $viewer = Auth::guard('api')->user();

        if ($viewer === null) {
            return collect();
        }

        return LightroomCatalog::ownedBy($viewer)
            ->pluck('name')
            ->map(static fn (mixed $name): string => (string) $name)
            ->flip();
    }
}
