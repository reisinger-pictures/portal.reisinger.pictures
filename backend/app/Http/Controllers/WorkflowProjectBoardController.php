<?php

namespace App\Http\Controllers;

use App\Enums\PaymentStatus;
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

class WorkflowProjectBoardController extends Controller
{
    public function __construct(
        private readonly WorkflowBoardScopeService $boardScope,
        private readonly WorkflowPositionService $boardPositions,
        private readonly WorkflowTransitionService $transitions,
        private readonly WorkflowPayloadService $payload,
    ) {}

    /** Gate: only admin / super-admin, bound to the active host brand. */
    private function authorizeUser(User $user): void
    {
        $authorization = app(AuthorizationService::class);
        if (! $authorization->isSuperAdmin($user) && ! $authorization->isAdmin($user)) {
            abort(403, 'Forbidden');
        }

        $this->boardScope->assertActorBrand($user);
    }

    private function scopedQuery(User $user): Builder
    {
        return $this->boardScope->query($user, 'project');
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
        return 'in:'.implode(',', array_column(ProjectStatus::cases(), 'value'));
    }

    /**
     * `client_name` is the retired project-side name field. Accept it as an
     * alias so existing callers keep working, but validate and persist only
     * the shared `name`. A canonical `name` always wins when both are sent.
     */
    private function normalizeLegacyName(Request $request): void
    {
        if (! $request->exists('name') && $request->exists('client_name')) {
            $request->merge(['name' => $request->input('client_name')]);
        }
    }

    public function index(Request $request)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);

        $items = $this->scopedQuery($user)
            ->with(['owner', 'assignee', 'events.user'])
            ->orderBy('project_status')
            ->orderBy('project_position')
            ->get();

        return response()->json(['projects' => $this->payload->project($items)]);
    }

    public function store(Request $request)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);
        $this->normalizeLegacyName($request);

        $validated = $request->validate([
            'name' => 'required|string|max:255',
            'email' => 'nullable|email|max:255',
            'phone' => 'nullable|string|max:255',
            'package' => 'nullable|string|max:255',
            'price_cents' => 'nullable|integer|min:0',
            'assignee_id' => 'nullable|exists:users,id',
            'notes' => 'nullable|string',
            'status' => 'nullable|string|'.$this->statusRule(),
            'payment_status' => 'string|in:'.implode(',', array_column(PaymentStatus::cases(), 'value')),
        ]);

        $brand = $this->boardScope->brand();
        $status = $validated['status'] ?? ProjectStatus::initial()->value;
        unset($validated['status']);

        $item = $this->boardPositions->transaction(
            $brand,
            function () use ($user, $validated, $status, $brand): WorkflowItem {
                $this->boardScope->validateRelationships($user, $validated, $brand);

                $position = $this->boardPositions->appendPosition(
                    $this->positionQuery($user)->where('project_status', $status),
                    'project',
                );

                /** @var WorkflowItem $item */
                $item = WorkflowItem::query()->create(array_merge($validated, [
                    'brand' => $brand,
                    'owner_id' => $user->getKey(),
                    'project_status' => $status,
                    'payment_status' => $validated['payment_status'] ?? PaymentStatus::OPEN->value,
                    'project_position' => $position,
                ]));

                return $item;
            },
        );

        return response()->json([
            'project' => $this->payload->project($item->load(['owner', 'assignee', 'events.user'])),
        ], 201);
    }

    public function update(Request $request, $id)
    {
        $user = Auth::guard('api')->user();
        $this->authorizeUser($user);

        // Resolve the item before validating relationship IDs so an item
        // outside the actor's scope stays a 404, not a data oracle.
        $this->scopedQuery($user)->findOrFail($id);
        $this->normalizeLegacyName($request);

        $validated = $request->validate([
            'name' => 'sometimes|string|max:255',
            'email' => 'nullable|email|max:255',
            'phone' => 'nullable|string|max:255',
            'package' => 'nullable|string|max:255',
            'price_cents' => 'nullable|integer|min:0',
            'assignee_id' => 'nullable|exists:users,id',
            'notes' => 'nullable|string',
            'status' => 'sometimes|string|'.$this->statusRule(),
            'payment_status' => 'sometimes|string|in:'.implode(',', array_column(PaymentStatus::cases(), 'value')),
        ]);

        $brand = $this->boardScope->brand();
        $updated = $this->boardPositions->transaction(
            $brand,
            function () use ($user, $id, $validated): WorkflowItem {
                /** @var WorkflowItem $fresh */
                $fresh = $this->scopedQuery($user)->lockForUpdate()->findOrFail($id);
                $this->boardScope->validateRelationships($user, $validated, $this->boardScope->brand());

                $attributes = $validated;
                unset($attributes['status']);
                $fresh->fill($attributes);

                $positionQuery = $this->positionQuery($user, $fresh->owner_id);
                $oldStatus = $fresh->project_status;

                if (array_key_exists('status', $validated)) {
                    $this->transitions->applyStatus(
                        $fresh,
                        'project',
                        $validated['status'],
                        $user,
                        $this->boardPositions,
                        $positionQuery,
                    );
                }

                if ($fresh->project_status !== $oldStatus) {
                    $this->boardPositions->positionItem(
                        $positionQuery->where('project_status', $fresh->project_status),
                        $fresh,
                        'project',
                        null,
                    );
                } else {
                    $fresh->save();
                    $this->boardPositions->reindexColumn(
                        $positionQuery->where('project_status', $fresh->project_status),
                        'project',
                    );
                }

                return $fresh;
            },
        );

        return response()->json(['project' => $this->payload->project($updated->load(['owner', 'assignee', 'events.user']))]);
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
                    'project',
                    $validated['status'],
                    $user,
                    $this->boardPositions,
                    $positionQuery,
                );
                $this->boardPositions->positionItem(
                    $positionQuery->where('project_status', $item->project_status),
                    $item,
                    'project',
                    (int) $validated['position'],
                );

                return $item;
            },
        );

        return response()->json(['project' => $this->payload->project($moved->load(['owner', 'assignee', 'events.user']))]);
    }

    public function handoff(Request $request, $id)
    {
        $user = Auth::guard('api')->user();
        if (! app(AuthorizationService::class)->isSuperAdmin($user)) {
            abort(403, 'Forbidden');
        }
        $this->boardScope->assertActorBrand($user);

        $item = $this->boardPositions->transaction(
            $this->boardScope->brand(),
            function () use ($user, $id): WorkflowItem {
                /** @var WorkflowItem $item */
                $item = $this->scopedQuery($user)->lockForUpdate()->findOrFail($id);

                if ($item->photo_status !== null) {
                    abort(422, 'already_handed_off');
                }

                $brand = BrandRegistry::normalizeId($item->brand);
                if ($brand === null) {
                    abort(404);
                }

                $positionQuery = $this->positionQuery($user, $item->owner_id);
                $this->transitions->applyStatus(
                    $item,
                    'photo',
                    PhotoJobStatus::initial()->value,
                    $user,
                    $this->boardPositions,
                    $positionQuery,
                );
                $this->boardPositions->positionItem(
                    $positionQuery->where('photo_status', $item->photo_status),
                    $item,
                    'photo',
                    null,
                );

                return $item;
            },
        );

        return response()->json([
            'photo_job' => $this->payload->photo($item->load(['owner', 'assignee', 'events.user'])),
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
