<?php

namespace App\Mail;

use App\Models\Contract;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Log;

class ContractClosedMail extends AbstractBrandAwareMailable
{
    public $contract;

    /**
     * Recipient address of this closure mail. It also filters the attached
     * PDF (#355 minimisation correction): a signer recipient receives only
     * their own identity page, a billing-address recipient who is not a
     * signer receives none.
     */
    public string $recipientEmail;

    public function __construct(Contract $contract, string $recipientEmail)
    {
        $this->contract = $contract;
        $this->recipientEmail = $recipientEmail;
        $this->initializeBrand();
    }

    public function build()
    {
        $this->brand = BrandRegistry::resolveFromContract($this->contract);

        $previousBrand = BrandRegistry::current();
        BrandRegistry::set($this->brand);

        try {
            $this->applyBrandFrom();

            // #355 minimisation correction: the closure mail carries only the
            // recipient's own identity page (none for a non-signer billing
            // address); the complete PDF stays the management archive.
            $pdf = app(ContractPdfService::class)->generate($this->contract, $this->recipientEmail);

            $filename = 'Vertrag_'.now()->format('Y-m-d').'.pdf';

            $customBody = '<p>Guten Tag,</p><p>im Anhang erhalten Sie den unterschriebenen Vertrag als PDF-Dokument.</p><p>Bitte bewahren Sie dieses Dokument sorgfältig auf.</p>';
            if ($this->contract->identity_document_required) {
                // #367: the PDF already carries the warning; the mail body must
                // repeat it verbatim so the recipient sees it without opening
                // the attachment.
                $customBody .= view('emails.partials.contract_identity_warning')->render();
            }

            return $this->subject('Ihr unterschriebener Vertrag')
                ->bcc($this->brandBcc())
                ->view('emails.custom')
                ->with([
                    'subject' => 'Ihr unterschriebener Vertrag',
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
        Log::error('ContractClosedMail failed', [
            'contract_id' => $this->contract?->id,
            'exception' => $exception->getMessage(),
        ]);
    }
}
