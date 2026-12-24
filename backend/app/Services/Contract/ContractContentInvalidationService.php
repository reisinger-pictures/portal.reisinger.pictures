<?php

namespace App\Services\Contract;

use App\Mail\ContractResignRequestMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use Carbon\CarbonInterface;
use Illuminate\Http\Request;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Mail;

/**
 * Handles the consequence of editing a contract that already has signatures.
 *
 * A signature binds to the content version the signer saw. Changing that
 * content therefore discards the existing signatures: every signed party goes
 * back to `joined`, the contract gets a 48-hour re-sign window (the same
 * envelope as identity invalidation, #345) and each party is asked to re-sign
 * the current version. The historic `signed` audit rows stay untouched.
 */
class ContractContentInvalidationService
{
    public const RESIGN_HOURS = 48;

    /**
     * @return array{signed: int, deadline: ?CarbonInterface}
     */
    public function invalidateForContentChange(Contract $contract, Request $request): array
    {
        $now = Contract::databaseNow();

        /** @var Collection<int, ContractSigner> $signers */
        $signers = ContractSigner::query()
            ->where('contract_id', $contract->getKey())
            ->lockForUpdate()
            ->get();

        $signed = $signers->where('status', 'signed')->values();
        // A party already waiting for the previous edit keeps waiting for the
        // current one: their window is extended and they are told again, even
        // when nobody is signed any more.
        $pending = $signers
            ->filter(static fn (ContractSigner $signer): bool => $signer->status !== 'signed'
                && $signer->hasPendingContentResign())
            ->values();
        $targets = $signed->concat($pending)->values();

        if ($targets->isEmpty()) {
            return ['signed' => 0, 'deadline' => null];
        }

        $previousDeadline = $contract->resign_deadline_at?->copy();
        $deadline = $now->copy()->addHours(self::RESIGN_HOURS);
        // Never shorten a running window: a later deadline keeps its value.
        if ($previousDeadline !== null && $previousDeadline->greaterThan($deadline)) {
            $deadline = $previousDeadline;
        }

        if ($signed->isNotEmpty()) {
            ContractSigner::query()
                ->whereIn('id', $signed->pluck('id')->all())
                ->update([
                    'status' => 'joined',
                    'signed_at' => null,
                    'updated_at' => $now,
                ]);
        }

        $contract->resign_deadline_at = $deadline;
        $contract->updated_at = $now;
        Contract::query()
            ->whereKey($contract->getKey())
            ->update([
                'resign_deadline_at' => $deadline,
                'updated_at' => $now,
            ]);

        foreach ($targets as $signer) {
            ContractAuditLog::create([
                'contract_id' => $contract->getKey(),
                'contract_signer_id' => $signer->getKey(),
                'action' => 'resign_deadline_restarted',
                'ip_address' => $request->ip(),
                'user_agent' => $request->userAgent(),
                'details' => [
                    'reason_code' => 'content_changed',
                    'actor_id' => $request->user('api')?->getKey(),
                    'previous_deadline_at' => $previousDeadline?->toIso8601String(),
                    'new_deadline_at' => $deadline->toIso8601String(),
                ],
            ]);

            // Queueable mailable: with the production database queue the row
            // is part of the edit transaction, so a rollback cannot announce
            // an invalidation that never happened. A party without e-mail
            // delivery (including link-only parties with a stored address)
            // still sees the re-sign state in the portal, but has no mail
            // channel.
            if ($signer->shouldReceiveMail()) {
                Mail::to($signer->email)->send(
                    new ContractResignRequestMail($contract, $signer, $deadline, 'content_changed'),
                );
            }
        }

        return ['signed' => $signed->count(), 'deadline' => $deadline];
    }
}
