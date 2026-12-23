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
 * Issue #355 minimisation correction: every closure mail is addressed to
 * its own recipient and the PDF is filtered to that recipient — a signer
 * gets only their own identity page, the billing address none.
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
            // The invoice recipient is the first customer party (#510), not a
            // separately entered address; the legacy snapshot matches it.
            'billing_details' => ['name' => 'Anna Model', 'email' => 'anna@example.com'],
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Model',
            'email' => 'anna@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);

        app(ContractCloseService::class)->close($contract);

        Mail::assertQueued(ContractClosedMail::class, 2);
        foreach (['anna@example.com', 'ben@example.com'] as $email) {
            Mail::assertQueued(
                ContractClosedMail::class,
                static fn (ContractClosedMail $mail): bool => $mail->recipientEmail === $email,
            );
        }
    }

    public function test_every_recipient_gets_a_pdf_filtered_to_their_own_identity_pages(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
        ]);

        $pdf = $this->mock(ContractPdfService::class);
        foreach (['anna@example.com', 'ben@example.com', 'billing@example.com'] as $expectedRecipient) {
            $pdf->shouldReceive('generate')
                ->once()
                ->withArgs(static fn (Contract $model, ?string $recipientEmail = null): bool => $model->is($contract)
                    && $recipientEmail === $expectedRecipient)
                ->andReturn('%PDF-1.4 for-'.$expectedRecipient);
        }

        foreach (['anna@example.com', 'ben@example.com', 'billing@example.com'] as $recipient) {
            $mailable = (new ContractClosedMail($contract, $recipient))->build();

            $this->assertSame($recipient, $mailable->recipientEmail);
            $this->assertSame('%PDF-1.4 for-'.$recipient, $mailable->rawAttachments[0]['data']);
        }
    }

    public function test_closure_mail_repeats_the_identity_warning_when_the_contract_requires_it(): void
    {
        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->andReturn('%PDF-1.4 identity-warning');

        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'identity_document_required' => true,
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
        ]);

        $html = (new ContractClosedMail($contract, 'anna@example.com'))->render();

        $this->assertStringContainsString(
            'OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.',
            $html,
        );
    }

    public function test_closure_mail_omits_the_identity_warning_without_identity_check(): void
    {
        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->andReturn('%PDF-1.4 without-warning');

        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'identity_document_required' => false,
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
        ]);

        $html = (new ContractClosedMail($contract, 'anna@example.com'))->render();

        $this->assertStringNotContainsString('rechtsverbindliche Altersprüfung', $html);
    }

    private function useIsolatedDatabaseQueue(): void
    {
        config()->set('queue.default', 'database');
        config()->set('queue.connections.database.driver', 'database');
        config()->set('queue.connections.database.connection', config('database.default'));
        config()->set('queue.connections.database.after_commit', false);
    }
}
