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
use App\Support\EmailNormalizer;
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
     * The management download (no recipient) carries the complete contract
     * archive: all audit pages and the combined audit-and-image identity
     * page per signer (#364). A mail recipient filter (#355 minimisation
     * correction) restricts the identity pages to that recipient's own
     * page — a billing-address recipient who is not a signer receives no
     * identity page at all. The signer list and contract body are part of
     * the contract for every recipient and are never filtered.
     *
     * @param  string|ContractSigner|null  $recipientEmail  Recipient address (or the signer model) the identity pages are filtered to; `null` keeps the complete archive.
     * @param  string|ContractSigner|null  $recipient  Alias of $recipientEmail for callers holding the recipient as a signer model.
     * @param  bool  $scopeSignersToRecipient  When true the signer rows are scoped to the recipient as well, not only the identity pages; the signature confirmation mail uses this so no co-signer name or e-mail reaches that recipient.
     */
    public function generate(Contract $contract, string|ContractSigner|null $recipientEmail = null, string|ContractSigner|null $recipient = null, bool $scopeSignersToRecipient = false): string
    {
        if ($scopeSignersToRecipient) {
            // The confirmation mail runs right after the signature update;
            // reload instead of trusting a possibly stale in-memory relation.
            $contract->load('signers.auditLogs', 'signers.identityDocuments');
        } else {
            $contract->loadMissing('signers.auditLogs', 'signers.identityDocuments');
        }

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
        $recipientFilter = $this->recipientFilter($recipient ?? $recipientEmail);
        if ($scopeSignersToRecipient) {
            // Fail-closed: without a usable recipient filter no signer row is kept.
            $signers = $signers->filter(static fn (ContractSigner $signer): bool => $recipientFilter !== null
                && $recipientFilter !== ''
                && EmailNormalizer::normalize((string) ($signer->email ?? '')) === $recipientFilter);
        }
        $signers = $signers->values();
        // The parties block follows the same minimisation boundary: the
        // recipient-scoped mail lists only the recipient, the archive all
        // parties (including invited ones that have not signed yet).
        $partySigners = $scopeSignersToRecipient ? $signers : $contract->signers->values();
        $identityPages = $this->identityPages($contract, $recipientFilter);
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
            'partySigners' => $partySigners,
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
     * Normalised recipient filter for the identity pages: `null` means the
     * complete management archive, a string keeps only that signer's own
     * page (matched case-insensitively by e-mail), and an empty string —
     * a recipient who is not a signer — keeps none (fail-closed).
     */
    private function recipientFilter(string|ContractSigner|null $recipient): ?string
    {
        if ($recipient === null) {
            return null;
        }

        return EmailNormalizer::normalize($recipient instanceof ContractSigner ? (string) ($recipient->email ?? '') : $recipient);
    }

    /**
     * One combined identity page per signed signer: the verification audit and
     * the identity image share a page so the heading and the image are not
     * split across two pages (#364). The audit carries metadata only, never
     * image data (#346). With a recipient filter (#355 minimisation
     * correction) only the recipient's own page is included; the complete
     * archive keeps every signer's page.
     *
     * @return list<array{audit: array<string, mixed>|null, image: array<string, mixed>|null}>
     */
    private function identityPages(Contract $contract, ?string $recipientEmail = null): array
    {
        $brand = BrandRegistry::normalizeId($contract->brand);
        $withImage = (bool) $contract->identity_document_required && $brand !== null;

        $pages = [];
        foreach ($contract->signers as $signer) {
            if ($signer->status !== 'signed') {
                continue;
            }

            if ($recipientEmail !== null
                && ($recipientEmail === '' || EmailNormalizer::normalize((string) ($signer->email ?? '')) !== $recipientEmail)) {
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
            'email' => $signer->email,
            'data_uri' => $embedded['data_uri'] ?? null,
            'width' => $embedded['width'] ?? 0,
            'height' => $embedded['height'] ?? 0,
            'failed' => $embedded === null,
        ];
    }
}
