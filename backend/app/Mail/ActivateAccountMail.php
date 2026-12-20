<?php

namespace App\Mail;

use App\Enums\Brand;
use Illuminate\Contracts\Queue\ShouldBeEncrypted;
use Illuminate\Support\Facades\Log;

/**
 * The activation URL carries the one-time magic-link token, so the queued job
 * payload must not hold it in plaintext: production runs QUEUE_CONNECTION=database
 * and the serialized mailable would otherwise sit readable in `jobs`/`failed_jobs`.
 * Only this mailable is encrypted, not the whole brand-aware base class.
 */
class ActivateAccountMail extends AbstractBrandAwareMailable implements ShouldBeEncrypted
{
    public $userName;

    public $introText;

    public $actionUrl;

    public $actionText;

    public $mailSubject;

    public function __construct($userName, $introText, $actionUrl, $actionText, $mailSubject, ?Brand $brand = null)
    {
        $this->userName = $userName;
        $this->introText = $introText;
        $this->actionUrl = $actionUrl;
        $this->actionText = $actionText;
        $this->mailSubject = $mailSubject;
        $this->initializeBrand($brand);
    }

    public function build()
    {
        $this->applyBrandFrom();

        return $this->subject($this->mailSubject)
            ->view('emails.activate')
            ->with([
                'logoUrl' => $this->brandLogoUrl(),
            ]);
    }

    public function failed(\Throwable $exception): void
    {
        Log::error('Queue job failed', [
            'job' => static::class,
            'userName' => $this->userName,
            'exception' => $exception->getMessage(),
        ]);
    }
}
