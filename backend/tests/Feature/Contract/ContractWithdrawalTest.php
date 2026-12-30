<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractSignatureConfirmationMail;
use App\Mail\ContractWithdrawalConfirmationMail;
use App\Mail\ContractWithdrawalLinkMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Models\ContractWithdrawalRequest;
use App\Models\Role;
use App\Models\User;
use App\Services\Contract\WithdrawalInstructionService;
use App\Services\Contract\WithdrawalLinkService;
use App\Services\ContractAuditService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use Carbon\CarbonImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\URL;
use Illuminate\Support\Facades\View;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Austrian FAGG withdrawal: electronic declaration (§ 13a), the public
 * lookup, the frozen instruction on the PDF and the internal processing.
 */
final class ContractWithdrawalTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::set(Brand::B2B);
        config([
            'app.frontend_url' => 'https://portal.example.test',
            'app.url' => 'https://portal.example.test',
        ]);
        Mail::fake();
    }

    public function test_reading_the_sign_view_records_delivery_per_signer_before_the_signature(): void
    {
        $contract = $this->consumerContract(['status' => 'active']);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'personal_token' => 'withdrawal-sign-token',
            'status' => 'joined',
        ]);

        $this->assertNull($signer->withdrawal_instruction_delivered_at);

        $this->getJson('/api/contracts/sign/withdrawal-sign-token')->assertOk();

        $freshSigner = $signer->fresh();
        $this->assertNotNull($freshSigner->withdrawal_instruction_delivered_at);
        $this->assertSame('joined', $freshSigner->status);
        $this->assertNotNull($contract->fresh()->withdrawal_instruction_text);
        $this->assertNotNull($contract->fresh()->withdrawal_instruction_delivered_at);

        $deliveredAt = $freshSigner->withdrawal_instruction_delivered_at;

        $this->postJson('/api/contracts/sign/withdrawal-sign-token', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk();

        // The signature itself never rewrites the delivery proof.
        $this->assertTrue($deliveredAt->equalTo($signer->fresh()->withdrawal_instruction_delivered_at));

        // The confirmation is sent after signing independently of the optional
        // declarations; it records their actual state and omits unmade text.
        Mail::assertQueued(ContractSignatureConfirmationMail::class, function (ContractSignatureConfirmationMail $mail) use ($signer): bool {
            $this->assertSame($signer->id, $mail->signer->id);
            $body = $mail->build()->viewData['customBody'];
            $this->assertStringContainsString('Verlangen zum vorzeitigen Leistungsbeginn: Nein', $body);
            $this->assertStringContainsString('Kenntnisnahme vom Erlöschen des Rücktrittsrechts: Nein', $body);
            $this->assertStringNotContainsString(ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT, $body);
            $this->assertStringNotContainsString(ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT, $body);

            return true;
        });
    }

    public function test_lookup_answers_identically_and_mails_only_on_a_match(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0042']);
        $signer = $this->signer($contract, CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna'));
        $this->freeze($contract, $signer, CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna'));

        $hit = $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => '2026-0042',
            'email' => 'anna@example.test',
        ]);
        $hit->assertStatus(202);
        $hit->assertExactJson(['success' => true]);
        $this->assertStringNotContainsString(
            'no-store',
            (string) $hit->headers->get('Cache-Control'),
            'The public lookup must not receive the signed-withdrawal no-store policy.',
        );

        $wrongEmail = $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => '2026-0042',
            'email' => 'someone-else@example.test',
        ]);
        $wrongEmail->assertStatus(202);
        $wrongEmail->assertExactJson(['success' => true]);

        $unknownContract = $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => '9999-9999',
            'email' => 'anna@example.test',
        ]);
        $unknownContract->assertStatus(202);
        $unknownContract->assertExactJson(['success' => true]);

        // Exactly one mail: the match. The response never reveals which case ran.
        Mail::assertQueued(ContractWithdrawalLinkMail::class, 1);
    }

    public function test_lookup_mails_at_most_once_per_signer_within_the_cooldown(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0044']);
        $signer = $this->signer($contract, CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna'));
        $this->freeze($contract, $signer, CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna'));

        foreach ([1, 2] as $attempt) {
            $this->postJson('/api/contracts/withdraw/lookup', [
                'contract_reference' => '2026-0044',
                'email' => 'anna@example.test',
            ])->assertStatus(202)->assertExactJson(['success' => true]);
        }

        Mail::assertQueued(ContractWithdrawalLinkMail::class, 1);

        // The per-signer cooldown expires; the next lookup may send again.
        $this->travel(16)->minutes();
        $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => '2026-0044',
            'email' => 'anna@example.test',
        ])->assertStatus(202)->assertExactJson(['success' => true]);

        Mail::assertQueued(ContractWithdrawalLinkMail::class, 2);
    }

    public function test_lookup_cooldown_is_independent_per_signer(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0045']);
        $this->signer($contract, now());
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Bernd Beispiel',
            'email' => 'bernd@example.test',
            'status' => 'signed',
            'signed_at' => now(),
        ]);

        foreach (['anna@example.test', 'bernd@example.test'] as $email) {
            $this->postJson('/api/contracts/withdraw/lookup', [
                'contract_reference' => '2026-0045',
                'email' => $email,
            ])->assertStatus(202)->assertExactJson(['success' => true]);
        }

        Mail::assertQueued(ContractWithdrawalLinkMail::class, 2);
    }

    public function test_lookup_creates_a_signed_form_link_and_mail(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0046']);
        $signer = $this->signer($contract, now());

        $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => '2026-0046',
            'email' => 'anna@example.test',
        ])->assertStatus(202);

        Mail::assertQueued(ContractWithdrawalLinkMail::class, function (ContractWithdrawalLinkMail $mail) use ($contract, $signer): bool {
            $this->assertStringStartsWith(
                'https://portal.example.test/vertrag-widerrufen/'.$contract->getKey().'?',
                $mail->formUrl,
            );
            $this->assertSame('2026-0046', $mail->contractReference);
            parse_str((string) parse_url($mail->formUrl, PHP_URL_QUERY), $query);
            $this->assertArrayHasKey('expires', $query);
            $this->assertArrayHasKey('signature', $query);
            $this->assertSame($signer->getKey(), $query['signer']);
            $this->assertSame(app(WithdrawalLinkService::class)->token($signer), $query['token']);

            return true;
        });
    }

    public function test_model_form_pdf_is_throttled_and_never_prefills_contract_data(): void
    {
        $route = Route::getRoutes()->getByName('api.withdrawal.model-form');
        $this->assertNotNull($route);
        $this->assertContains('throttle:10,1', $route->gatherMiddleware());

        // Seed a matching contract and signer: the anonymous PDF must ignore
        // the `contract` query parameter and contain no contract data.
        $contract = $this->consumerContract([
            'contract_number' => '2026-0042',
            'billing_details' => ['name' => 'Vertragsgeheimnis', 'email' => 'geheim@example.test'],
        ]);
        $this->signer($contract, now());

        View::shouldReceive('make')
            ->once()
            ->with('pdf.withdrawal_form', \Mockery::on(function (array $data): bool {
                $encoded = json_encode($data, JSON_THROW_ON_ERROR);
                $this->assertStringNotContainsString('2026-0042', $encoded);
                $this->assertStringNotContainsString('Vertragsgeheimnis', $encoded);
                $this->assertStringNotContainsString('Anna Beispiel', $encoded);
                $this->assertStringNotContainsString('anna@example.test', $encoded);
                $this->assertArrayNotHasKey('contract', $data);
                $this->assertArrayNotHasKey('signer', $data);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());
        $this->fakePdfRenderer(output: '%PDF-1.4 model');

        $response = $this->get('/api/contracts/withdraw/form.pdf?contract=2026-0042');

        $response->assertOk();
        $this->assertStringNotContainsString(
            'no-store',
            (string) $response->headers->get('Cache-Control'),
            'The anonymous model form PDF must not receive the signed-withdrawal no-store policy.',
        );
        $response->assertHeader('content-type', 'application/pdf');
        $this->assertSame('%PDF-1.4 model', (string) $response->getContent());
    }

    public function test_lookup_never_uses_the_billing_address_as_a_signer_identity(): void
    {
        $contract = $this->consumerContract([
            'contract_number' => '2026-0043',
            'billing_details' => ['name' => 'Billing Person', 'email' => 'billing@example.test'],
        ]);
        $signer = $this->signer($contract, CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna'));
        $this->freeze($contract, $signer, CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna'));

        $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => '2026-0043',
            'email' => 'billing@example.test',
        ])->assertStatus(202)->assertExactJson(['success' => true]);

        Mail::assertNotQueued(ContractWithdrawalLinkMail::class);
    }

    public function test_show_returns_the_frozen_instruction_and_period_for_a_signed_link(): void
    {
        $signedAt = CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna');
        $contract = $this->consumerContract(['contract_number' => '2026-0077']);
        $signer = $this->signer($contract, $signedAt);
        $this->freeze($contract, $signer, $signedAt);

        $response = $this->getJson($this->signedFormUrl($contract, $signer));

        $response->assertOk();
        $this->assertPrivateNoStore($response);
        $response->assertJsonPath('contract_number', '2026-0077');
        $response->assertJsonPath('signer.email', 'anna@example.test');
        $response->assertJsonPath('period.ends_at_label', '02.11.2026');
        $response->assertJsonPath('withdrawal_instruction_version', WithdrawalInstructionService::VERSION);
        $this->assertStringContainsString(
            'binnen vierzehn Tagen',
            (string) $response->json('withdrawal_instruction_text'),
        );
    }

    public function test_show_falls_back_to_contract_id_for_legacy_contract_without_number(): void
    {
        $contract = $this->consumerContract([
            'contract_number' => null,
            'legal_classification' => null,
            'is_consumer_contract' => true,
        ]);
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());

        $this->getJson($this->signedFormUrl($contract, $signer))
            ->assertOk()
            ->assertJsonPath('contract_number', $contract->getKey());
    }

    public function test_show_rejects_a_link_without_a_valid_signature(): void
    {
        $contract = $this->consumerContract();
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());

        $response = $this->getJson('/api/contracts/withdraw/'.$contract->getKey().'?signer='.$signer->getKey().'&email=anna@example.test');
        $response->assertForbidden();
        $this->assertPrivateNoStore($response);
    }

    public function test_signed_link_of_a_foreign_brand_contract_is_rejected_on_this_host(): void
    {
        $contract = $this->consumerContract([
            'brand' => 'srp',
            'contract_number' => '2026-0078',
        ]);
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());
        $url = $this->signedFormUrl($contract, $signer);

        // This request runs on the rp host (BrandContextMiddleware), while the
        // contract belongs to another brand: the signed link fails closed for
        // GET and POST and records nothing.
        $this->getJson($url)->assertNotFound();
        $this->postJson($url, [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertNotFound();

        $this->assertDatabaseCount('contract_withdrawal_requests', 0);
    }

    public function test_show_rejects_a_contract_without_a_withdrawal_right(): void
    {
        $contract = $this->consumerContract([
            'legal_classification' => ContractLegalClassification::BUSINESS,
            'is_consumer_contract' => false,
        ]);
        $signer = $this->signer($contract, now());

        $this->getJson($this->signedFormUrl($contract, $signer))->assertNotFound();
    }

    public function test_show_rejects_a_link_that_names_another_signers_email(): void
    {
        $contract = $this->consumerContract();
        $signer = $this->signer($contract, now());
        $other = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Other Person',
            'email' => 'other@example.test',
            'status' => 'signed',
            'signed_at' => now(),
        ]);

        // The signature is valid, but the binding token belongs to the other
        // signer, so it must not be treated as this signer's declaration.
        $url = URL::temporarySignedRoute('api.withdrawal.form.show', now()->addHours(2), [
            'contract' => (string) $contract->getKey(),
            'signer' => (string) $signer->getKey(),
            'token' => app(WithdrawalLinkService::class)->token($other),
        ], false);

        $this->getJson($url)->assertNotFound();
        $this->assertNotSame($signer->getKey(), $other->getKey());
    }

    public function test_submit_rejects_missing_and_expired_signatures_without_recording(): void
    {
        $contract = $this->consumerContract();
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());
        $payload = [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ];

        $missingSignature = $this->postJson('/api/contracts/withdraw/'.$contract->getKey().'?signer='.$signer->getKey(), $payload);
        $missingSignature->assertForbidden();
        $this->assertPrivateNoStore($missingSignature);

        $expired = URL::temporarySignedRoute('api.withdrawal.form.show', now()->subMinute(), [
            'contract' => (string) $contract->getKey(),
            'signer' => (string) $signer->getKey(),
            'token' => app(WithdrawalLinkService::class)->token($signer),
        ], false);

        $expiredSignature = $this->postJson($expired, $payload);
        $expiredSignature->assertForbidden();
        $this->assertPrivateNoStore($expiredSignature);
        $this->assertDatabaseCount('contract_withdrawal_requests', 0);
        $this->assertDatabaseMissing('contract_audit_logs', ['action' => 'withdrawal_requested']);
        Mail::assertNotQueued(ContractWithdrawalConfirmationMail::class);
    }

    public function test_submit_records_the_withdrawal_the_audit_and_the_confirmation(): void
    {
        $signedAt = CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna');
        $contract = $this->consumerContract(['contract_number' => '2026-0123']);
        $signer = $this->signer($contract, $signedAt);
        $this->freeze($contract, $signer, $signedAt);

        $response = $this->postJson($this->signedFormUrl($contract, $signer), [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ]);

        $response->assertStatus(201);
        $this->assertPrivateNoStore($response);
        $response->assertJsonPath('status', ContractWithdrawalRequest::STATUS_RECEIVED);
        $response->assertJsonPath('contract_reference', '2026-0123');

        $withdrawal = ContractWithdrawalRequest::query()->sole();
        $this->assertSame($contract->getKey(), $withdrawal->contract_id);
        $this->assertSame($signer->getKey(), $withdrawal->contract_signer_id);
        $this->assertSame('anna@example.test', $withdrawal->consumer_email);
        $this->assertNotEmpty($withdrawal->received_at);

        $this->assertDatabaseHas('contract_audit_logs', [
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'action' => 'withdrawal_requested',
        ]);
        Mail::assertQueued(ContractWithdrawalConfirmationMail::class, 1);
    }

    public function test_submit_is_idempotent_per_signer_without_pii_or_a_second_mail(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0200']);
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());
        $url = $this->signedFormUrl($contract, $signer);

        $first = $this->postJson($url, [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ]);
        $first->assertStatus(201);

        $second = $this->postJson($url, [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ]);
        $second->assertStatus(200);
        $second->assertExactJson(['success' => true, 'already_submitted' => true]);

        $this->assertDatabaseCount('contract_withdrawal_requests', 1);
        // The second call returns no PII and sends no second confirmation.
        Mail::assertQueued(ContractWithdrawalConfirmationMail::class, 1);
    }

    public function test_terminal_confirmation_failure_allows_idempotent_retry_without_a_second_declaration(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0201']);
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());
        $url = $this->signedFormUrl($contract, $signer);

        $this->postJson($url, [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertStatus(201);

        $withdrawal = ContractWithdrawalRequest::query()->sole();
        $failedMail = new ContractWithdrawalConfirmationMail($withdrawal);
        $failedMail->failed(new \RuntimeException('Terminal queue failure'));

        $this->assertDatabaseHas('contract_withdrawal_requests', [
            'id' => $withdrawal->getKey(),
            'confirmation_queued_at' => null,
            'confirmation_attempts' => 1,
        ]);

        $this->postJson($url, [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertStatus(200)->assertExactJson(['success' => true, 'already_submitted' => true]);

        $this->assertDatabaseCount('contract_withdrawal_requests', 1);
        Mail::assertQueued(ContractWithdrawalConfirmationMail::class, 2);
    }

    public function test_submit_rejects_a_changed_email_address(): void
    {
        $contract = $this->consumerContract();
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());

        $response = $this->postJson($this->signedFormUrl($contract, $signer), [
            'name' => 'Anna Beispiel',
            'email' => 'changed@example.test',
            'confirm' => true,
        ]);
        $response->assertStatus(422);
        $this->assertPrivateNoStore($response);

        $this->assertDatabaseCount('contract_withdrawal_requests', 0);
        Mail::assertNotQueued(ContractWithdrawalConfirmationMail::class);
    }

    public function test_submit_is_recorded_even_after_the_displayed_period_ended(): void
    {
        $oldSignedAt = CarbonImmutable::parse('2025-01-10 09:00:00', 'Europe/Vienna');
        $contract = $this->consumerContract(['contract_number' => '2026-0300']);
        $signer = $this->signer($contract, $oldSignedAt);
        $this->freeze($contract, $signer, $oldSignedAt);

        // A late declaration is still a declaration; the server never rejects
        // it because the displayed period has ended.
        $this->postJson($this->signedFormUrl($contract, $signer), [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertStatus(201);

        $this->assertDatabaseCount('contract_withdrawal_requests', 1);
    }

    public function test_each_signer_declares_independently(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0400']);
        $anna = $this->signer($contract, now());
        $bernd = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Bernd Beispiel',
            'email' => 'bernd@example.test',
            'status' => 'signed',
            'signed_at' => now(),
        ]);
        $this->freeze($contract, $anna, now());

        $this->postJson($this->signedFormUrl($contract, $anna), [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertStatus(201);

        // The co-signer's link still works and creates its own declaration.
        $this->postJson($this->signedFormUrl($contract, $bernd), [
            'name' => 'Bernd Beispiel',
            'email' => 'bernd@example.test',
            'confirm' => true,
        ])->assertStatus(201);

        $this->assertDatabaseCount('contract_withdrawal_requests', 2);
        $this->assertDatabaseHas('contract_withdrawal_requests', [
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $anna->getKey(),
        ]);
        $this->assertDatabaseHas('contract_withdrawal_requests', [
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $bernd->getKey(),
        ]);

        // A repeat for Anna is still idempotent and does not touch Bernd.
        $this->postJson($this->signedFormUrl($contract, $anna), [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertStatus(200)->assertJsonPath('already_submitted', true);
    }

    public function test_first_withdrawal_ends_the_contract_for_every_signer(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0401']);
        $anna = $this->signer($contract, now());
        $this->freeze($contract, $anna, now());
        $bernd = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Bernd Beispiel',
            'email' => 'bernd@example.test',
            'status' => 'joined',
            'personal_token' => 'bernd-open-sign-token',
        ]);

        $this->postJson($this->signedFormUrl($contract, $anna), [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'confirm' => true,
        ])->assertStatus(201);

        // One declaration ends the contract as a whole (#476, option 2): the
        // co-signer can neither read nor sign it afterwards.
        $this->assertTrue($contract->fresh()->isWithdrawn());
        $this->getJson('/api/contracts/sign/bernd-open-sign-token')
            ->assertStatus(410)
            ->assertJsonPath('error', 'Der Vertrag wurde widerrufen und nimmt keine Unterschriften mehr an');
        $this->postJson('/api/contracts/sign/bernd-open-sign-token', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertStatus(410);

        // The co-signer's own declaration link still opens and reports the
        // existing whole-contract declaration without naming who declared it.
        $form = $this->getJson($this->signedFormUrl($contract, $bernd))->assertOk();
        $this->assertNotNull($form->json('contract_withdrawn_at'));

        // Management sees the contract-level state next to the per-signer rows.
        $show = $this->withHeaders($this->authHeaders($this->superAdmin()))
            ->getJson('/api/management/contracts/'.$contract->getKey())
            ->assertOk();
        $show->assertJsonPath('contract.withdrawal.request_count', 1);
        $this->assertNotNull($show->json('contract.withdrawal.received_at'));

        // The declarant's receipt states the whole-contract effect.
        Mail::assertQueued(ContractWithdrawalConfirmationMail::class, function (ContractWithdrawalConfirmationMail $mail): bool {
            $this->assertStringContainsString(
                'Der Widerruf erfasst den gesamten Vertrag',
                $mail->build()->viewData['customBody'],
            );

            return true;
        });
    }

    public function test_a_withdrawn_contract_cannot_be_closed_or_invoiced(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0402']);
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());
        ContractWithdrawalRequest::create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'channel' => ContractWithdrawalRequest::CHANNEL_ELECTRONIC,
            'consumer_name' => 'Anna Beispiel',
            'consumer_email' => 'anna@example.test',
            'contract_reference' => '2026-0402',
            'statement_text' => 'Widerrufserklärung',
            'status' => ContractWithdrawalRequest::STATUS_RECEIVED,
            'received_at' => now(),
        ]);

        $this->withHeaders($this->authHeaders($this->superAdmin()))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/close')
            ->assertStatus(400)
            ->assertJsonPath('error', 'Der Vertrag wurde widerrufen und kann nicht geschlossen werden');

        // No lifecycle claim, no order and no invoice after the declaration.
        $this->assertSame('active', $contract->fresh()->status);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
    }

    public function test_submit_requires_the_explicit_confirmation(): void
    {
        $contract = $this->consumerContract();
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());

        $response = $this->postJson($this->signedFormUrl($contract, $signer), [
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
        ]);
        $response->assertStatus(422);
        $this->assertPrivateNoStore($response);

        $this->assertDatabaseCount('contract_withdrawal_requests', 0);
    }

    public function test_management_lists_and_updates_a_withdrawal(): void
    {
        $withdrawal = $this->withdrawalRow();
        $admin = $this->superAdmin();

        $index = $this->withHeaders($this->authHeaders($admin))
            ->getJson('/api/management/contract-withdrawals');
        $index->assertOk();
        $index->assertJsonCount(1, 'data');
        $index->assertJsonPath('data.0.ends_at_label', '02.11.2026');
        $index->assertJsonMissingPath('data.0.statement_text');
        $index->assertJsonPath('current_page', 1);
        $index->assertJsonPath('last_page', 1);
        $index->assertJsonPath('per_page', 50);
        $index->assertJsonPath('total', 1);

        $this->withHeaders($this->authHeaders($admin))
            ->getJson('/api/management/contract-withdrawals/'.$withdrawal->getKey())
            ->assertOk()
            ->assertJsonPath('statement_text', 'Widerrufserklärung');

        $this->withHeaders($this->authHeaders($admin))
            ->patchJson('/api/management/contract-withdrawals/'.$withdrawal->getKey(), [
                'status' => ContractWithdrawalRequest::STATUS_IN_REVIEW,
                'internal_note' => 'Rückerstattung prüfen.',
            ])
            ->assertOk()
            ->assertJsonPath('status', ContractWithdrawalRequest::STATUS_IN_REVIEW);

        // Integer cents only, never a float or a formatted string.
        $refund = $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contract-withdrawals/'.$withdrawal->getKey().'/refund', [
                'amount_cents' => 14900,
                'refunded_at' => '2026-11-05',
            ]);

        $refund->assertOk();
        $refund->assertJsonPath('refund_amount_cents', 14900);
        $this->assertSame(14900, $withdrawal->fresh()->refund_amount_cents);
        $this->assertSame(2, ContractAuditLog::query()->where('action', 'withdrawal_processed')->count());
    }

    public function test_management_withdrawals_are_super_admin_only(): void
    {
        $withdrawal = $this->withdrawalRow();
        $photographer = $this->userWithRole('photographer', 'rp');
        $admin = $this->userWithRole('admin', 'rp');

        foreach ([$photographer, $admin] as $actor) {
            $this->withHeaders($this->authHeaders($actor))
                ->getJson('/api/management/contract-withdrawals')
                ->assertForbidden();

            $this->withHeaders($this->authHeaders($actor))
                ->getJson('/api/management/contract-withdrawals/'.$withdrawal->getKey())
                ->assertForbidden();
        }
    }

    public function test_management_withdrawals_are_brand_isolated(): void
    {
        $withdrawal = $this->withdrawalRow();
        $foreignSuperAdmin = $this->userWithRole('super_admin', 'srp');

        $this->withHeaders($this->authHeaders($foreignSuperAdmin))
            ->getJson('/api/management/contract-withdrawals')
            ->assertForbidden();

        $this->withHeaders($this->authHeaders($foreignSuperAdmin))
            ->getJson('/api/management/contract-withdrawals/'.$withdrawal->getKey())
            ->assertForbidden();
    }

    public function test_management_mutations_require_super_admin_and_brand_scope(): void
    {
        $withdrawal = $this->withdrawalRow();
        $photographer = $this->userWithRole('photographer', 'rp');
        $admin = $this->userWithRole('admin', 'rp');
        $foreignSuperAdmin = $this->userWithRole('super_admin', 'srp');

        foreach ([$photographer, $admin, $foreignSuperAdmin] as $actor) {
            $headers = $this->authHeaders($actor);
            $this->withHeaders($headers)
                ->patchJson('/api/management/contract-withdrawals/'.$withdrawal->getKey(), ['status' => 'settled'])
                ->assertForbidden();
            $this->withHeaders($headers)
                ->postJson('/api/management/contract-withdrawals/'.$withdrawal->getKey().'/refund', [
                    'amount_cents' => 14900,
                    'refunded_at' => '2026-11-05',
                ])->assertForbidden();
            $this->withHeaders($headers)
                ->postJson('/api/management/contract-withdrawals/'.$withdrawal->getKey().'/resend-confirmation')
                ->assertForbidden();
        }

        $this->postJson('/api/management/contract-withdrawals/'.$withdrawal->getKey().'/resend-confirmation')
            ->assertForbidden();

        $fresh = $withdrawal->fresh();
        $this->assertSame(ContractWithdrawalRequest::STATUS_RECEIVED, $fresh->status);
        $this->assertNull($fresh->refund_amount_cents);
        $this->assertDatabaseMissing('contract_audit_logs', ['action' => 'withdrawal_processed']);
        Mail::assertNotQueued(ContractWithdrawalConfirmationMail::class);
    }

    public function test_management_status_revert_clears_settled_at_and_survives_rollback(): void
    {
        $withdrawal = $this->withdrawalRow();
        $headers = $this->authHeaders($this->superAdmin());

        $this->withHeaders($headers)
            ->patchJson('/api/management/contract-withdrawals/'.$withdrawal->getKey(), [
                'status' => ContractWithdrawalRequest::STATUS_SETTLED,
            ])
            ->assertOk()
            ->assertJsonPath('status', ContractWithdrawalRequest::STATUS_SETTLED);
        $this->assertNotNull($withdrawal->fresh()->settled_at);

        $this->withHeaders($headers)
            ->patchJson('/api/management/contract-withdrawals/'.$withdrawal->getKey(), [
                'status' => ContractWithdrawalRequest::STATUS_IN_REVIEW,
            ])
            ->assertOk()
            ->assertJsonPath('status', ContractWithdrawalRequest::STATUS_IN_REVIEW)
            ->assertJsonPath('settled_at', null);
        $this->assertNull($withdrawal->fresh()->settled_at);
    }

    public function test_management_mutation_rolls_back_row_and_audit_when_audit_write_fails(): void
    {
        $withdrawal = $this->withdrawalRow();
        $headers = $this->authHeaders($this->superAdmin());

        $fail = true;
        Event::listen('eloquent.creating: '.ContractAuditLog::class, function () use (&$fail): void {
            if ($fail) {
                $fail = false;

                throw new \RuntimeException('simulated audit failure');
            }
        });

        $this->withoutExceptionHandling();
        try {
            $this->withHeaders($headers)
                ->patchJson('/api/management/contract-withdrawals/'.$withdrawal->getKey(), [
                    'status' => ContractWithdrawalRequest::STATUS_SETTLED,
                ]);
            $this->fail('Expected the audit write to abort the transaction.');
        } catch (\RuntimeException $exception) {
            $this->assertSame('simulated audit failure', $exception->getMessage());
        }
        $this->withExceptionHandling();

        $fresh = $withdrawal->fresh();
        $this->assertSame(ContractWithdrawalRequest::STATUS_RECEIVED, $fresh->status);
        $this->assertNull($fresh->settled_at);
        $this->assertDatabaseMissing('contract_audit_logs', ['action' => 'withdrawal_processed']);
    }

    public function test_management_list_paginates_fifty_rows_in_stable_order(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0600']);
        $base = CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna');

        for ($i = 0; $i < 55; $i++) {
            $signer = ContractSigner::factory()->create([
                'contract_id' => $contract->getKey(),
                'name' => 'Signer '.$i,
                'email' => 'signer-'.$i.'@example.test',
                'status' => 'signed',
                'signed_at' => $base,
            ]);
            ContractWithdrawalRequest::create([
                'brand' => 'rp',
                'contract_id' => $contract->getKey(),
                'contract_signer_id' => $signer->getKey(),
                'channel' => ContractWithdrawalRequest::CHANNEL_ELECTRONIC,
                'consumer_name' => 'Verbraucher '.$i,
                'consumer_email' => 'consumer-'.$i.'@example.test',
                'contract_reference' => '2026-0600',
                'statement_text' => 'Widerruf '.$i,
                'status' => ContractWithdrawalRequest::STATUS_RECEIVED,
                'received_at' => $base->addMinutes($i),
            ]);
        }

        $headers = $this->authHeaders($this->superAdmin());
        $first = $this->withHeaders($headers)
            ->getJson('/api/management/contract-withdrawals')
            ->assertOk();
        $first->assertJsonCount(50, 'data');
        $first->assertJsonPath('current_page', 1);
        $first->assertJsonPath('last_page', 2);
        $first->assertJsonPath('per_page', 50);
        $first->assertJsonPath('total', 55);
        $first->assertJsonPath('data.0.consumer_name', 'Verbraucher 54');
        $first->assertJsonPath('data.49.consumer_name', 'Verbraucher 5');

        $second = $this->withHeaders($headers)
            ->getJson('/api/management/contract-withdrawals?page=2')
            ->assertOk();
        $second->assertJsonCount(5, 'data');
        $second->assertJsonPath('data.0.consumer_name', 'Verbraucher 4');
        $second->assertJsonPath('data.4.consumer_name', 'Verbraucher 0');
    }

    public function test_management_serializes_withdrawal_status_per_signer_only(): void
    {
        $contract = $this->consumerContract(['contract_number' => '2026-0700']);
        $anna = $this->signer($contract, now());
        $bernd = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Bernd Beispiel',
            'email' => 'bernd@example.test',
            'status' => 'signed',
            'signed_at' => now(),
        ]);
        $this->freeze($contract, $anna, now());

        ContractWithdrawalRequest::create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $anna->getKey(),
            'channel' => ContractWithdrawalRequest::CHANNEL_ELECTRONIC,
            'consumer_name' => 'Anna Beispiel',
            'consumer_email' => 'widerruf-geheim@example.test',
            'contract_reference' => '2026-0700',
            'statement_text' => 'Geheime Widerrufserklärung',
            'status' => ContractWithdrawalRequest::STATUS_RECEIVED,
            'received_at' => now(),
            'internal_note' => 'Interne Notiz geheim',
            'ip_address' => '203.0.113.9',
            'user_agent' => 'Secret-Agent/1.0',
        ]);

        // Even the authorized contract manager gets only the per-signer
        // status from the contract read model, never the withdrawal request
        // row or its PII (statement, contact details, note, IP, user agent).
        $headers = $this->authHeaders($this->userWithRole('super_admin', 'rp'));

        // The contract management routes themselves stay super_admin-only.
        $this->withHeaders($this->authHeaders($this->userWithRole('admin', 'rp')))
            ->getJson('/api/management/contracts/'.$contract->getKey())
            ->assertForbidden();

        $show = $this->withHeaders($headers)
            ->getJson('/api/management/contracts/'.$contract->getKey())
            ->assertOk();
        $signers = collect($show->json('contract.signers'))->keyBy('id');

        $this->assertSame('received', $signers[$anna->getKey()]['withdrawal']['request_status']);
        $this->assertNull($signers[$bernd->getKey()]['withdrawal']['request_status']);
        $show->assertJsonMissingPath('contract.withdrawal_requests');
        $this->assertArrayNotHasKey('contract', $signers[$anna->getKey()]);
        $this->assertArrayNotHasKey('audit_logs', $signers[$anna->getKey()]);
        $this->assertArrayNotHasKey('identity_documents', $signers[$anna->getKey()]);

        $index = $this->withHeaders($headers)
            ->getJson('/api/management/contracts')
            ->assertOk();
        $listed = collect($index->json())->firstWhere('id', $contract->getKey());
        $this->assertIsArray($listed);
        $this->assertArrayNotHasKey('withdrawal_requests', $listed);

        foreach ([$show->getContent(), $index->getContent()] as $content) {
            $this->assertStringNotContainsString('Geheime Widerrufserklärung', (string) $content);
            $this->assertStringNotContainsString('widerruf-geheim@example.test', (string) $content);
            $this->assertStringNotContainsString('Interne Notiz geheim', (string) $content);
            $this->assertStringNotContainsString('203.0.113.9', (string) $content);
            $this->assertStringNotContainsString('Secret-Agent/1.0', (string) $content);
        }
    }

    public function test_foreign_contract_validation_does_not_leak_its_classification(): void
    {
        $contract = $this->consumerContract([
            'brand' => 'test-brand',
            'legal_classification' => ContractLegalClassification::CONSUMER_NO_WITHDRAWAL,
            'withdrawal_exclusion_basis' => ContractLegalClassification::EXCLUSION_LEISURE_FIXED_DATE,
        ]);
        $superAdmin = $this->userWithRole('super_admin', 'rp');

        // A business update on the foreign row must reach the controller's
        // brand gate (403), not reveal the stored exclusion basis (422).
        $this->withHeaders($this->authHeaders($superAdmin))
            ->putJson('/api/management/contracts/'.$contract->getKey(), [
                'legal_classification' => ContractLegalClassification::BUSINESS,
            ])->assertForbidden();
    }

    public function test_legacy_consumer_flag_maps_into_the_authoritative_classification(): void
    {
        $admin = $this->userWithRole('super_admin', 'rp');

        $created = $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts', [
                'available_roles' => ['Model'],
                'is_consumer_contract' => false,
            ])->assertCreated();
        $created->assertJsonPath('contract.legal_classification', ContractLegalClassification::BUSINESS);
        $created->assertJsonPath('contract.is_consumer_contract', false);

        $contract = Contract::query()->findOrFail($created->json('contract.id'));
        $updated = $this->withHeaders($this->authHeaders($admin))
            ->putJson('/api/management/contracts/'.$contract->getKey(), [
                'is_consumer_contract' => true,
            ])->assertOk();

        $updated->assertJsonPath('contract.legal_classification', ContractLegalClassification::CONSUMER_DISTANCE);
        $updated->assertJsonPath('contract.is_consumer_contract', true);
        $this->assertSame(ContractLegalClassification::CONSUMER_DISTANCE, $contract->fresh()->legal_classification);
    }

    public function test_reclassifying_clears_a_stale_exclusion_basis_without_a_rejection(): void
    {
        $admin = $this->userWithRole('super_admin', 'rp');
        $contract = $this->consumerContract([
            'status' => 'draft',
            'contract_number' => '2026-0800',
            'legal_classification' => ContractLegalClassification::CONSUMER_NO_WITHDRAWAL,
            'is_consumer_contract' => true,
            'withdrawal_exclusion_basis' => ContractLegalClassification::EXCLUSION_LEISURE_FIXED_DATE,
        ]);

        $updated = $this->withHeaders($this->authHeaders($admin))
            ->putJson('/api/management/contracts/'.$contract->getKey(), [
                'legal_classification' => ContractLegalClassification::BUSINESS,
            ])->assertOk();

        $updated->assertJsonPath('contract.legal_classification', ContractLegalClassification::BUSINESS);
        $updated->assertJsonPath('contract.is_consumer_contract', false);
        $updated->assertJsonPath('contract.withdrawal_exclusion_basis', null);
        $this->assertNull($contract->fresh()->withdrawal_exclusion_basis);
    }

    public function test_legacy_active_contract_without_contract_number_is_addressable_by_id(): void
    {
        $contract = $this->consumerContract([
            'contract_number' => null,
            'legal_classification' => null,
            'is_consumer_contract' => true,
        ]);
        $signer = $this->signer($contract, now());
        $this->freeze($contract, $signer, now());

        $this->postJson('/api/contracts/withdraw/lookup', [
            'contract_reference' => (string) $contract->getKey(),
            'email' => 'anna@example.test',
        ])->assertStatus(202);

        Mail::assertQueued(ContractWithdrawalLinkMail::class, 1);
    }

    public function test_management_can_resend_the_confirmation(): void
    {
        $withdrawal = $this->withdrawalRow();
        $headers = $this->authHeaders($this->superAdmin());

        $this->withHeaders($headers)
            ->postJson('/api/management/contract-withdrawals/'.$withdrawal->getKey().'/resend-confirmation')
            ->assertOk()
            ->assertJsonPath('success', true);

        Mail::assertQueued(ContractWithdrawalConfirmationMail::class, 1);
        $log = ContractAuditLog::query()->where('action', 'withdrawal_processed')->sole();
        $this->assertSame('resend_confirmation', $log->details['event']);

        // A second immediate resend is blocked by the reservation and must not
        // log a false success or queue another mail.
        $this->withHeaders($headers)
            ->postJson('/api/management/contract-withdrawals/'.$withdrawal->getKey().'/resend-confirmation')
            ->assertStatus(409);
        Mail::assertQueued(ContractWithdrawalConfirmationMail::class, 1);
        $this->assertSame(1, ContractAuditLog::query()->where('action', 'withdrawal_processed')->count());
    }

    private function consumerContract(array $overrides = []): Contract
    {
        return Contract::factory()->create(array_merge([
            'brand' => Brand::B2B,
            'type' => 'contract',
            'status' => 'active',
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
            'is_consumer_contract' => true,
        ], $overrides));
    }

    private function signer(Contract $contract, $signedAt): ContractSigner
    {
        return ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Beispiel',
            'email' => 'anna@example.test',
            'status' => 'signed',
            'signed_at' => $signedAt,
        ]);
    }

    private function freeze(Contract $contract, ContractSigner $signer, $deliveredAt): void
    {
        app(WithdrawalInstructionService::class)->freeze($contract);
        $contract->forceFill([
            'withdrawal_instruction_delivered_at' => $deliveredAt,
        ])->save();
        $signer->forceFill([
            'withdrawal_instruction_delivered_at' => $deliveredAt,
        ])->save();
    }

    private function signedFormUrl(Contract $contract, ContractSigner $signer): string
    {
        return URL::temporarySignedRoute('api.withdrawal.form.show', now()->addHours(2), [
            'contract' => (string) $contract->getKey(),
            'signer' => (string) $signer->getKey(),
            'token' => app(WithdrawalLinkService::class)->token($signer),
        ], false);
    }

    private function withdrawalRow(): ContractWithdrawalRequest
    {
        $signedAt = CarbonImmutable::parse('2026-10-18 09:00:00', 'Europe/Vienna');
        $contract = $this->consumerContract(['contract_number' => '2026-0500']);
        $signer = $this->signer($contract, $signedAt);
        $this->freeze($contract, $signer, $signedAt);

        return ContractWithdrawalRequest::create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'channel' => ContractWithdrawalRequest::CHANNEL_ELECTRONIC,
            'consumer_name' => 'Anna Beispiel',
            'consumer_email' => 'anna@example.test',
            'contract_reference' => '2026-0500',
            'statement_text' => 'Widerrufserklärung',
            'status' => ContractWithdrawalRequest::STATUS_RECEIVED,
            'received_at' => now(),
        ]);
    }

    private function superAdmin(): User
    {
        return $this->userWithRole('super_admin', 'rp');
    }

    private function userWithRole(string $role, ?string $brand): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    /** @return array<string, string> */
    private function authHeaders(User $user): array
    {
        return [
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($user),
            'Accept' => 'application/json',
        ];
    }
}
