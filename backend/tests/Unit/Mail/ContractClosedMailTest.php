<?php

declare(strict_types=1);

namespace Tests\Unit\Mail;

use App\Enums\Brand;
use App\Mail\ContractClosedMail;
use App\Models\Contract;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Issue #355 minimisation correction: the closure mail passes its
 * recipient address to the PDF service, so the attachment carries only
 * that recipient's own identity page (none for a non-signer).
 */
final class ContractClosedMailTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_the_pdf_is_generated_with_the_recipient_filter(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
            'items' => [],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);

        $pdf = $this->mock(ContractPdfService::class);
        $pdf->shouldReceive('generate')
            ->once()
            ->withArgs(static function (Contract $candidate, ?string $recipientEmail = null) use ($contract): bool {
                return $candidate->is($contract) && $recipientEmail === 'anna@example.com';
            })
            ->andReturn('%PDF-1.4 for-anna');

        $mail = new ContractClosedMail($contract, 'anna@example.com');
        $mailable = $mail->build();

        $this->assertSame('anna@example.com', $mail->recipientEmail);
        $this->assertSame('%PDF-1.4 for-anna', $mailable->rawAttachments[0]['data']);
    }
}
