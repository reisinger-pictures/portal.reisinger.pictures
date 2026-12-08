<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Requests\InvalidateContractIdentityRequest;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\AuthorizationService;
use App\Services\Contract\ContractIdentityInvalidationService;
use Illuminate\Http\JsonResponse;

/**
 * Management endpoint that invalidates a signer's identity document and
 * starts the 48-hour re-sign window on the same personal link (#345).
 */
class ContractIdentityInvalidationController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(
        private ContractIdentityInvalidationService $invalidationService,
        private AuthorizationService $authorizationService,
    ) {}

    public function invalidate(
        InvalidateContractIdentityRequest $request,
        string $contract,
        string $signer,
    ): JsonResponse {
        $user = $request->user('api');
        if ($user === null) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }

        if (! $this->authorizationService->isAdmin($user) && ! $this->authorizationService->isSuperAdmin($user)) {
            return response()->json(['error' => 'Zutritt verweigert. Keine ausreichenden Berechtigungen.'], 403);
        }

        $contractModel = Contract::query()->findOrFail($contract);
        if ($this->isBrandMismatch($user, $contractModel)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        $signerModel = ContractSigner::query()
            ->whereKey($signer)
            ->where('contract_id', $contractModel->getKey())
            ->first();

        if ($signerModel === null) {
            return response()->json(['error' => 'Unterzeichner nicht gefunden.'], 404);
        }

        $validated = $request->validated();
        $result = $this->invalidationService->invalidate(
            $contractModel,
            $signerModel,
            (string) $validated['reason_code'],
            (string) $validated['reason_text'],
            (bool) ($validated['restart'] ?? false),
            $user,
            $request,
        );

        if ($result['status'] !== ContractIdentityInvalidationService::RESULT_INVALIDATED) {
            return response()->json([
                'error' => $result['error'],
                'status' => $result['status'],
                'resign_deadline_at' => $result['deadline']?->toIso8601String(),
            ], 422);
        }

        return response()->json([
            'success' => true,
            'resign_deadline_at' => $result['deadline']?->toIso8601String(),
            'document_ids' => $result['document_ids'],
            'restart' => $result['restart'],
        ]);
    }
}
