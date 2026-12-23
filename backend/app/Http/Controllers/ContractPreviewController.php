<?php

namespace App\Http\Controllers;

use App\Http\Controllers\Concerns\EnforcesBrandIsolation;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\Contract\ContractSignContentService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use InvalidArgumentException;

/**
 * Read-only staff preview of the signer-facing contract page (before sending).
 *
 * The preview is isolated from the public signing flow: it needs no join
 * token, creates no invitations, changes no status and writes no audit row.
 * It returns the same payload shape as the public content endpoint, built by
 * the same service, but for an in-memory signer context - never a personal
 * token or other credential.
 */
class ContractPreviewController extends Controller
{
    use EnforcesBrandIsolation;

    public function __construct(private ContractSignContentService $signContent) {}

    public function preview(Request $request, $id): JsonResponse
    {
        $contract = Contract::with(['signers', 'identityDocumentSource.modelProfile'])->findOrFail($id);

        // A foreign brand is indistinguishable from a missing contract, and a
        // template has no customer-facing contract page.
        if ($this->isBrandMismatch($request->user(), $contract) || $contract->type !== 'contract') {
            return response()->json(['error' => 'Nicht gefunden'], 404);
        }

        // The first customer party is the real customer context. Without one,
        // a synthetic, never-persisted signer shows the page a customer would
        // see; no deadline or availability error is returned for a preview.
        $signer = $contract->billingRecipientSigner() ?? $this->previewSigner($contract);

        try {
            $payload = $this->signContent->payload($contract, $signer);
        } catch (InvalidArgumentException) {
            return response()->json(['error' => 'Der Vertragsbetrag ist ungültig.'], 422);
        }

        return response()->json($payload);
    }

    /**
     * In-memory stand-in for a contract without a customer party. It is never
     * saved (no id, no personal token) and exists only for this response.
     */
    private function previewSigner(Contract $contract): ContractSigner
    {
        $signer = new ContractSigner([
            'name' => 'Vorschau',
            'email' => null,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
        ]);
        $signer->setRelation('contract', $contract);

        return $signer;
    }
}
