<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Mail\ActivateAccountMail;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Mail\Transport\ArrayTransport;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Symfony\Component\Mime\Email;
use Tests\TestCase;

/**
 * The activation URL carries the one-time magic-link token and production runs
 * QUEUE_CONNECTION=database: the queued mailable must never store the token in
 * plaintext, and the encrypted job must still decrypt and deliver with APP_KEY.
 */
class ActivateAccountMailQueueEncryptionTest extends TestCase
{
    use RefreshDatabase;

    private const RECIPIENT = 'activation@example.test';

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::set(Brand::B2B);

        config()->set([
            'mail.default' => 'array',
            'queue.default' => 'database',
            // The environment may point the database queue at another
            // connection (e.g. sqlite); this test needs the same connection
            // RefreshDatabase runs on.
            'queue.connections.database.connection' => config('database.default'),
        ]);
    }

    public function test_the_queued_activation_mail_keeps_the_token_out_of_the_plaintext_payload(): void
    {
        ['token' => $token, 'url' => $url] = $this->queueActivationMail();

        $payload = (string) DB::table('jobs')->value('payload');

        $this->assertNotSame('', $payload, 'The activation mail must be queued.');
        $this->assertStringNotContainsString($token, $payload);
        $this->assertStringNotContainsString('aktivieren?token', $payload);
        $this->assertStringNotContainsString($url, $payload);
    }

    public function test_the_worker_decrypts_the_job_and_delivers_the_mail(): void
    {
        ['url' => $url] = $this->queueActivationMail();

        Artisan::call('queue:work', [
            'database',
            '--queue' => 'default',
            '--stop-when-empty' => true,
        ]);

        $this->assertDatabaseCount('jobs', 0);
        $this->assertDatabaseCount('failed_jobs', 0);
        $this->assertCount(1, $this->arrayTransport()->messages());

        // The encrypted payload must decrypt into the real mail, not just
        // disappear from the queue table.
        $message = $this->arrayTransport()->messages()[0]->getOriginalMessage();
        $this->assertInstanceOf(Email::class, $message);
        $this->assertStringContainsString($url, (string) $message->getHtmlBody());
    }

    /**
     * @return array{token: string, url: string}
     */
    private function queueActivationMail(): array
    {
        $token = str_repeat('t', 64);
        $url = 'https://portal.example.test/aktivieren?token='.$token;

        Mail::to(self::RECIPIENT)->queue(
            new ActivateAccountMail(
                'Test User',
                'Bitte aktiviere deinen Account.',
                $url,
                'Account aktivieren',
                'Account aktivieren',
            )
        );

        return ['token' => $token, 'url' => $url];
    }

    private function arrayTransport(): ArrayTransport
    {
        $transport = app('mail.manager')->mailer()->getSymfonyTransport();
        $this->assertInstanceOf(ArrayTransport::class, $transport);

        return $transport;
    }
}
