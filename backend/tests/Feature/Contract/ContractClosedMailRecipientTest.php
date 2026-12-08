<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractClosedMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\ContractCloseService;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

/**
 * Issue #346: every closure mail carries its own recipient so the PDF only
 * contains that party's identity page.
 */
final class ContractClosedMailRecipientTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
    }

    public function test_each_closure_mail_is_bound_to_its_own_recipient(): void
    {
        $this->useIsolatedDatabaseQueue();
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Buchhaltung', 'email' => 'billing@example.com'],
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Model',
            'email' => 'anna@example.com',
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);

        app(ContractCloseService::class)->close($contract);

        Mail::assertQueued(ContractClosedMail::class, 3);
        foreach (['anna@example.com', 'ben@example.com', 'billing@example.com'] as $email) {
            Mail::assertQueued(
                ContractClosedMail::class,
                static fn (ContractClosedMail $mail): bool => $mail->recipientEmail === $email,
            );
        }
    }

    public function test_the_pdf_is_generated_for_the_own_recipient(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
        ]);

        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->with(\Mockery::on(static fn (Contract $model): bool => $model->is($contract)), 'anna@example.com')
            ->andReturn('%PDF-1.4 recipient');

        $mailable = (new ContractClosedMail($contract, 'anna@example.com'))->build();

        $this->assertSame('anna@example.com', $mailable->recipientEmail);
        $this->assertSame('%PDF-1.4 recipient', $mailable->rawAttachments[0]['data']);
    }

    private function useIsolatedDatabaseQueue(): void
    {
        config()->set('queue.default', 'database');
        config()->set('queue.connections.database.driver', 'database');
        config()->set('queue.connections.database.connection', config('database.default'));
        config()->set('queue.connections.database.after_commit', false);
    }
}
