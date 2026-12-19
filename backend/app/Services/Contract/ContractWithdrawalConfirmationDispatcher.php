<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Mail\ContractWithdrawalConfirmationMail;
use App\Models\ContractWithdrawalRequest;
use Illuminate\Support\Facades\Mail;
use Throwable;

/**
 * Queues one durable receipt per withdrawal request.
 *
 * A short reservation prevents concurrent retries from dispatching duplicate
 * receipts. Failed queue dispatches and terminally failed mail jobs release the
 * reservation so a consumer retry or an administrator can queue the receipt
 * again. The database queue itself remains the durable delivery work item.
 */
final class ContractWithdrawalConfirmationDispatcher
{
    private const RESERVATION_MINUTES = 15;

    public function queue(ContractWithdrawalRequest $withdrawal, bool $force = false): bool
    {
        $now = now();
        $staleBefore = $now->copy()->subMinutes(self::RESERVATION_MINUTES);

        $query = ContractWithdrawalRequest::query()
            ->whereKey($withdrawal->getKey());

        if (! $force) {
            $query->whereNull('confirmation_sent_at');
        }

        $reserved = $query
            ->where(function ($query) use ($staleBefore): void {
                $query->whereNull('confirmation_queued_at')
                    ->orWhere('confirmation_queued_at', '<', $staleBefore);
            })
            ->update([
                'confirmation_queued_at' => $now,
                'updated_at' => $now,
            ]);

        if ($reserved !== 1) {
            return false;
        }

        try {
            $fresh = $withdrawal->fresh() ?? $withdrawal;
            Mail::to((string) $fresh->consumer_email)
                ->queue(new ContractWithdrawalConfirmationMail($fresh));
        } catch (Throwable $exception) {
            ContractWithdrawalRequest::query()
                ->whereKey($withdrawal->getKey())
                ->where('confirmation_queued_at', $now)
                ->update([
                    'confirmation_queued_at' => null,
                    'updated_at' => now(),
                ]);

            throw $exception;
        }

        return true;
    }
}
