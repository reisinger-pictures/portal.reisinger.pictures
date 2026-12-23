<?php

declare(strict_types=1);

namespace App\Mail;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Log;

/**
 * German invitation to one contract party, carrying that party's personal
 * signing link. The link is the credential: it is built in `build()` from the
 * stored token instead of being serialized into the queue payload.
 */
class ContractSignerInvitationMail extends AbstractBrandAwareMailable
{
    public Contract $contract;

    public ContractSigner $signer;

    public function __construct(Contract $contract, ContractSigner $signer)
    {
        $this->contract = $contract;
        $this->signer = $signer;
        $this->initializeBrand();
    }

    public function build()
    {
        $this->brand = BrandRegistry::resolveFromContract($this->contract);

        $previousBrand = BrandRegistry::current();
        BrandRegistry::set($this->brand);

        try {
            $this->applyBrandFrom();

            $signUrl = BrandRegistry::frontendUrl($this->brand)
                .'/contracts/sign/'.rawurlencode((string) $this->signer->personal_token);
            $contractReference = (string) ($this->contract->contract_number ?? $this->contract->getKey());
            $subject = 'Ihre Einladung zur Vertragsunterzeichnung';

            $customBody = '<p>Guten Tag'.($this->signer->name !== '' ? ' '.e($this->signer->name) : '').',</p>'
                .'<p>Sie wurden als Vertragspartei zum Vertrag '.e($contractReference).' eingeladen.</p>'
                .'<p>Bitte prüfen Sie den Vertrag und unterschreiben Sie über Ihren persönlichen Link:</p>'
                .'<p><a href="'.e($signUrl).'">'.e($signUrl).'</a></p>'
                .'<p>Der Link ist persönlich und darf nicht weitergegeben werden.</p>';

            return $this->subject($subject)
                ->bcc($this->brandBcc())
                ->view('emails.custom')
                ->with([
                    'subject' => $subject,
                    'customBody' => $customBody,
                    'logoUrl' => $this->brandLogoUrl(),
                ]);
        } finally {
            BrandRegistry::set($previousBrand);
        }
    }

    public function failed(\Throwable $exception): void
    {
        Log::error('ContractSignerInvitationMail failed', [
            'contract_id' => $this->contract->getKey(),
            'signer_id' => $this->signer->getKey(),
            'exception' => $exception->getMessage(),
        ]);
    }
}
