<?php

declare(strict_types=1);

namespace App\Mail;

use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Services\Contract\WithdrawalPeriodService;
use App\Services\ContractAuditService;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use Illuminate\Support\Facades\Log;

/**
 * Post-signature contract and withdrawal evidence for a consumer.
 */
class ContractSignatureConfirmationMail extends AbstractBrandAwareMailable
{
    public function __construct(
        public Contract $contract,
        public ContractSigner $signer,
        /** The signed version; a later edit discards the signature. */
        public ?int $contentVersion = null,
    ) {
        $this->initializeBrand(BrandRegistry::resolveFromContract($contract));
    }

    /**
     * The queued mailable is rendered when the worker runs, which may be after
     * a contract edit discarded this signature. Never deliver newer, unsigned
     * content as if it were the signed document (#506).
     */
    public function send($mailer)
    {
        if (! $this->isStillDeliverable()) {
            Log::info('ContractSignatureConfirmationMail skipped: signature superseded', [
                'contract_id' => $this->contract->getKey(),
                'contract_signer_id' => $this->signer->getKey(),
                'queued_content_version' => $this->contentVersion,
            ]);

            return null;
        }

        return parent::send($mailer);
    }

    /**
     * The signature still exists and the contract still has the version it
     * was given for.
     */
    public function isStillDeliverable(): bool
    {
        $signer = ContractSigner::query()->find($this->signer->getKey());
        $contract = Contract::query()->find($this->contract->getKey());

        return $signer !== null
            && $signer->status === 'signed'
            && $contract !== null
            // A mail queued before the deploy has no captured version; it is
            // still delivered when the signature itself is intact.
            && ($this->contentVersion === null
                || (int) $contract->content_version === $this->contentVersion);
    }

    public function build()
    {
        $this->brand = BrandRegistry::resolveFromContract($this->contract);

        $previousBrand = BrandRegistry::current();
        BrandRegistry::set($this->brand);

        try {
            $this->applyBrandFrom();

            $signer = ContractSigner::query()->find($this->signer->getKey()) ?? $this->signer;
            $classification = ContractLegalClassification::resolve(
                $this->contract->legal_classification,
                (bool) $this->contract->is_consumer_contract,
            );
            $hasWithdrawalRight = ContractLegalClassification::hasWithdrawalRight($classification);

            $window = $hasWithdrawalRight
                ? app(WithdrawalPeriodService::class)->window($this->contract, $signer)
                : null;
            $endsLabel = $window === null
                ? null
                : $window['ends_at']->format('d.m.Y');

            // Recipient-scoped PDF: no co-signer identity/audit/image pages.
            $pdf = app(ContractPdfService::class)->generate($this->contract, (string) $signer->email, scopeSignersToRecipient: true);
            $filename = 'Vertrag_'.now()->format('Y-m-d').'.pdf';
            $subject = 'Ihre Vertragsunterlagen';

            $audit = ContractAuditLog::query()
                ->where('contract_id', $this->contract->getKey())
                ->where('contract_signer_id', $signer->getKey())
                ->where('action', 'signed')
                ->latest()
                ->first()?->details[ContractAuditService::EARLY_PERFORMANCE_DETAILS_KEY] ?? [];
            $audit = is_array($audit) ? $audit : [];
            $requested = (bool) ($audit[ContractAuditService::EARLY_PERFORMANCE_REQUESTED_KEY] ?? false);
            $acknowledged = (bool) ($audit[ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGED_KEY] ?? false);

            $customBody = '<p>Guten Tag,</p>'
                .'<p>im Anhang erhalten Sie Ihren Vertrag'
                .($hasWithdrawalRight ? ' einschließlich der Rücktrittsinformationen und des Musterformulars' : '')
                .'.</p>';

            if ($hasWithdrawalRight) {
                $customBody .= '<p><strong>Ihre Erklärungen zum vorzeitigen Leistungsbeginn:</strong></p>'
                    .'<p>Verlangen zum vorzeitigen Leistungsbeginn: '.($requested ? 'Ja' : 'Nein').'</p>'
                    .'<p>Kenntnisnahme vom Erlöschen des Rücktrittsrechts: '.($acknowledged ? 'Ja' : 'Nein').'</p>';

                if ($requested) {
                    $customBody .= '<p>'.nl2br(e(ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT)).'</p>';
                }

                if ($acknowledged) {
                    $customBody .= '<p>'.nl2br(e(ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT)).'</p>';
                }

                if ($endsLabel !== null) {
                    $customBody .= '<p><strong>Ablauf der Rücktrittsfrist:</strong> '.e($endsLabel).'</p>';
                }
            }

            $customBody .= '<p>Bitte bewahren Sie dieses Dokument sorgfältig auf.</p>';

            return $this->subject($subject)
                ->bcc($this->brandBcc())
                ->view('emails.custom')
                ->with([
                    'subject' => $subject,
                    'customBody' => $customBody,
                    'logoUrl' => $this->brandLogoUrl(),
                ])
                ->attachData($pdf, $filename, [
                    'mime' => 'application/pdf',
                ]);
        } finally {
            BrandRegistry::set($previousBrand);
        }
    }

    public function failed(\Throwable $exception): void
    {
        Log::error('ContractSignatureConfirmationMail failed', [
            'contract_id' => $this->contract->getKey(),
            'signer_id' => $this->signer->getKey(),
            'exception' => $exception->getMessage(),
        ]);
    }
}
