<?php

namespace App\Http\Controllers\Concerns;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractPricingService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;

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

    protected ContractIdentityVerificationService $identityVerificationService;

    protected WithdrawalPeriodService $withdrawalPeriodService;

    protected WithdrawalInstructionService $withdrawalInstructionService;

    /** @var array<string, bool> */
    private array $withdrawalInstructionIncompleteByBrand = [];

    /**
     * Relations consumed by the shared management read model. The identity
     * documents are eager loaded with the metadata columns the summary needs,
     * so serializing many signers stays query-count independent.
     *
     * @return array<int|string, mixed>
     */
    protected function contractReadRelations(): array
    {
        return [
            'signers.auditLogs' => static fn ($query) => $query->whereIn('action', ['signed', 'resign_deadline_restarted']),
            'signers.identityDocuments' => static fn ($query) => $query->select(
                'id',
                'contract_signer_id',
                'brand',
                'status',
                'checked_at',
                'invalidated_at',
            ),
            'withdrawalRequests' => static fn ($query) => $query->select(
                'id',
                'contract_id',
                'contract_signer_id',
                'status',
                'received_at',
            ),
        ];
    }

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

        // Attributes only: eager-loaded helper relations (for example the
        // withdrawal requests used for the per-signer status below) are never
        // serialized implicitly. Relations are emitted explicitly here.
        $data = $contract->attributesToArray();
        // The frozen statutory texts belong to the signer/PDF/withdrawal
        // surfaces, not to the management list/editor read model. Omitting
        // them keeps unpaginated contract lists free of the V108 longTexts.
        unset($data['withdrawal_instruction_text'], $data['withdrawal_model_form_text']);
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
        // Austrian FAGG read model (V108). The classification is resolved so a
        // pre-V108 row with only the legacy boolean still reports a value; the
        // compatibility boolean is always derived from it.
        $classification = ContractLegalClassification::resolve(
            $contract->legal_classification,
            (bool) $contract->is_consumer_contract,
        );
        $data['legal_classification'] = $classification;
        $data['is_consumer_contract'] = ContractLegalClassification::isConsumer($classification);
        $data['withdrawal_exclusion_basis'] = $contract->withdrawal_exclusion_basis;
        $data['contract_number'] = $contract->contract_number;
        $data['withdrawal_instruction_version'] = $contract->withdrawal_instruction_version;
        $data['withdrawal_instruction_delivered_at'] = $contract->withdrawal_instruction_delivered_at?->toIso8601String();

        // Contract-level FAGG state (#476, option 2): one declaration ends the
        // contract as a whole. Derived from the legal record rows - never a
        // second status column - and part of this super-admin read model only.
        $withdrawalRequests = $contract->relationLoaded('withdrawalRequests')
            ? $contract->getRelation('withdrawalRequests')
            : $contract->withdrawalRequests()->get(['id', 'contract_id', 'contract_signer_id', 'status', 'received_at']);
        $withdrawalReceivedAt = $withdrawalRequests
            ->pluck('received_at')
            ->filter()
            ->min();
        $data['withdrawal'] = [
            'received_at' => $withdrawalReceivedAt?->toIso8601String(),
            'request_count' => $withdrawalRequests->count(),
        ];

        $brand = BrandRegistry::resolveFromContract($contract)->value;
        $brandConfig = BrandRegistry::configForBrand($brand) ?? BrandRegistry::configOrDefault();
        if (! array_key_exists($brand, $this->withdrawalInstructionIncompleteByBrand)) {
            $this->withdrawalInstructionIncompleteByBrand[$brand] = ! $this->withdrawalInstructionService
                ->isComplete($brandConfig);
        }
        $data['withdrawal_instruction_incomplete'] = $this->withdrawalInstructionIncompleteByBrand[$brand];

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

        $withdrawalAvailable = ContractLegalClassification::hasWithdrawalRight($classification);
        $now = now();
        $identityNow = $contract->relationLoaded('signers') && $contract->getRelation('signers')->isNotEmpty()
            ? Contract::databaseNow()
            : null;

        $data['signers'] = $contract->relationLoaded('signers')
            ? array_map(
                function (ContractSigner $signer) use ($contract, $withdrawalAvailable, $now, $identityNow): array {
                    // Bind the parent without a per-signer lazy query; the
                    // identity summary reads its brand from this relation.
                    $signer->setRelation('contract', $contract);
                    $window = $withdrawalAvailable ? $this->withdrawalPeriodService->window($contract, $signer) : null;
                    if ($signer->relationLoaded('auditLogs')) {
                        $signedLog = $signer->getRelation('auditLogs')
                            ->where('action', 'signed')
                            ->sortByDesc('created_at')
                            ->first();
                    } else {
                        $signedLog = $signer->auditLogs()
                            ->where('action', 'signed')
                            ->latest('created_at')
                            ->first();
                    }
                    $declaration = $signedLog?->details['early_performance'] ?? null;
                    $signerRequest = $contract->relationLoaded('withdrawalRequests')
                        ? $contract->getRelation('withdrawalRequests')
                            ->where('contract_signer_id', $signer->getKey())
                            ->sortByDesc('received_at')
                            ->first()
                        : $contract->withdrawalRequests()
                            ->where('contract_signer_id', $signer->getKey())
                            ->latest('received_at')
                            ->first([
                                'id',
                                'contract_id',
                                'contract_signer_id',
                                'status',
                                'received_at',
                            ]);

                    return array_merge(
                        $signer->attributesToArray(),
                        $this->identityVerificationService->identitySummary($signer, $identityNow),
                        [
                            // Stored channel or the pre-V112 derivation
                            // (address exists → email, otherwise link).
                            'delivery' => $signer->effectiveDelivery(),
                            // A contract edit discarded this party's signature;
                            // the management table shows the re-sign deadline
                            // for them, not only for invalidated identities.
                            'content_resign_pending' => $signer->hasPendingContentResign(),
                            // Legacy signing audit entries may not contain the
                            // separate acknowledgement declaration.
                            'early_performance_requested' => $declaration['requested'] ?? null,
                            'early_performance_acknowledged' => $declaration['acknowledged'] ?? null,
                            'withdrawal' => [
                                'available' => $withdrawalAvailable,
                                'ends_at' => $window === null ? null : $window['ends_at']->toIso8601String(),
                                'ends_at_label' => $window === null ? null : $window['ends_at']->format('d.m.Y'),
                                'open' => $window !== null && $window['ends_at']->greaterThan($now),
                                'request_status' => $signerRequest?->status,
                            ],
                        ],
                    );
                },
                $contract->getRelation('signers')->all(),
            )
            : [];

        // #509 finality read model: the UI mirrors the same rule as the write
        // paths - final only with a customer party and all signed.
        $data['is_fully_signed'] = $contract->isFullySigned();

        // #510 invoice recipient read model: the first created customer party,
        // never the photographer. With several customer parties this choice is
        // displayed, not re-entered; the legacy snapshot stays in
        // `billing_details` and is only a fallback for old contracts.
        $recipient = $contract->billingRecipientSigner();
        $data['billing_recipient'] = $recipient === null ? null : [
            'signer_id' => $recipient->getKey(),
            'name' => $recipient->name,
            'email' => $recipient->email,
            'customer_id' => $recipient->customer_id,
        ];
        $data['has_customer_party'] = $contract->hasCustomerParty();
        $data['customer_party_count'] = $contract->customerParties()->count();
        // #531: overview column "Kunde(n)" and the reopen action need a single
        // authoritative derivation (reusing the eager-loaded signers/withdrawals).
        $data['customer_names'] = $contract->customerParties()
            ->map(static fn (ContractSigner $signer): string => trim((string) $signer->name))
            ->filter()
            ->values()
            ->all();
        $data['can_reopen'] = $contract->status === 'closed'
            && ! $contract->isFullySigned()
            && ! $contract->isWithdrawn();

        return $data;
    }
}
