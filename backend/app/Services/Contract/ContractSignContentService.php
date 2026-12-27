<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\ContractAuditService;
use App\Services\ContractCloseService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;

/**
 * Builds the signer-facing content payload shared by the public signing page
 * (`ContractJoinController::contractContent()`) and the staff preview.
 *
 * The service is deliberately read-only: it writes no audit heartbeat, stamps
 * no withdrawal delivery and never touches a token. The public endpoint keeps
 * its locks, deadline checks, audit writes and delivery stamps around the call;
 * the preview endpoint calls it directly on an in-memory signer context.
 */
final class ContractSignContentService
{
    public function __construct(
        private ContractCloseService $closeService,
        private WithdrawalPeriodService $withdrawalPeriod,
        private WithdrawalInstructionService $withdrawalInstruction,
        private ContractPartiesService $parties,
        private ContractSignerPartyDataService $partyData,
    ) {}

    /**
     * @return array{contract: array<string, mixed>, signer: array<string, mixed>, party_data: array<string, ?string>, existing_customer_match: bool}
     */
    public function payload(Contract $contract, ContractSigner $signer, ?string $resignReason = null): array
    {
        $snapshot = $this->closeService->normalizedSnapshot($contract);

        $classification = ContractLegalClassification::resolve(
            $contract->legal_classification,
            (bool) $contract->is_consumer_contract,
        );
        $hasWithdrawalRight = ContractLegalClassification::hasWithdrawalRight($classification);
        $withdrawalWindow = $hasWithdrawalRight
            ? $this->withdrawalPeriod->window($contract, $signer)
            : null;
        $brandConfig = BrandRegistry::configForBrand(
            BrandRegistry::resolveFromContract($contract)->value,
        ) ?? BrandRegistry::configOrDefault();

        return [
            ...$this->partyData->payload($contract, $signer),
            'contract' => [
                'id' => $contract->id,
                'contract_number' => $contract->contract_number ?? $contract->getKey(),
                'terms_html' => $contract->terms_html,
                'items' => $snapshot['items'],
                'discounts' => $snapshot['discounts'],
                'total' => $this->closeService->calculateTotal($contract),
                'billing_details' => $contract->billing_details,
                'parties' => $this->parties->forPayload($contract),
                'available_roles' => $contract->available_roles,
                'content_version' => $contract->content_version,
                // UI info for the signer. The authoritative signing gate is
                // sign(), which checks a verified document inside its
                // transaction (#344). This payload field is never used as an
                // authorization check.
                'identity_document_required' => (bool) $contract->identity_document_required,
                // UI info only, like identity_document_required above: sign()
                // repeats the check inside its transaction and stays
                // authoritative (#467).
                'is_consumer_contract' => (bool) $contract->is_consumer_contract,
                // V108: resolved legal classification, the withdrawal window
                // of this signer and the frozen instruction. Display only; the
                // public withdrawal endpoint repeats every check server-side.
                'legal_classification' => $classification,
                'withdrawal' => [
                    'available' => $hasWithdrawalRight,
                    'ends_at' => $withdrawalWindow === null ? null : $withdrawalWindow['ends_at']->toIso8601String(),
                    'ends_at_label' => $withdrawalWindow === null ? null : $withdrawalWindow['ends_at']->format('d.m.Y'),
                    'open' => $withdrawalWindow !== null && $withdrawalWindow['ends_at']->isFuture(),
                    'instruction_text' => $contract->withdrawal_instruction_text,
                    'model_form_text' => $contract->withdrawal_model_form_text,
                    'function_url' => $this->withdrawalInstruction->functionUrl($brandConfig),
                ],
                ...($hasWithdrawalRight ? [
                    // Two independent declarations (#467): the sign view
                    // renders both and the client sends each one separately.
                    // `early_performance_text` is kept for one release and
                    // carries the request sentence.
                    'early_performance' => [
                        ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT_KEY => ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT,
                        ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT_KEY => ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT,
                    ],
                    'early_performance_text' => ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT,
                ] : []),
                // #351: a staff-chosen profile/customer document exists. UI
                // info only - sign() repeats the OCR check and stays the
                // authoritative gate. A bare boolean, never a path, name or
                // customer id.
                'identity_document_on_file' => $this->identityDocumentOnFile($contract),
                // Display only. The deadline is enforced in the locked
                // read/sign paths, never from this payload.
                'resign_deadline_at' => $contract->resign_deadline_at?->toIso8601String(),
            ],
            'signer' => [
                'id' => $signer->getKey(),
                'name' => $signer->name,
                'email' => $signer->email,
                'roles' => $signer->roles,
                'party_kind' => $signer->partyKind(),
                'status' => $signer->status,
                // Signer-scoped display flag (#345): only the signer whose
                // document was invalidated (or whose signature a contract edit
                // discarded) sees the re-sign hint. The 410 itself stays
                // authoritative. The reason picks the hint text.
                'resign_required' => $resignReason !== null,
                'resign_reason' => $resignReason,
            ],
        ];
    }

    /**
     * Whether the contract names a source whose document could be taken over
     * (#351). Presence only: no path, customer id or name reaches the signer.
     */
    private function identityDocumentOnFile(Contract $contract): bool
    {
        if (! (bool) $contract->identity_document_required) {
            return false;
        }

        $source = $contract->identityDocumentSource;

        return $source !== null
            && ($source->hasModelAgeProof() || $source->hasIdentityDocument());
    }
}
