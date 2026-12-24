<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\InvoiceSnapshot;
use App\Support\BrandRegistry;
use Carbon\Carbon;

/**
 * Derives the durable `invoiced_at` marker for a legacy closed contract from
 * its existing invoice snapshot (#345/#362/#531). V102 deliberately did not
 * backfill this column; without a targeted per-contract sync at reopen time a
 * later close would create a second order, snapshot and EA income booking.
 */
final class LegacyInvoiceMarkerSyncService
{
    /** @return bool whether the marker was populated from an existing snapshot */
    public function sync(Contract $contract, Carbon $at): bool
    {
        if ($contract->invoiced_at !== null) {
            return false;
        }

        $query = InvoiceSnapshot::query()
            ->where('customer_details->'.InvoiceSnapshot::CONTRACT_ID_KEY, (string) $contract->getKey());
        $brand = BrandRegistry::normalizeId($contract->brand);
        if ($brand !== null) {
            $query->where('brand', $brand);
        }

        $snapshot = $query->orderByDesc('created_at')->first();
        if ($snapshot === null) {
            return false;
        }

        $contract->invoiced_at = $snapshot->created_at ?? $at;
        Contract::query()
            ->whereKey($contract->getKey())
            ->update(['invoiced_at' => $contract->invoiced_at]);

        return true;
    }
}
