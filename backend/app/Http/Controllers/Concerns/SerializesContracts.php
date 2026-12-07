<?php

namespace App\Http\Controllers\Concerns;

use App\Models\Contract;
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

        return $data;
    }
}
