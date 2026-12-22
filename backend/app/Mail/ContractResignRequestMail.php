<?php

declare(strict_types=1);

namespace App\Mail;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Support\BrandRegistry;
use Carbon\CarbonInterface;
use Illuminate\Support\Facades\Log;

/**
 * One German-language request to re-sign after an identity document was
 * invalidated (#345). It always points at the signer's existing personal
 * token — the link does not change and no join link is disclosed.
 */
class ContractResignRequestMail extends AbstractBrandAwareMailable
{
    public Contract $contract;

    public ContractSigner $signer;

    public CarbonInterface $deadline;

    public string $signUrl;

    public string $deadlineLabel;

    /**
     * @param  string  $reason  `identity` (invalidated document) or
     *                          `content_changed` (contract edited after signing)
     */
    public function __construct(Contract $contract, ContractSigner $signer, CarbonInterface $deadline, public string $reason = 'identity')
    {
        $this->contract = $contract;
        $this->signer = $signer;
        $this->deadline = $deadline;
        $this->deadlineLabel = $deadline->copy()->timezone('Europe/Vienna')->format('d.m.Y H:i');
        // Same brand-aware frontend origin as the join links; the global env
        // URL wins, the brand fallback keeps the link absolute when unset.
        $this->signUrl = BrandRegistry::frontendUrl(BrandRegistry::resolveFromContract($contract))
            .'/contracts/sign/'.rawurlencode((string) $signer->personal_token);

        $this->initializeBrand();
    }

    public function build()
    {
        $this->brand = BrandRegistry::resolveFromContract($this->contract);

        $previousBrand = BrandRegistry::current();
        BrandRegistry::set($this->brand);

        try {
            $this->applyBrandFrom();

            $subject = 'Bitte unterschreiben Sie den Vertrag erneut';
            $contentChanged = $this->reason === 'content_changed';

            $customBody = '<p>Guten Tag,</p>'
                .($contentChanged
                    ? '<p>Der Vertrag wurde geändert, nachdem Sie ihn unterschrieben haben. Bitte prüfen Sie den aktuellen Vertragsinhalt und unterschreiben Sie erneut bis '
                    : '<p>Ihr Ausweisdokument wurde für ungültig erklärt. Bitte laden Sie einen neuen Ausweis hoch und unterschreiben Sie den Vertrag erneut bis ')
                .htmlspecialchars($this->deadlineLabel, ENT_QUOTES, 'UTF-8').'.</p>'
                .'<p>Sie verwenden weiterhin Ihren persönlichen Link: '
                .'<a href="'.htmlspecialchars($this->signUrl, ENT_QUOTES, 'UTF-8').'">'
                .htmlspecialchars($this->signUrl, ENT_QUOTES, 'UTF-8').'</a></p>';

            // #367: the reason for this mail is the identity check, so the
            // warning is always part of the body (the PDF carries it too).
            if (! $contentChanged) {
                $customBody .= view('emails.partials.contract_identity_warning')->render();
            }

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
        Log::error('ContractResignRequestMail failed', [
            'contract_id' => $this->contract->getKey(),
            'signer_id' => $this->signer->getKey(),
            'exception' => $exception->getMessage(),
        ]);
    }
}
