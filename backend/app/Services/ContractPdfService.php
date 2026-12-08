<?php

namespace App\Services;

use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\InvoiceSnapshot;
use App\Services\Contract\ContractIdentityImageService;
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
        private ContractIdentityImageService $identityImages,
    ) {}

    /**
     * One identical PDF for every recipient (#355): the management download
     * and every closure mail carry the complete contract, all audit pages and
     * the combined audit-and-image identity page per signer (#364).
     */
    public function generate(Contract $contract): string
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
        $identityPages = $this->identityPages($contract);
        $identityAudits = array_values(array_filter(array_column($identityPages, 'audit')));
        $identityImages = array_values(array_filter(array_column($identityPages, 'image')));
        $invoiceSnapshot = $this->invoiceSnapshot($contract);
        $invoiceItems = $invoiceSnapshot?->customer_details['items'] ?? [];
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
            'identityPages' => $identityPages,
            'identityAudits' => $identityAudits,
            'identityImages' => $identityImages,
            'identityImageWarning' => 'Das Ausweisbild konnte nicht in das PDF eingebettet werden — bitte das Dokument manuell prüfen.',
            'invoiceSnapshot' => $invoiceSnapshot,
            'invoiceItems' => $invoiceItems,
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
     * The invoice page of a closed priced contract comes from the persisted
     * snapshot created in the close transaction. Rendering must never recompute
     * or re-issue the number: repeated renders stay byte-stable in their money
     * and number fields. TFP contracts and contracts without a price have no
     * snapshot and therefore no invoice page.
     */
    private function invoiceSnapshot(Contract $contract): ?InvoiceSnapshot
    {
        // The close writes the snapshot under the contract's brand with the
        // B2B fallback for legacy rows; the lookup uses the same fallback so a
        // contract without a brand can never pick another brand's invoice.
        $brand = BrandRegistry::normalizeId($contract->brand) ?? BrandRegistry::currentId();

        return InvoiceSnapshot::query()
            ->where('customer_details->'.InvoiceSnapshot::CONTRACT_ID_KEY, (string) $contract->getKey())
            ->where('brand', $brand)
            ->where('total_gross', '>', 0)
            ->orderByDesc('created_at')
            ->orderByDesc('invoice_number')
            ->first();
    }

    /**
     * One combined identity page per signed signer: the verification audit and
     * the identity image share a page so the heading and the image are not
     * split across two pages (#364). The audit carries metadata only, never
     * image data (#346); no recipient filtering applies (#355).
     *
     * @return list<array{audit: array<string, mixed>|null, image: array<string, mixed>|null}>
     */
    private function identityPages(Contract $contract): array
    {
        $brand = BrandRegistry::normalizeId($contract->brand);
        $withImage = (bool) $contract->identity_document_required && $brand !== null;

        $pages = [];
        foreach ($contract->signers as $signer) {
            if ($signer->status !== 'signed') {
                continue;
            }

            $audit = $this->identityVerification->identityAudit($signer);
            $image = $withImage ? $this->identityImage($signer, $brand) : null;

            if ($audit === null && $image === null) {
                continue;
            }

            $pages[] = ['audit' => $audit, 'image' => $image];
        }

        return $pages;
    }

    /**
     * The encrypted identity image of one signer, but only when the contract
     * requires it (#355). The brand is checked explicitly before decrypting:
     * a document from another brand is never read into this contract's PDF.
     *
     * @return array<string, mixed>|null
     */
    private function identityImage(ContractSigner $signer, string $brand): ?array
    {
        $document = $signer->identityDocuments
            ->filter(static fn (ContractIdentityDocument $candidate): bool => $candidate->brand === $brand)
            ->sortByDesc(static fn (ContractIdentityDocument $candidate): int => $candidate->checked_at?->getTimestamp() ?? 0)
            ->first();

        if ($document === null) {
            return null;
        }

        $embedded = $this->identityImages->embed($document);

        return [
            'name' => (string) $signer->name,
            'email' => (string) $signer->email,
            'data_uri' => $embedded['data_uri'] ?? null,
            'width' => $embedded['width'] ?? 0,
            'height' => $embedded['height'] ?? 0,
            'failed' => $embedded === null,
        ];
    }
}
