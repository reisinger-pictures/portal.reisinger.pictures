<?php

declare(strict_types=1);

namespace App\Mail;

use App\Enums\Brand;
use App\Models\ContractWithdrawalRequest;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Receipt confirmation for an electronic withdrawal (§ 13a FAGG).
 *
 * Delivery bookkeeping (`confirmation_sent_at`, `confirmation_attempts`) is
 * handled here, in the queued mailable's send/failed path — one place, no
 * event listener that could fire for unrelated mail.
 */
class ContractWithdrawalConfirmationMail extends AbstractBrandAwareMailable
{
    public ContractWithdrawalRequest $requestModel;

    private mixed $reservationTimestamp;

    public function __construct(ContractWithdrawalRequest $requestModel)
    {
        $this->requestModel = $requestModel;
        $this->reservationTimestamp = $requestModel->confirmation_queued_at;

        $brandId = BrandRegistry::normalizeId($requestModel->brand);
        $this->initializeBrand($brandId === null ? null : Brand::tryFrom($brandId));
    }

    public function build()
    {
        $previousBrand = BrandRegistry::current();
        if ($this->brand !== null) {
            BrandRegistry::set($this->brand);
        }

        try {
            $this->applyBrandFrom();

            $receivedAt = $this->requestModel->received_at
                ?->copy()
                ->timezone('Europe/Vienna')
                ->format('d.m.Y, H:i') ?? '-';

            $subject = 'Eingangsbestätigung Ihres Widerrufs';

            $customBody = '<p>Guten Tag,</p>'
                .'<p>wir bestätigen den Eingang Ihres Widerrufs.</p>'
                .'<p><strong>Erklärung:</strong><br>'
                .nl2br(e((string) $this->requestModel->statement_text))
                .'</p>'
                .'<p><strong>Vertragsreferenz:</strong> '.e((string) $this->requestModel->contract_reference).'<br>'
                .'<strong>Eingegangen am:</strong> '.e($receivedAt).'</p>'
                .'<p>Ihr Widerruf ist mit dem Eingang bei uns wirksam und bedarf zu seiner Wirksamkeit keiner Bestätigung durch uns.</p>'
                .'<p>Der Widerruf erfasst den gesamten Vertrag, nicht nur Ihre eigene Unterschrift.</p>';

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

    /**
     * The transport accepted the message: record the successful delivery. The
     * withdrawal itself never depends on this flag.
     */
    public function send($mailer)
    {
        $result = parent::send($mailer);

        ContractWithdrawalRequest::query()
            ->whereKey($this->requestModel->getKey())
            ->update([
                'confirmation_sent_at' => now(),
                'confirmation_queued_at' => null,
                'confirmation_attempts' => DB::raw('confirmation_attempts + 1'),
                'updated_at' => now(),
            ]);

        return $result;
    }

    public function failed(\Throwable $exception): void
    {
        ContractWithdrawalRequest::query()
            ->whereKey($this->requestModel->getKey())
            ->where('confirmation_queued_at', $this->reservationTimestamp)
            ->update([
                'confirmation_queued_at' => null,
                'confirmation_attempts' => DB::raw('confirmation_attempts + 1'),
                'updated_at' => now(),
            ]);

        Log::error('ContractWithdrawalConfirmationMail failed', [
            'withdrawal_request_id' => $this->requestModel->getKey(),
            'exception' => $exception->getMessage(),
        ]);
    }
}
