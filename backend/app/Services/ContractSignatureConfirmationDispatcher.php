<?php

declare(strict_types=1);

namespace App\Services;

use App\Mail\ContractSignatureConfirmationMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use RuntimeException;

/**
 * Enqueues the consumer's post-signature documents in the signature transaction.
 */
class ContractSignatureConfirmationDispatcher
{
    public function queue(Contract $contract, ContractSigner $signer): void
    {
        if (! $this->usesTransactionalQueue()) {
            DB::afterCommit(function () use ($contract, $signer): void {
                $this->queueSigner($contract, $signer);
            });

            return;
        }

        $this->queueSigner($contract, $signer);
    }

    protected function queueSigner(Contract $contract, ContractSigner $signer): void
    {
        // A party without e-mail delivery (including link-only parties with a
        // stored CRM address) still signs through the personal link, but there
        // is no recipient for the post-signature documents.
        if (! $signer->shouldReceiveMail()) {
            return;
        }

        Mail::to((string) $signer->email)
            ->queue(new ContractSignatureConfirmationMail($contract, $signer, (int) $contract->content_version));
    }

    private function usesTransactionalQueue(): bool
    {
        $queueConnection = config('queue.connections.database.connection');
        $databaseConnection = config('database.default');
        $transactional = config('queue.default') === 'database'
            && config('queue.connections.database.driver') === 'database'
            && is_string($queueConnection)
            && $queueConnection !== ''
            && $queueConnection === $databaseConnection
            && config('queue.connections.database.after_commit') === false;

        if (! $transactional) {
            if (app()->environment(['local', 'testing'])) {
                return false;
            }

            throw new RuntimeException(
                'Contract signature confirmation requires the transactional database queue outside local test environments.',
            );
        }

        return true;
    }
}
