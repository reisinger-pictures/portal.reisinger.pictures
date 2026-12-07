<?php

namespace App\Http\Controllers;

use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\AuthorizationService;
use App\Services\WorkflowBoardScopeService;
use App\Services\WorkflowPayloadService;
use App\Services\WorkflowPositionService;
use App\Services\WorkflowTransitionService;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;

class WorkflowPhotoJobBoardController extends Controller
{
    public function __construct(
        private readonly WorkflowBoardScopeService $boardScope,
        private readonly WorkflowPositionService $boardPositions,
        private readonly WorkflowTransitionService $transitions,
        private readonly WorkflowPayloadService $payload,
    ) {}

    private function authorizeUser(User $user): void
    {
        $authorization = app(AuthorizationService::class);
        if (! $authorization->isSuperAdmin($user) && ! $authorization->isPhotographer($user)) {
            abort(403, 'Forbidden');
        }

        $this->boardScope->assertActorBrand($user);
    }

    private function scopedQuery(User $user): Builder
    {
        return $this->boardScope->query($user, 'photo');
    }

    /**
     * Positions are maintained in the item owner's column. Visibility through
     * an assignee does not grant permission to renumber another owner's board.
     */
    private function positionQuery(User $user, mixed $ownerId = null): Builder
    {
        return WorkflowItem::query()
            ->forBrand($this->boardScope->brand())
            ->where('owner_id', $ownerId ?? $user->getKey());
    }

    private function statusRule(): string
    {
        return 'in:'.implode(',', array_column(PhotoJobStatus::cases(), 'value'));
    }

    /**
     * `title` is the retired photo-side name field. Accept it as an alias so
     * existing callers keep working, but validate and persist only the shared
     * `name`. A canonical `name` always wins when both are sent.
     */
    private function normalizeLegacyName(Request $request): void
    {
        if (! $request->exists('name') && $request->exists('title')) {
            $request->merge(['name' => $request->input('title')]);
        }
    }

