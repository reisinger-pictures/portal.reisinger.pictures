<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Http\Requests\StoreContractSignerRequest;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\User;
use App\Services\Contract\ContractPartyService;
use App\Support\BrandRegistry;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

/**
 * Staff-side signer management. A signer is created from a CRM customer, from
 * the authenticated staff user, or read back as a personal link; no mail or
 * notification is sent from these endpoints.
 */
class ContractSignerController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(private readonly ContractPartyService $parties) {}

    public function store(StoreContractSignerRequest $request, $id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);
        $validated = $request->validated();

        $customer = Customer::query()
            ->where('brand', BrandRegistry::normalizeId($contract->brand) ?? BrandRegistry::currentOrDefault()->value)
            ->whereKey($validated['customer_id'])
            ->firstOrFail();

        return $this->respond($this->parties->addSigner(
            $contract,
            (string) $customer->name,
            (string) $customer->email,
            array_values(array_unique($validated['roles'])),
        ));
    }

    /**
     * Add the authenticated staff user as a signer. The role is resolved
     * automatically: an existing studio role wins, otherwise the canonical
     * "Fotograf" role is appended to the contract.
     */
    public function storeSelf(Request $request, $id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);
        $user = $request->user('api');

        if (! $user instanceof User) {
            return response()->json(['error' => 'Nicht angemeldet.'], 401);
        }

        return $this->respond($this->parties->addStudioSigner($contract, $user));
    }

    /**
     * Return the personal signing link of one signer. This is a credential
     * disclosure and therefore restricted to the super-admin management group;
     * the link is never logged or written to an audit row.
     */
    public function link(Request $request, $id, $signer_id): JsonResponse
    {
        $contract = $this->brandedContract($request, $id);

        if (! is_string($signer_id) || ! Str::isUuid($signer_id)) {
            abort(404);
        }

        $signer = ContractSigner::query()
            ->where('contract_id', $contract->getKey())
            ->whereKey($signer_id)
            ->firstOrFail();

        return response()->json([
            'success' => true,
            'signer_id' => $signer->getKey(),
            'sign_link' => $this->parties->link($contract, $signer),
        ]);
    }

    private function brandedContract(Request $request, $id): Contract
    {
        // A non-UUID id would reach the uuid column and turn into a database
        // error on PostgreSQL; the resource simply does not exist.
        if (! is_string($id) || ! Str::isUuid($id)) {
            abort(404);
        }

        $contract = Contract::findOrFail($id);

        if ($this->isBrandMismatch($request->user('api'), $contract)) {
            abort(response()->json(['error' => 'Forbidden (Brand Isolation)'], 403));
        }

        return $contract;
    }

    /**
     * @param  array{status: int, error: ?string, signer?: ContractSigner, contract?: Contract}  $result
     */
    private function respond(array $result): JsonResponse
    {
        if (($result['status'] ?? 500) !== 201) {
            return response()->json([
                'error' => $result['error'] ?? 'Der Unterzeichner konnte nicht angelegt werden.',
            ], (int) ($result['status'] ?? 500));
        }

        /** @var ContractSigner $signer */
        $signer = $result['signer'];
        /** @var Contract $contract */
        $contract = $result['contract'];

        return response()->json([
            'success' => true,
            'signer' => [
                'id' => $signer->getKey(),
                'contract_id' => $signer->contract_id,
                'name' => $signer->name,
                'email' => $signer->email,
                'roles' => $signer->roles,
                'status' => $signer->status,
                'created_at' => $signer->created_at?->toIso8601String(),
            ],
            'sign_link' => $this->parties->link($contract, $signer),
        ], 201);
    }
}
