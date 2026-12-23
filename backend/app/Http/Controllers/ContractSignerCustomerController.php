<?php

declare(strict_types=1);

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Requests\SaveContractSignerCustomerRequest;
use App\Http\Resources\CustomerResource;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\AuthorizationService;
use App\Services\Contract\ContractIdentityCustomerService;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Str;

/**
 * Management endpoint for #522: save a signer's verified identity document on
 * a CRM customer (find-or-create) so it can be reused for later contracts.
 * Super-admin only, brand-isolated like the other contract management routes;
 * the public sign page never offers this.
 */
class ContractSignerCustomerController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(
        private readonly ContractIdentityCustomerService $customerIdentity,
        private readonly AuthorizationService $authorizationService,
    ) {}

    public function save(
        SaveContractSignerCustomerRequest $request,
        string $contract,
        string $signer,
    ): JsonResponse {
        $user = $request->user('api');
        if ($user === null) {
            return response()->json(['error' => 'Unauthenticated'], 401);
        }

        if (! $this->authorizationService->isSuperAdmin($user)) {
            return response()->json(['error' => 'Zutritt verweigert. Keine ausreichenden Berechtigungen.'], 403);
        }

        // A non-UUID value would reach the uuid column and turn into a database
        // error on PostgreSQL; the resource simply does not exist.
        if (! Str::isUuid($contract)) {
            abort(404);
        }

        $contractModel = Contract::query()->findOrFail($contract);
        if ($this->isBrandMismatch($user, $contractModel)) {
            return response()->json(['error' => 'Forbidden (Brand Isolation)'], 403);
        }

        if (! Str::isUuid($signer)) {
            abort(404);
        }

        $signerModel = ContractSigner::query()
            ->whereKey($signer)
            ->where('contract_id', $contractModel->getKey())
            ->first();

        if ($signerModel === null) {
            return response()->json(['error' => 'Unterzeichner nicht gefunden.'], 404);
        }

        // Identity documents belong to customer parties; the studio party has
        // its own account and must never be linked as a CRM customer here.
        if (! $signerModel->isCustomerParty()) {
            return response()->json([
                'error' => 'Nur Kundenparteien können einen Ausweis beim Kunden speichern.',
                'reason' => ContractIdentityCustomerService::RESULT_NOT_CUSTOMER_PARTY,
            ], 422);
        }

        $validated = $request->validated();
        if (! (bool) $validated['save']) {
            return response()->json([
                'error' => 'Nur mit gesetztem „Kunde speichern" wird der Kunde gespeichert.',
            ], 422);
        }

        $result = $this->customerIdentity->save($contractModel, $signerModel, $validated, $user, $request);

        if ($result['status'] !== ContractIdentityCustomerService::RESULT_SAVED) {
            $body = ['error' => $result['error'], 'reason' => $result['status']];
            if ($result['confirmation'] !== null) {
                $body['confirmation'] = $result['confirmation'];
            }
            if ($result['existing_document'] !== null) {
                $body['existing_document'] = $result['existing_document'];
            }
            if ($result['duplicates'] !== []) {
                $body['duplicates'] = $result['duplicates'];
            }

            return response()->json($body, 422);
        }

        return response()->json([
            'success' => true,
            'signer_id' => $signerModel->getKey(),
            'customer' => new CustomerResource($result['customer']),
            'created' => $result['created'],
            'duplicate_warning' => $result['duplicate_warning'],
            'document' => $result['document'],
        ]);
    }
}