    public function index(Request $request)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);

        $items = $this->scopedQuery($user)
            ->with(['owner', 'assignee', 'events.user'])
            ->orderBy('photo_status')
            ->orderBy('photo_position')
            ->get();

        return response()->json(['photo_jobs' => $this->payload->photo($items)]);
    }

    public function store(Request $request)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);
        $this->normalizeLegacyName($request);

        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'lightroom_catalog' => 'nullable|string|max:255',
            // The NOT NULL counters default to zero: omit them or send an
            // integer, never an explicit null.
            'total_count' => 'sometimes|integer|min:0',
            'selected_count' => 'sometimes|integer|min:0',
            'target_gallery_id' => 'nullable|exists:galleries,id',
            'assignee_id' => 'nullable|exists:users,id',
            'notes' => 'nullable|string',
            'status' => 'nullable|string|'.$this->statusRule(),
        ]);

        $brand = $this->boardScope->brand();
        $status = $validated['status'] ?? PhotoJobStatus::initial()->value;
        unset($validated['status']);

        $item = $this->boardPositions->transaction(
            $brand,
            function () use ($user, $validated, $status, $brand): WorkflowItem {
                $this->boardScope->validateRelationships($user, $validated, $brand);

                $position = $this->boardPositions->appendPosition(
                    $this->positionQuery($user)->where('photo_status', $status),
                    'photo',
                );

                /** @var WorkflowItem $item */
                $item = WorkflowItem::query()->create(array_merge($validated, [
                    'brand' => $brand,
                    'owner_id' => $user->getKey(),
                    'photo_status' => $status,
                    'photo_position' => $position,
                ]));

                return $item;
            },
        );

        return response()->json([
            'photo_job' => $this->payload->photo($item->load(['owner', 'assignee', 'events.user'])),
        ], 201);
    }

    public function update(Request $request, $id)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);

        $this->scopedQuery($user)->findOrFail($id);
        $this->normalizeLegacyName($request);

        $validated = $request->validate([
            'name' => 'sometimes|string|max:255',
            'lightroom_catalog' => 'nullable|string|max:255',
            'total_count' => 'sometimes|integer|min:0',
            'selected_count' => 'sometimes|integer|min:0',
            'target_gallery_id' => 'nullable|exists:galleries,id',
            'assignee_id' => 'nullable|exists:users,id',
            'notes' => 'nullable|string',
            'status' => 'sometimes|string|'.$this->statusRule(),
        ]);

        $updated = $this->boardPositions->transaction(
            $this->boardScope->brand(),
            function () use ($user, $id, $validated): WorkflowItem {
                /** @var WorkflowItem $fresh */
                $fresh = $this->scopedQuery($user)->lockForUpdate()->findOrFail($id);
                $this->boardScope->validateRelationships($user, $validated, $this->boardScope->brand());

                $attributes = $validated;
                unset($attributes['status']);
                $fresh->fill($attributes);

                $positionQuery = $this->positionQuery($user, $fresh->owner_id);
                $oldStatus = $fresh->photo_status;

                if (array_key_exists('status', $validated)) {
                    $this->transitions->applyStatus(
                        $fresh,
                        'photo',
                        $validated['status'],
                        $user,
                        $this->boardPositions,
                        $positionQuery,
                    );
                }

                if ($fresh->photo_status !== $oldStatus) {
                    $this->boardPositions->positionItem(
                        $positionQuery->where('photo_status', $fresh->photo_status),
                        $fresh,
                        'photo',
                        null,
                    );
                } else {
                    $fresh->save();
                    $this->boardPositions->reindexColumn(
                        $positionQuery->where('photo_status', $fresh->photo_status),
                        'photo',
                    );
                }

                return $fresh;
            },
        );

        return response()->json(['photo_job' => $this->payload->photo($updated->load(['owner', 'assignee', 'events.user']))]);
    }

    public function move(Request $request, $id)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);

        $this->scopedQuery($user)->findOrFail($id);

        $validated = $request->validate([
            'status' => 'required|string|'.$this->statusRule(),
            'position' => 'required|integer|min:0',
        ]);

        $moved = $this->boardPositions->transaction(
            $this->boardScope->brand(),
            function () use ($user, $id, $validated): WorkflowItem {
                /** @var WorkflowItem $item */
                $item = $this->scopedQuery($user)->lockForUpdate()->findOrFail($id);
                $positionQuery = $this->positionQuery($user, $item->owner_id);

                $this->transitions->applyStatus(
                    $item,
                    'photo',
                    $validated['status'],
                    $user,
                    $this->boardPositions,
                    $positionQuery,
                );
                $this->boardPositions->positionItem(
                    $positionQuery->where('photo_status', $item->photo_status),
                    $item,
                    'photo',
                    (int) $validated['position'],
                );

                return $item;
            },
        );

        return response()->json(['photo_job' => $this->payload->photo($moved->load(['owner', 'assignee', 'events.user']))]);
    }

    public function handoff(Request $request, $id)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);
        if (! app(AuthorizationService::class)->isSuperAdmin($user)) {
            abort(403, 'Forbidden');
        }

        $validated = $request->validate([
            'status' => 'sometimes|string|in:'.implode(',', array_column(ProjectStatus::cases(), 'value')),
        ]);
        $status = $validated['status'] ?? ProjectStatus::initial()->value;

        $item = $this->boardPositions->transaction(
            $this->boardScope->brand(),
            function () use ($user, $id, $status): WorkflowItem {
                /** @var WorkflowItem $item */
                $item = $this->scopedQuery($user)->lockForUpdate()->findOrFail($id);

                if ($item->project_status !== null) {
                    abort(422, 'already_handed_off');
                }

                $brand = BrandRegistry::normalizeId($item->brand);
                if ($brand === null) {
                    abort(404);
                }

                $positionQuery = $this->positionQuery($user, $item->owner_id);
                $this->transitions->applyStatus(
                    $item,
                    'project',
                    $status,
                    $user,
                    $this->boardPositions,
                    $positionQuery,
                );
                $this->boardPositions->positionItem(
                    $positionQuery->where('project_status', $item->project_status),
                    $item,
                    'project',
                    null,
                );

                return $item;
            },
        );

        return response()->json([
            'project' => $this->payload->project($item->load(['owner', 'assignee', 'events.user'])),
        ], 201);
    }

    public function destroy($id)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);

        $this->boardPositions->transaction(
            $this->boardScope->brand(),
            function () use ($user, $id): void {
                /** @var WorkflowItem $item */
                $item = $this->scopedQuery($user)->findOrFail($id);
                $ownerId = $item->owner_id;
                $projectStatus = $item->project_status;
                $photoStatus = $item->photo_status;

                $item->deleteBy($user);

                $positionQuery = $this->positionQuery($user, $ownerId);
                if ($projectStatus !== null) {
                    $this->boardPositions->reindexOwnerColumn(
                        (clone $positionQuery)->where('project_status', $projectStatus),
                        'project',
                        (string) $ownerId,
                    );
                }
                if ($photoStatus !== null) {
                    $this->boardPositions->reindexOwnerColumn(
                        (clone $positionQuery)->where('photo_status', $photoStatus),
                        'photo',
                        (string) $ownerId,
                    );
                }
            },
        );

        return response()->json(['success' => true]);
    }
}
