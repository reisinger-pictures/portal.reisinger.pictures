<?php

namespace App\Services;

use App\Models\Contract;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Support\AgeHelper;
use App\Support\BrandRegistry;
use Barryvdh\DomPDF\Facade\Pdf;

class ContractPdfService
{
    public function __construct(
        private ManualInvoiceService $manualInvoiceService,
        private OfferTokenService $offerTokenService,
        private SettingResolver $settingResolver,
        private ContractPricingService $contractPricingService,
        private ContractIdentityVerificationService $identityVerification,
    ) {}

    /**
     * @param  string|null  $recipientEmail  When set (closure mail), the PDF
     *                                       carries only the identity page of
     *                                       the signer(s) with this address; a
     *                                       billing recipient without a signer
     *                                       match gets the base PDF.
     */
    public function generate(Contract $contract, ?string $recipientEmail = null): string
    {
        $contract->loadMissing('signers.auditLogs', 'signers.identityDocuments');

        $snapshot = $this->contractPricingService->normalizeSnapshot(
            $contract->items,
            $contract->discounts,
        );
        $allLineItems = $snapshot['lines'];
        $processed = $this->contractPricingService->processLines($allLineItems);

        $bankDetails = $this->manualInvoiceService->getBankDetails();

        $offerData = [
            'customer_name' => $contract->billing_details['name'] ?? '',
            'customer_company' => $contract->billing_details['company'] ?? '',
            'customer_street' => $contract->billing_details['street'] ?? '',
            'customer_zip' => $contract->billing_details['zip'] ?? '',
            'customer_city' => $contract->billing_details['city'] ?? '',
            'customer_country' => $contract->billing_details['country'] ?? '',
            'customer_email' => $contract->billing_details['email'] ?? '',
            'customer_uid' => $contract->billing_details['uid'] ?? '',
            'items' => $allLineItems,
            'discounts' => $snapshot['discounts'],
            'terms_html' => $contract->terms_html ?? '',
            'due_date' => '',
            'validity' => '',
        ];
        $offerPayload = $this->offerTokenService->issue($offerData);
        $offerMarker = "%OFFER_JWT:{$offerPayload}%";

        $signers = $contract->signers->where('status', 'signed');
        $identityAudits = $this->identityAudits($contract, $recipientEmail);
        $ageLabel = AgeHelper::format($contract->billing_details['birthdate'] ?? null, $contract->created_at?->format('Y-m-d'));
        $brand = BrandRegistry::resolveFromContract($contract);

        $config = BrandRegistry::configForBrand($brand->value);

        $pdf = Pdf::loadView('pdf.contract_signatures', [
            'contract' => $contract,
            'items' => $processed['items'],
            'total' => $processed['total'],
            'bankHolder' => $bankDetails['holder'],
            'bankIban' => $bankDetails['iban'],
            'bankBic' => $bankDetails['bic'],
            'signers' => $signers,
            'identityAudits' => $identityAudits,
            'identityWarning' => 'OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.',
            'offerMarker' => $offerMarker,
            'pfx' => $brand->prefix(),
            'ageLabel' => $ageLabel,
            'primaryColor' => $config?->primaryColor ?? '#1E5631',
            'secondaryColor' => $config?->secondaryColor ?? '#A4B494',
        ]);

        return $pdf->output();
    }

    /**
     * One identity audit page per signed signer. The closure mail passes the
     * recipient address, so a party only ever sees its own signer's page; the
     * management download passes null and gets every signer.
     *
     * @return list<array<string, mixed>>
     */
    private function identityAudits(Contract $contract, ?string $recipientEmail): array
    {
        $recipient = $recipientEmail !== null ? mb_strtolower(trim($recipientEmail)) : null;

        $audits = [];
        foreach ($contract->signers as $signer) {
            if ($signer->status !== 'signed') {
                continue;
            }

            if ($recipient !== null && mb_strtolower(trim((string) $signer->email)) !== $recipient) {
                continue;
            }

            $audit = $this->identityVerification->identityAudit($signer);
            if ($audit !== null) {
                $audits[] = $audit;
            }
        }

        return $audits;
    }
}
