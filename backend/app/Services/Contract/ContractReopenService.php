<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\User;
use App\Services\ContractAuditService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

/**
 * Reopen a closed, not yet fully signed contract into the draft state (#531).
 *
 * The contract is not published again automatically: staff can edit it like a
 * draft and start a fresh signing phase with "Vertrag jetzt unterzeichnen".
 * `invoiced_at`, `billing_details`, `contract_number`, `resign_deadline_at`
 * and all tokens stay untouched (except that a missing `invoiced_at` on a
 * legacy contract is derived from its existing invoice snapshot). The parties
 * snapshot is cleared so a later close freezes the edited signer fields.
 * Reopening never produces a second invoice or invalidates existing personal
 * links. Signatures are reset because a
 * signature binds to the published content version, which can change in draft.
 */
final class ContractReopenService
{
    public const RESULT_REOPENED = 'reopened';

    public const RESULT_INVALID_STATE = 'invalid_state';

    public const RESULT_FULLY_SIGNED = 'fully_signed';

    public const RESULT_WITHDRAWN = 'withdrawn';

    public const RESULT_CONFLICT = 'conflict';

    public function __construct(
        private ContractAuditService $audit,
        private LegacyInvoiceMarkerSyncService $legacyInvoiceMarkerSync,
    ) {}

    /**
     * @return array{status: string, error: ?string, contract: Contract}
     */
    public function reopen(Contract $contract, User $actor, Request $request): array
    {
        return DB::transaction(function () use ($contract, $actor, $request): array {
            $locked = Contract::query()->whereKey($contract->getKey())->lockForUpdate()->firstOrFail();

            if ($locked->status !== 'closed') {
                return $this->result(
                    self::RESULT_INVALID_STATE,
                    'Nur geschlossene Verträge können wieder geöffnet werden.',
                    $locked,
                );
            }

            // A whole-contract FAGG withdrawal ends the contract (#476).
            if ($locked->isWithdrawn()) {
                return $this->result(
                    self::RESULT_WITHDRAWN,
                    'Dieser Vertrag wurde widerrufen und kann nicht wieder geöffnet werden.',
                    $locked,
                );
            }

            // Final contracts stay final; only a premature close can be undone.
            if ($locked->isFullySigned()) {
                return $this->result(
                    self::RESULT_FULLY_SIGNED,
                    'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht wieder geöffnet werden.',
                    $locked,
                );
            }

            $now = Contract::databaseNow();
            // Claim the lifecycle transition first: signer resets happen only
            // after the conditional update succeeded, never on a conflict path.
            $affected = Contract::query()
                ->whereKey($locked->getKey())
                ->where('status', 'closed')
                ->update([
                    'status' => 'draft',
                    'parties_snapshot' => null,
                    'updated_at' => $now,
                ]);

            if ($affected !== 1) {
                return $this->result(
                    self::RESULT_CONFLICT,
                    'Der Vertrag wurde zwischenzeitlich geändert. Bitte erneut versuchen.',
                    $locked->fresh() ?? $locked,
                );
            }

            $resetSignerCount = ContractSigner::query()
                ->where('contract_id', $locked->getKey())
                ->where('status', 'signed')
                ->update([
                    'status' => 'joined',
                    'signed_at' => null,
                    'updated_at' => $now,
                ]);

            // A legacy closed contract closed before V102 has no `invoiced_at`
            // marker but may already have an invoice snapshot. Derive the
            // marker here so a later close never double-invoices it.
            $legacyInvoiceMarkerSynced = $this->legacyInvoiceMarkerSync->sync($locked, $now);

            $locked->status = 'draft';
            $locked->parties_snapshot = null;
            $locked->updated_at = $now;

            $this->audit->log($locked->getKey(), null, 'reopened', $request, [
                'actor_id' => $actor->getKey(),
                'actor_email' => $actor->email,
                'previous_status' => 'closed',
                'reset_signer_count' => $resetSignerCount,
                'legacy_invoice_marker_synced' => $legacyInvoiceMarkerSynced,
                'reopened_at' => $now->toIso8601String(),
            ]);

            return $this->result(self::RESULT_REOPENED, null, $locked->load('signers'));
        }, 3);
    }

    /**
     * @return array{status: string, error: ?string, contract: Contract}
     */
    private function result(string $status, ?string $error, Contract $contract): array
    {
        return ['status' => $status, 'error' => $error, 'contract' => $contract];
    }
}
