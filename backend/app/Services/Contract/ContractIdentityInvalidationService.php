<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Mail\ContractResignRequestMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\InvoiceSnapshot;
use App\Models\User;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;

/**
 * Authoritative invalidation of a signer's identity document (#345).
 *
 * Everything lives in one transaction on the locked contract and signer rows:
 * the reopen, the 48-hour deadline, the document invalidation, both audit
 * entries and the single German re-sign mail. No new personal token, join
 * token or content version is issued, and no invoice or closure mail is sent.
 */
final class ContractIdentityInvalidationService
{
    public const RESIGN_HOURS = 48;

    public const REASON_DOCUMENT_INCORRECT = 'document_incorrect';

    public const REASON_AGE_PROOF_INCORRECT = 'age_proof_incorrect';

    /** @var list<string> */
    public const REASONS = [self::REASON_DOCUMENT_INCORRECT, self::REASON_AGE_PROOF_INCORRECT];

    public const RESULT_INVALIDATED = 'invalidated';

    public const RESULT_NOT_REQUIRED = 'not_required';

    public const RESULT_NO_DOCUMENT = 'no_document';

    public const RESULT_ALREADY_SIGNED = 'already_signed';

    public const RESULT_ALREADY_INVALIDATED = 'already_invalidated';

    public const RESULT_INVALID_STATE = 'invalid_state';

    /**
     * @return array{
     *     status: string,
     *     error: ?string,
     *     deadline: ?Carbon,
     *     document_ids: list<int>,
     *     restart: bool
     * }
     */
    public function invalidate(
        Contract $contract,
        ContractSigner $signer,
        string $reasonCode,
        string $reasonText,
        bool $restart,
        User $actor,
        Request $request,
    ): array {
        return DB::transaction(function () use ($contract, $signer, $reasonCode, $reasonText, $restart, $actor, $request): array {
            $lockedContract = Contract::query()
                ->whereKey($contract->getKey())
                ->lockForUpdate()
                ->firstOrFail();
            $lockedSigner = ContractSigner::query()
                ->whereKey($signer->getKey())
                ->where('contract_id', $lockedContract->getKey())
                ->lockForUpdate()
                ->first();

            if ($lockedSigner === null) {
                return $this->result(self::RESULT_NO_DOCUMENT);
            }

            if (! (bool) $lockedContract->identity_document_required) {
                return $this->result(self::RESULT_NOT_REQUIRED);
            }

            // #362: a closed contract is reopened by any invalidation (decision
            // 8 in #342), even when the signer already signed the current
            // cycle. The guard only protects a still-running window inside an
            // active contract from being restarted after the signer signed.
            if ($restart && $lockedSigner->status === 'signed' && $lockedContract->status !== 'closed') {
                return $this->result(self::RESULT_ALREADY_SIGNED);
            }

            if (! in_array($lockedContract->status, ['active', 'closed'], true)) {
                return $this->result(self::RESULT_INVALID_STATE);
            }

            $now = Contract::databaseNow();
            $brand = BrandRegistry::normalizeId($lockedContract->brand);

            $documentQuery = ContractIdentityDocument::query()
                ->where('contract_id', $lockedContract->getKey())
                ->where('contract_signer_id', $lockedSigner->getKey())
                ->where('status', 'verified')
                ->whereNull('invalidated_at')
                ->lockForUpdate();
            if ($brand !== null) {
                $documentQuery->where('brand', $brand);
            }

            /** @var list<ContractIdentityDocument> $documents */
            $documents = $documentQuery->get()->all();
            $hadInvalidations = ContractIdentityDocument::query()
                ->where('contract_id', $lockedContract->getKey())
                ->where('contract_signer_id', $lockedSigner->getKey())
                ->whereNotNull('invalidated_at')
                ->exists();

            $previousDeadline = $lockedContract->resign_deadline_at?->copy();

            if ($documents === [] && ! $hadInvalidations) {
                // No verified document exists to invalidate at all.
                return $this->result(self::RESULT_NO_DOCUMENT);
            }

            if ($documents === [] && ! $restart) {
                // Everything was invalidated already. A plain repeat must not
                // duplicate the audit trail or mail; only an explicit restart
                // extends the running window.
                return $this->result(self::RESULT_ALREADY_INVALIDATED, $previousDeadline);
            }

            $documentIds = array_map(
                static fn (ContractIdentityDocument $document): int => (int) $document->getKey(),
                $documents,
            );
            $deadline = $now->copy()->addHours(self::RESIGN_HOURS);
            // A later running window (for example from a content edit, #506)
            // is never shortened by an identity invalidation.
            if ($previousDeadline !== null && $previousDeadline->greaterThan($deadline)) {
                $deadline = $previousDeadline;
            }
            // Only an existing window can be restarted: an explicit `restart`
            // on the first invalidation starts the deadline but is not an
            // audit-visible restart of a previous one. A new document inside a
            // running window restarts it because the signer gets a fresh
            // 48-hour envelope for that document.
            $restarted = $previousDeadline !== null && ($restart || $documents !== []);

            if ($documents !== []) {
                // Known retention limitation (#522): a copy saved on a CRM
                // customer is deliberate long-term reuse data and is NOT
                // invalidated here. Invalidation only governs the contract
                // document; the customer copy follows the CRM customer's
                // lifecycle (CustomerObserver removes it on deletion). The
                // owner decision for #522 does not cover changing that.
                ContractIdentityDocument::query()
                    ->whereIn('id', $documentIds)
                    ->update([
                        'invalidated_at' => $now,
                        'invalidated_by' => $actor->getKey(),
                        'invalidated_reason' => $reasonCode,
                        'updated_at' => $now,
                    ]);
            }

            ContractSigner::query()
                ->whereKey($lockedSigner->getKey())
                ->update([
                    'status' => 'joined',
                    'signed_at' => null,
                    'updated_at' => $now,
                ]);

            // A contract closed before V102 has no invoiced_at marker. Pull it
            // from the existing snapshot before reopening so a later close
            // cannot invoice the same contract twice. This is a targeted,
            // per-contract read at reopen time — never a global backfill.
            $this->syncLegacyInvoiceMarker($lockedContract, $now);

            $lockedContract->status = 'active';
            $lockedContract->resign_deadline_at = $deadline;
            $lockedContract->updated_at = $now;
            Contract::query()
                ->whereKey($lockedContract->getKey())
                ->update([
                    'status' => 'active',
                    'resign_deadline_at' => $deadline,
                    'updated_at' => $now,
                ]);

            if ($documents !== []) {
                ContractAuditLog::create([
                    'contract_id' => $lockedContract->getKey(),
                    'contract_signer_id' => $lockedSigner->getKey(),
                    'action' => 'identity_invalidated',
                    'ip_address' => $request->ip(),
                    'user_agent' => $request->userAgent(),
                    'details' => [
                        'actor_id' => $actor->getKey(),
                        'actor_email' => $actor->email,
                        'reason_code' => $reasonCode,
                        'reason_text' => $reasonText,
                        'document_ids' => $documentIds,
                        'invalidated_at' => $now->toIso8601String(),
                    ],
                ]);
            }

            if ($restarted) {
                ContractAuditLog::create([
                    'contract_id' => $lockedContract->getKey(),
                    'contract_signer_id' => $lockedSigner->getKey(),
                    'action' => 'resign_deadline_restarted',
                    'ip_address' => $request->ip(),
                    'user_agent' => $request->userAgent(),
                    'details' => [
                        'actor_id' => $actor->getKey(),
                        'actor_email' => $actor->email,
                        'reason_code' => $reasonCode,
                        'reason_text' => $reasonText,
                        'previous_deadline_at' => $previousDeadline?->toIso8601String(),
                        'new_deadline_at' => $deadline->toIso8601String(),
                    ],
                ]);
            }

            $lockedSigner->status = 'joined';
            $lockedSigner->signed_at = null;
            // The mailable is queueable, so Mail::send() enqueues it on the
            // active queue. With the production database queue the insert is
            // part of this transaction; a rollback cannot leave a re-sign
            // request for an invalidation that never happened. A party without
            // e-mail delivery (including link-only parties with a stored CRM
            // address) has no mail channel; the portal still shows the re-sign
            // state.
            if ($lockedSigner->shouldReceiveMail()) {
                Mail::to($lockedSigner->email)->send(
                    new ContractResignRequestMail($lockedContract, $lockedSigner, $deadline),
                );
            }

            return [
                'status' => self::RESULT_INVALIDATED,
                'error' => null,
                'deadline' => $deadline,
                'document_ids' => $documentIds,
                'restart' => $restarted,
            ];
        });
    }

