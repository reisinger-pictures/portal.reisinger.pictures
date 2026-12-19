<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\ContractNumberSequence;
use Carbon\CarbonInterface;
use Illuminate\Support\Facades\DB;

/**
 * Per-brand, per-year contract numbers.
 *
 * Allocation is a single locked row update, so two concurrent opens cannot
 * receive the same number. The number is a human reference for the public
 * withdrawal lookup; it is never an authorization token.
 */
final class ContractNumberService
{
    public function allocate(string $brand, ?CarbonInterface $now = null): string
    {
        $year = (int) ($now ?? now())->timezone('Europe/Vienna')->format('Y');

        return DB::transaction(function () use ($brand, $year): string {
            $timestamp = now();

            ContractNumberSequence::query()->insertOrIgnore([
                'brand' => $brand,
                'year' => $year,
                'current_value' => 0,
                'created_at' => $timestamp,
                'updated_at' => $timestamp,
            ]);

            $row = ContractNumberSequence::query()
                ->where('brand', $brand)
                ->where('year', $year)
                ->lockForUpdate()
                ->first();

            $next = (int) ($row->current_value ?? 0) + 1;

            ContractNumberSequence::query()
                ->where('brand', $brand)
                ->where('year', $year)
                ->update(['current_value' => $next, 'updated_at' => $timestamp]);

            return sprintf('%d-%04d', $year, $next);
        }, 3);
    }
}
