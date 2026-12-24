<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractClosedMail;
use App\Mail\ContractResignRequestMail;
use App\Mail\ContractSignatureConfirmationMail;
use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Link-only delivery is a per-signer communication choice: a stored CRM
 * address must never re-enable automated contract mail for that party.
 */
final class ContractLinkOnlyMailSuppressionTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'RP Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => 'rp'], ['value' => 'RPBIC']);
    }

    public function test_close_mail_ignores_link_only_signer_even_as_billing_recipient(): void
    {
        $contract = $this->createContract(['status' => 'active']);
        $this->createSigner($contract, 'link@example.test', ContractSigner::DELIVERY_LINK, 'signed', true);
        $this->createSigner($contract, 'mail@example.test', ContractSigner::DELIVERY_EMAIL, 'signed');

        $this->withHeaders($this->authHeaders())
            ->postJson("/api/management/contracts/{$contract->id}/close")
            ->assertOk();

        Mail::assertQueued(ContractClosedMail::class, 1);
        Mail::assertQueued(
            ContractClosedMail::class,
            static fn (ContractClosedMail $mail): bool => $mail->hasTo('mail@example.test'),
        );
        Mail::assertNotQueued(
            ContractClosedMail::class,
            static fn (ContractClosedMail $mail): bool => $mail->hasTo('link@example.test'),
        );
    }

    public function test_content_change_resign_mail_ignores_link_only_signer(): void
    {
        $contract = $this->createContract(['status' => 'active', 'closes_at' => now()->addWeek()]);
        $linkOnly = $this->createSigner($contract, 'link@example.test', ContractSigner::DELIVERY_LINK, 'signed');
        $email = $this->createSigner($contract, 'mail@example.test', ContractSigner::DELIVERY_EMAIL, 'signed');
        // A pending party keeps the contract editable (finality needs all signed).
        $this->createSigner($contract, '', ContractSigner::DELIVERY_LINK, 'joined');

        $this->withHeaders($this->authHeaders())
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        // Both parties still get the portal re-sign state and 48-hour deadline.
        $this->assertSame('joined', $linkOnly->fresh()->status);
        $this->assertSame('joined', $email->fresh()->status);
        Mail::assertQueued(ContractResignRequestMail::class, 1);
        Mail::assertQueued(
            ContractResignRequestMail::class,
            static fn (ContractResignRequestMail $mail): bool => $mail->hasTo('mail@example.test'),
        );
        Mail::assertNotQueued(
            ContractResignRequestMail::class,
            static fn (ContractResignRequestMail $mail): bool => $mail->hasTo('link@example.test'),
        );
    }

    public function test_identity_invalidation_resign_mail_ignores_link_only_signer(): void
    {
        $contract = $this->createContract(['status' => 'active', 'identity_document_required' => true]);
        $signer = $this->createSigner($contract, 'link@example.test', ContractSigner::DELIVERY_LINK, 'signed', true);
        ContractIdentityDocument::query()->create([
            'brand' => 'rp',
            'contract_id' => $contract->id,
            'contract_signer_id' => $signer->id,
            'storage_path' => 'contracts/rp/'.$contract->id.'/identity/1.png',
            'mime_type' => 'image/png',
            'size_bytes' => 1,
            'sha256' => str_repeat('0', 64),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
        ]);

        $this->withHeaders($this->authHeaders())
            ->postJson("/api/management/contracts/{$contract->id}/signers/{$signer->id}/identity/invalidate", [
                'reason_code' => 'document_incorrect',
                'reason_text' => 'Der Name auf dem Ausweis stimmt nicht mit dem Vertrag überein.',
            ])
            ->assertOk();

        $this->assertSame('joined', $signer->fresh()->status);
        $this->assertNotNull($contract->fresh()->resign_deadline_at);
        Mail::assertNotQueued(ContractResignRequestMail::class);
    }

    public function test_signature_confirmation_mail_ignores_link_only_consumer(): void
    {
        $this->useIsolatedDatabaseQueue();
        $contract = $this->createContract([
            'status' => 'active',
            'contract_number' => '2026-9999',
            'legal_classification' => 'consumer_distance',
            'is_consumer_contract' => true,
        ]);
        $this->createSigner($contract, 'link@example.test', ContractSigner::DELIVERY_LINK, 'joined', false, 'link-token');

        $this->postJson('/api/contracts/sign/link-token', [
            'accept_contract' => true,
            'content_version' => (int) $contract->content_version,
        ])->assertOk();

        Mail::assertNotQueued(ContractSignatureConfirmationMail::class);
    }

    public function test_signature_confirmation_mail_still_reaches_email_consumer(): void
    {
        $this->useIsolatedDatabaseQueue();
        $contract = $this->createContract([
            'status' => 'active',
            'contract_number' => '2026-9998',
            'legal_classification' => 'consumer_distance',
            'is_consumer_contract' => true,
        ]);
        $this->createSigner($contract, 'mail@example.test', ContractSigner::DELIVERY_EMAIL, 'joined', false, 'mail-token');

        $this->postJson('/api/contracts/sign/mail-token', [
            'accept_contract' => true,
            'content_version' => (int) $contract->content_version,
        ])->assertOk();

        Mail::assertQueued(
            ContractSignatureConfirmationMail::class,
            static fn (ContractSignatureConfirmationMail $mail): bool => $mail->hasTo('mail@example.test'),
        );
    }

    /** @param array<string, mixed> $attributes */
    private function createContract(array $attributes = []): Contract
    {
        return Contract::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => null,
        ], $attributes));
    }

    private function createSigner(
        Contract $contract,
        ?string $email,
        string $delivery,
        string $status,
        bool $customer = false,
        ?string $personalToken = null,
    ): ContractSigner {
        return ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'email' => $email === '' || $email === null ? null : $email,
            'delivery' => $delivery,
            'status' => $status,
            'party_kind' => $customer ? ContractSigner::PARTY_CUSTOMER : null,
            'roles' => $customer ? [ContractSigner::CUSTOMER_ROLE] : [],
            'personal_token' => $personalToken ?? bin2hex(random_bytes(16)),
        ]);
    }

    private function useIsolatedDatabaseQueue(): void
    {
        config()->set('queue.default', 'database');
        config()->set('queue.connections.database.driver', 'database');
        config()->set('queue.connections.database.connection', config('database.default'));
        config()->set('queue.connections.database.after_commit', false);
    }

    /** @return array<string, string> */
    private function authHeaders(): array
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return ['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user), 'Accept' => 'application/json'];
    }
}