    /** @return array{status: string, error: ?string, deadline: ?Carbon, document_ids: list<int>, restart: bool} */
    private function result(string $status, ?Carbon $deadline = null): array
    {
        return [
            'status' => $status,
            'error' => match ($status) {
                self::RESULT_NOT_REQUIRED => 'Für diesen Vertrag ist kein Ausweisdokument erforderlich.',
                self::RESULT_ALREADY_SIGNED => 'Der Unterzeichner hat bereits erneut unterschrieben. Die Frist kann nicht neu gestartet werden.',
                self::RESULT_ALREADY_INVALIDATED => 'Das Ausweisdokument ist bereits für ungültig erklärt. Nutzen Sie „Frist neu starten", um die Frist zu verlängern.',
                self::RESULT_NO_DOCUMENT => 'Für diesen Unterzeichner liegt kein gültiges Ausweisdokument vor.',
                self::RESULT_INVALID_STATE => 'Für diesen Vertrag kann die Wiederunterschrift nicht gestartet werden.',
                default => 'Das Ausweisdokument konnte nicht für ungültig erklärt werden.',
            },
            'deadline' => $deadline,
            'document_ids' => [],
            'restart' => false,
        ];
    }

    private function syncLegacyInvoiceMarker(Contract $contract, Carbon $at): void
    {
        if ($contract->invoiced_at !== null) {
            return;
        }

        $query = InvoiceSnapshot::query()
            ->where('customer_details->'.InvoiceSnapshot::CONTRACT_ID_KEY, (string) $contract->getKey());
        $brand = BrandRegistry::normalizeId($contract->brand);
        if ($brand !== null) {
            $query->where('brand', $brand);
        }

        $snapshot = $query->orderByDesc('created_at')->first();
        if ($snapshot === null) {
            return;
        }

        $contract->invoiced_at = $snapshot->created_at ?? $at;
        Contract::query()
            ->whereKey($contract->getKey())
            ->update(['invoiced_at' => $contract->invoiced_at]);
    }
}
