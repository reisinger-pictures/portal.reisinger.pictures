<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Requests\StoreActionDraftRequest;
use App\Http\Requests\UpdateActionDraftRequest;
use App\Models\ActionDraft;
use App\Models\User;
use App\Services\ActionDraftService;
use App\Services\AuthorizationService;
use App\Support\BrandRegistry;
use Illuminate\Http\JsonResponse;

/**
 * Management of pre-filled business actions. There is no generic send route:
 * a human performs the action in the domain UI named by `confirmation_url`.
 */
class ActionDraftController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(
        private readonly ActionDraftService $service,
    ) {}

    public function index(): JsonResponse
    {
        $this->authorizeManagement();

        $drafts = ActionDraft::forCurrentBrand()
            ->latest()
            ->get()
            ->map(fn (ActionDraft $draft): array => $this->service->summary($draft))
            ->all();

        return response()->json(['drafts' => $drafts]);
    }

    public function store(StoreActionDraftRequest $request): JsonResponse
    {
        $this->authorizeManagement();

        $draft = $this->service->create($request->validated(), $this->actor());

        return response()->json($this->draftResponse($draft), 201);
    }

    public function show(string $id): JsonResponse
    {
        $this->authorizeManagement();

        return response()->json($this->draftResponse($this->draft($id)));
    }

    public function update(UpdateActionDraftRequest $request, string $id): JsonResponse
    {
        $this->authorizeManagement();
        $draft = $this->draft($id);

        $draft = $this->service->update($draft, $request->validated());

        return response()->json($this->draftResponse($draft));
    }

    public function preview(string $id): JsonResponse
    {
        $this->authorizeManagement();
        $draft = $this->draft($id);

        return response()->json(
            $this->service->preview($draft) + ['confirmation_url' => $this->confirmationUrl($draft)]
        );
    }

    public function destroy(string $id): JsonResponse
    {
        $this->authorizeManagement();
        $draft = $this->draft($id);

        $this->service->delete($draft, $this->actor());

        return response()->json(['success' => true]);
    }

    /** Human confirmation: the action was performed in the domain UI. */
    public function complete(string $id): JsonResponse
    {
        $this->authorizeManagement();
        $draft = $this->service->complete($this->draft($id), $this->actor());

        return response()->json($this->draftResponse($draft));
    }

    /** Human cancellation of a draft that will not be executed. */
    public function cancel(string $id): JsonResponse
    {
        $this->authorizeManagement();
        $draft = $this->service->cancel($this->draft($id), $this->actor());

        return response()->json($this->draftResponse($draft));
    }

    /**
     * Draft payload plus the portal link where a human executes the action.
     *
     * @return array{draft: array<string, mixed>, confirmation_url: string}
     */
    private function draftResponse(ActionDraft $draft): array
    {
        return [
            'draft' => $this->service->full($draft),
            'confirmation_url' => $this->confirmationUrl($draft),
        ];
    }

    private function confirmationUrl(ActionDraft $draft): string
    {
        $base = rtrim((string) config('app.frontend_url'), '/');
        $id = (string) $draft->getKey();
        $payload = is_array($draft->payload) ? $draft->payload : [];
        $target = static fn (string $key): string => isset($payload[$key]) && is_scalar($payload[$key])
            ? trim((string) $payload[$key])
            : '';

        $path = match ($draft->action) {
            ActionDraft::ACTION_QUOTE => $target('order_id') !== ''
                ? '/admin-orders?draft='.rawurlencode($id)
                : null,
            ActionDraft::ACTION_GALLERY_MAIL => $target('gallery_slug') !== ''
                ? '/galleries/'.rawurlencode($target('gallery_slug')).'?mailDraft='.rawurlencode($id)
                : null,
            ActionDraft::ACTION_INVITE => $this->invitePath($target, $id, $target('invite_type')),
            ActionDraft::ACTION_COLLECTIVE_INVOICE => $target('org_id') !== ''
                ? '/orgs/'.rawurlencode($target('org_id')).'?collectiveInvoiceDraft='.rawurlencode($id)
                : null,
            ActionDraft::ACTION_CONTRACT_CLOSE => $target('contract_id') !== ''
                ? '/admin-contracts?closeDraft='.rawurlencode($id)
                : null,
            default => null,
        };

        return $base.($path ?? '/aktionen/'.rawurlencode($id));
    }

    /**
     * A declared `invite_type` selects exactly its own target key; competing
     * keys are rejected on write and must never produce a dead link here.
     * Payloads without a type keep the legacy priority for existing drafts.
     *
     * @param  callable(string): string  $target
     */
    private function invitePath(callable $target, string $id, string $inviteType = ''): string
    {
        $targetKey = match ($inviteType) {
            'gallery' => 'gallery_slug',
            'org' => 'org_id',
            'model' => 'model_email',
            default => null,
        };

        $keys = $targetKey !== null
            ? [$targetKey]
            : ['gallery_slug', 'org_id', 'model_email'];

        foreach ($keys as $key) {
            $value = $target($key);
            if ($value === '') {
                continue;
            }

            return match ($key) {
                'gallery_slug' => '/galleries/'.rawurlencode($value).'?inviteDraft='.rawurlencode($id),
                'org_id' => '/orgs/'.rawurlencode($value).'?inviteDraft='.rawurlencode($id),
                'model_email' => '/admin-models?inviteDraft='.rawurlencode($id),
            };
        }

        return '/aktionen/'.rawurlencode($id);
    }

    private function draft(string $id): ActionDraft
    {
        /** @var ActionDraft $draft */
        $draft = ActionDraft::forCurrentBrand()->findOrFail($id);

        // Defense in depth: brand isolation is already enforced by the scope;
        // a stale or malformed row must still fail closed for a brand-bound
        // actor. Only a trusted null-brand Super-Admin is cross-brand.
        if ($this->isBrandMismatch($this->actor(), $draft)) {
            abort(response()->json(['error' => 'Keine Berechtigung.'], 403));
        }

        return $draft;
    }

    private function actor(): User
    {
        /** @var User $user */
        $user = auth('api')->user();

        return $user;
    }

    private function authorizeManagement(): void
    {
        $user = $this->actor();
        $authorization = app(AuthorizationService::class);

        if ($authorization->isReservedNullBrandActor($user)
            || $authorization->isTransientGuest($user)
            || ! $authorization->isAdmin($user)) {
            abort(response()->json(['error' => 'Keine Berechtigung.'], 403));
        }

        // List/create have no row to compare against: bind the actor to the
        // request's host brand exactly like the management middleware does.
        if (! $authorization->isTrustedCrossBrandActor($user)
            && BrandRegistry::normalizeId($user->brand) !== BrandRegistry::currentIdOrNull()) {
            abort(response()->json(['error' => 'Keine Berechtigung.'], 403));
        }
    }
}
