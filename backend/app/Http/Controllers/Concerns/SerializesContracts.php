<?php

namespace App\Http\Controllers\Concerns;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\ContractPricingService;

/**
 * Shared read model for management contract responses.
 *
 * The pricing service stays the single source of truth for the normalized
 * snapshot and the authoritative total; both the original controller and the
 * draft-document endpoints must return the exact same shape.
 */
trait SerializesContracts
{
    protected ContractPricingService $contractPricingService;

    /**
     * Serialize the same normalized snapshot used by the signer and invoice
     * paths, including the authoritative cents total for management clients.
     *
     * @return array<string, mixed>
     */
    protected function serializeContract(Contract $contract): array
    {
        $snapshot = $this->contractPricingService->normalizeSnapshot(
            $contract->items,
            $contract->discounts,
        );

        $data = $contract->toArray();
        $data['items'] = $snapshot['items'];
        $data['discounts'] = $snapshot['discounts'];
        $data['total'] = $this->contractPricingService->processLines($snapshot['lines'])['total'];
        // Agents hand this link to the human who reviews and executes the
        // contract in the portal; it opens the editor prefilled with this row.
        $data['portal_url'] = rtrim((string) config('app.frontend_url'), '/')
            .'/admin-contracts?contract='.rawurlencode((string) $contract->getKey());
        // Explicit ISO-8601 for the deadline the UI displays. The contract row
        // itself remains the authority; this is a read model only.
        $data['resign_deadline_at'] = $contract->resign_deadline_at?->toIso8601String();
        // Explicit boolean for the management editor (#467): rows created
        // before V107 carry the DB default, never null in this read model.
        $data['is_consumer_contract'] = (bool) $contract->is_consumer_contract;

        // Staff-chosen takeover source (#351): presence flags only, never the
        // encrypted path. The signer still needs a fresh OCR check on takeover.
        $source = $contract->identityDocumentSource;
        $data['identity_document_source'] = $source === null ? null : [
            'customer_id' => $source->getKey(),
            'name' => $source->name ?? $source->company,
            'company' => $source->company,
            'is_model' => (bool) $source->is_model,
            'has_identity_document' => $source->hasIdentityDocument(),
            'has_model_age_proof' => $source->hasModelAgeProof(),
        ];

        $identityService = app(ContractIdentityVerificationService::class);
        $data['signers'] = $contract->relationLoaded('signers')
            ? array_map(
                static fn (ContractSigner $signer): array => array_merge(
                    $signer->toArray(),
                    $identityService->identitySummary($signer),
                ),
                $contract->getRelation('signers')->all(),
            )
            : [];

        return $data;
    }
}
