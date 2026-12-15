<?php

declare(strict_types=1);

namespace App\Mail;

use Carbon\CarbonInterface;

/**
 * Personal, time-limited link to the electronic withdrawal form (§ 13a FAGG).
 *
 * The link itself is the credential; it is only ever sent to the address that
 * matched the lookup, and the lookup response never reveals whether a match
 * existed.
 */
class ContractWithdrawalLinkMail extends AbstractBrandAwareMailable
{
    public function __construct(
        public string $recipientEmail,
        public string $formUrl,
        public CarbonInterface $expiresAt,
        public string $contractReference,
    ) {
        $this->initializeBrand();
    }

    public function build()
    {
        $this->applyBrandFrom();

        $validUntil = $this->expiresAt->copy()->timezone('Europe/Vienna')->format('d.m.Y, H:i');
        $subject = 'Ihr Link zur Rücktrittserklärung';

        $customBody = '<p>Guten Tag,</p>'
            .'<p>Sie haben einen Link zur Rücktrittserklärung für den Vertrag '
            .e($this->contractReference).' angefordert.</p>'
            .'<p><a href="'.e($this->formUrl).'">'.e($this->formUrl).'</a></p>'
            .'<p>Der Link ist gültig bis '.e($validUntil).'.</p>'
            .'<p>Wenn Sie diesen Link nicht angefordert haben, können Sie diese E-Mail ignorieren.</p>';

        return $this->subject($subject)
            ->bcc($this->brandBcc())
            ->view('emails.custom')
            ->with([
                'subject' => $subject,
                'customBody' => $customBody,
                'logoUrl' => $this->brandLogoUrl(),
            ]);
    }
}
